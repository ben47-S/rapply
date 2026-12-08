const CACHE_NAME = "rapply-cache-v7";

// Toujours disponibles, sans auth : doivent réussir ou l'installation échoue.
// logo-ben-512.png est ici (et pas seulement dans le fetch handler générique
// des images) parce qu'InitialLoading en dépend à CHAQUE lancement à froid :
// sans précache, cette requête entre en concurrence avec tout le reste au
// cold-start d'une PWA installée, et l'ancienne branche d'images n'avait
// aucun fallback si elle perdait la course — d'où le logo qui s'affichait
// cassé (carré + alt text) plutôt que manquant silencieusement.
const PRECACHE_STATIC = [
  "/",
  "/offline",
  "/manifest.json",
  "/icon-192.png",
  "/icon-512.png",
  "/logo-ben-512.png",
];

// Pages de l'app : nécessitent une session active au moment de l'installation
// (le SW n'est enregistré qu'une fois connecté, cf. ServiceWorkerRegistrar),
// donc le cookie part avec ces fetch same-origin. Mises en cache en best-effort
// une par une : si l'une échoue (ex. /schedule temporairement indisponible),
// elle ne doit pas faire échouer l'installation entière du service worker.
const PRECACHE_ROUTES = [
  "/reminders",
  "/notes",
  "/finances",
  "/budgets",
  "/schedule",
  "/recettes",
  "/parametres",
];

// Payload RSC d'une route : c'est ce que le routeur client télécharge lors
// d'une navigation interne (clic sur un lien, bottom nav). Hors ligne, le
// téléphone ne peut pas le redemander au serveur, donc il doit être en cache.
// Clé dédiée (et non l'URL nue) : le HTML et le RSC d'une même route ne
// doivent jamais se substituer l'un à l'autre.
function rscKey(pathname) {
  return new Request(`${self.location.origin}${pathname}?__rsc-offline=1`);
}

// Installation : mise en cache du shell initial et activation immédiate
self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await cache.addAll(PRECACHE_STATIC);
      await Promise.all(
        PRECACHE_ROUTES.map((url) => cache.add(url).catch(() => {}))
      );
      // Payload RSC complet (sans en-tête Next-Router-State-Tree, donc pas
      // partiel) pour que la navigation interne marche hors ligne dès le
      // premier lancement, sans avoir à visiter chaque page en ligne avant.
      await Promise.all(
        PRECACHE_ROUTES.map((url) =>
          fetch(url, { headers: { RSC: "1" } })
            .then((res) => (res.ok ? cache.put(rscKey(url), res) : null))
            .catch(() => {})
        )
      );
      await self.skipWaiting();
    })().catch((err) => console.warn("[SW] Precache failed:", err))
  );
});

// Activation : nettoyage des anciens caches et prise de contrôle immédiate
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

// Interception des requêtes : stratégie de cache offline
self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Traiter uniquement les requêtes HTTP/HTTPS en GET
  if (request.method !== "GET" || !url.protocol.startsWith("http")) {
    return;
  }

  // Ne pas cacher les routes d'authentification ou les déclencheurs de push
  if (
    url.pathname.startsWith("/api/auth") ||
    url.pathname.startsWith("/api/push/send") ||
    url.pathname.startsWith("/api/push/digest") ||
    url.pathname === "/api/export"
  ) {
    return;
  }

  // 1. Assets statiques Next.js (_next/static), polices, icônes -> Cache First avec fallback réseau
  if (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.match(/\.(png|jpg|jpeg|svg|webp|ico|woff2?)$/)
  ) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request)
          .then((response) => {
            if (response.ok) {
              const copy = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
            }
            return response;
          })
          .catch(() =>
            // Retente le cache (une mise en cache concurrente a pu aboutir
            // entretemps) ; sinon réponse vide plutôt qu'un undefined, qui
            // ferait planter respondWith().
            caches.match(request).then((c) => c || new Response("", { status: 504 }))
          );
      })
    );
    return;
  }

  // 1bis. Navigation interne du routeur (en-tête RSC) -> Network First, avec
  // repli sur le payload RSC précaché. Sans ça, une page jamais visitée en
  // ligne affichait "Impossible de charger cette page" hors ligne. On ne
  // garde que les réponses complètes (sans Next-Router-State-Tree) : une
  // réponse partielle ne se recolle pas à l'arbre affiché plus tard.
  if (request.headers.get("RSC") === "1") {
    const key = rscKey(url.pathname);
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok && !request.headers.get("Next-Router-State-Tree")) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(key, copy));
          }
          return response;
        })
        .catch(() =>
          caches.match(key, { ignoreVary: true }).then((c) => c || new Response("", { status: 504 }))
        )
    );
    return;
  }

  // 2. Navigation HTML -> Network First avec fallback cache (pour ouvrir l'app hors-ligne)
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() =>
          caches.match(request).then((cached) => {
            if (cached) return cached;
            // Pas de version en cache pour cette URL précise : montrer la page
            // /offline dédiée plutôt que de substituer silencieusement le
            // tableau de bord sous une autre URL (contenu trompeur).
            return caches.match("/offline");
          })
        )
    );
    return;
  }

  // 3. Requêtes API GET -> Network First avec fallback cache
  if (url.pathname.startsWith("/api/")) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => caches.match(request))
    );
    return;
  }

  // Par défaut : Network First avec fallback cache
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request))
  );
});

// Notifications Push
self.addEventListener("push", (event) => {
  const data = event.data ? event.data.json() : { title: "Rapply", body: "" };
  event.waitUntil(
    self.registration.showNotification(data.title || "Rapply", {
      body: data.body || "",
      icon: "/icon-192.png",
      badge: "/icon-192.png",
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((list) => {
        for (const client of list) {
          if ("focus" in client) return client.focus();
        }
        return clients.openWindow("/");
      })
  );
});

