"use client";

import { useEffect, useRef, useState } from "react";
import dayjs from "@/app/lib/dayjs";
import { IconButton, PlusIcon } from "@/app/components/IconButton";
import { PageLayout } from "@/app/components/PageLayout";
import { ConfirmDialog } from "@/app/components/ConfirmDialog";
import { StatusStamp } from "@/app/components/StatusStamp";
import { TYPE_LABELS, FREQ_LABELS, derivedStatus, nextDue } from "@/app/lib/recurrence";
import {
  QUEUE_EVENT,
  applyQueue,
  buildLocalReminder,
  enqueue,
  flushQueue,
  loadQueue,
  loadSnapshot,
  newId,
  saveSnapshot,
} from "@/app/lib/offline-queue";

const inputCls =
  "rounded border border-border-log bg-ink px-2 py-1.5 text-sm outline-none focus:border-brass";

// Durée de la fermeture animée des feuilles/modales (cf. globals.css : la
// sortie dure au plus 320 ms, on laisse une marge avant le démontage).
const EXIT_MS = 360;

function Spinner({ className = "" }: { className?: string }) {
  return (
    <span
      className={`inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent ${className}`}
      aria-hidden
    />
  );
}

type R = any;

// Le serveur n'a pas pris la modification : coupure réseau (pas de réponse),
// session expirée (401, fréquent sur une PWA dont les cookies se perdent) ou
// erreur serveur. Dans ces cas on met en file au lieu de perdre la saisie.
// Une autre erreur (400 validation…) reste affichée à l'utilisateur.
function notSaved(res: Response | null): boolean {
  return !res || res.status === 401 || res.status >= 500;
}

function dotColor(r: R): string {
  const s = derivedStatus(r);
  if (s === "DONE") return "bg-teal-log";
  if (s === "OVERDUE") return "bg-rust";
  return "bg-brass";
}

// Valeur par défaut du report : le lendemain de l'échéance, à la même heure.
// Si le rappel est déjà si en retard que « +1 jour » reste dans le passé, on
// remonte jour par jour jusqu'à atterrir dans le futur.
function defaultSnoozeValue(r: R): string {
  const due = dayjs(r.dueDate);
  let target = due.add(1, "day");
  const now = dayjs();
  while (target.isBefore(now)) target = target.add(1, "day");
  return target.format("YYYY-MM-DDTHH:mm");
}

export function RemindersView({
  reminders: initial,
  categories = [],
  currency = "XOF",
}: {
  reminders: R[];
  categories?: any[];
  currency?: string;
}) {
  const [reminders, setReminders] = useState<R[]>(initial);
  const [open, setOpen] = useState<{ r?: R; defaultType?: string } | null>(null);
  const [openClosing, setOpenClosing] = useState(false);
  const [filter, setFilter] = useState<"tous" | "avenir" | "retard" | "faits">(
    "tous"
  );
  const [scope, setScope] = useState<"tasks" | "subscriptions">("tasks");
  const [snooze, setSnooze] = useState<R | null>(null);
  const [pending, setPending] = useState(0);
  const seedRef = useRef(initial);

  useEffect(() => {
    const seed = seedRef.current;
    let busy = false;

    const refresh = async () => {
      const res = await fetch("/api/reminders").catch(() => null);
      if (!res?.ok) return;
      const fresh: R[] = await res.json();
      saveSnapshot(fresh);
      setReminders(applyQueue(fresh, loadQueue()));
    };

    const sync = async () => {
      if (busy) return;
      busy = true;
      try {
        if (navigator.onLine) {
          const result = await flushQueue();
          if (result.sent > 0) await refresh();
        }
        setPending(loadQueue().length);
      } finally {
        busy = false;
      }
    };

    if (navigator.onLine) saveSnapshot(seed);
    setReminders(applyQueue(navigator.onLine ? seed : loadSnapshot() ?? seed, loadQueue()));
    void sync();

    const onChange = () => void sync();
    const onVisible = () => {
      if (document.visibilityState === "visible") void sync();
    };
    window.addEventListener("online", onChange);
    window.addEventListener(QUEUE_EVENT, onChange);
    document.addEventListener("visibilitychange", onVisible);
    // iOS ne déclenche pas toujours `online` : on relance tant qu'il reste des modifications.
    const retry = window.setInterval(() => {
      if (loadQueue().length > 0) void sync();
    }, 20000);
    return () => {
      window.removeEventListener("online", onChange);
      window.removeEventListener(QUEUE_EVENT, onChange);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(retry);
    };
  }, []);

  // Fermeture animée de la modale rappel : on la garde montée le temps de
  // l'animation de sortie (classe is-closing), puis on démonte. Le garde-fou
  // évite un double déclenchement ; sans rappel ouvert (SnoozeModal partage
  // handleSaved), on referme immédiatement — rien d'visible à animer.
  const closeReminderModal = () => {
    if (openClosing) return;
    if (!open) return setOpen(null);
    setOpenClosing(true);
    setTimeout(() => {
      setOpen(null);
      setOpenClosing(false);
    }, EXIT_MS);
  };

  const handleSaved = (
    updated: R | null,
    deletedId?: string,
    added?: R
  ) => {
    closeReminderModal();
    if (deletedId) {
      setReminders((list) => list.filter((x) => x.id !== deletedId));
      return;
    }
    setReminders((list) => {
      let next = list;
      if (updated) {
        next = next.some((x) => x.id === updated.id)
          ? next.map((x) => (x.id === updated.id ? updated : x))
          : [...next, updated];
      }
      if (added) next = [...next, added];
      return next;
    });
    const item = added ?? updated;
    if (item) setScope(item.type === "SUBSCRIPTION" ? "subscriptions" : "tasks");
  };

  const hasScope = reminders.some((r) =>
    scope === "subscriptions" ? r.type === "SUBSCRIPTION" : r.type !== "SUBSCRIPTION"
  );

  const visible = reminders
    .filter((r) =>
      scope === "subscriptions" ? r.type === "SUBSCRIPTION" : r.type !== "SUBSCRIPTION"
    )
    .filter((r) => {
      const s = derivedStatus(r);
      if (filter === "avenir") return s === "PENDING";
      if (filter === "retard") return s === "OVERDUE";
      if (filter === "faits") return s === "DONE";
      if (filter === "tous") return s !== "DONE";
      return true;
    })
    .sort((a, b) => dayjs(a.dueDate).valueOf() - dayjs(b.dueDate).valueOf());

  return (
    <PageLayout
      title="Rappels"
      variant="filters"
      actions={
        <IconButton
          ariaLabel="Ajouter un rappel"
          onClick={() =>
            setOpen({
              defaultType: scope === "subscriptions" ? "SUBSCRIPTION" : undefined,
            })
          }
          variant="brass"
          className="h-7 w-7 sm:h-6 sm:w-6"
        >
          <PlusIcon className="w-3.5 h-3.5 sm:w-3.5 sm:h-3.5" />
        </IconButton>
      }
      controls={
        <>
          <div className="flex gap-2 overflow-x-auto pb-2">
            {([
              { key: "tasks", label: "Ponctuels" },
              { key: "subscriptions", label: "Abonnements" },
            ] as const).map((p) => (
              <button
                key={p.key}
                onClick={() => setScope(p.key)}
                className={`px-3 py-1.5 text-xs rounded border ${
                  scope === p.key
                    ? "border-brass text-parchment bg-ink"
                    : "border-border-log text-muted"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div className="flex gap-2 mb-6 overflow-x-auto">
            {([
              { key: "tous", label: "Tous" },
              { key: "avenir", label: "À venir" },
              { key: "retard", label: "En retard" },
              { key: "faits", label: "Faits" },
            ] as const).map((p) => (
              <button
                key={p.key}
                onClick={() => setFilter(p.key)}
                className={`px-3 py-1.5 text-xs rounded border ${
                  filter === p.key
                    ? "border-brass text-parchment bg-ink"
                    : "border-border-log text-muted"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </>
      }
    >

      {!hasScope ? (
        <p className="text-sm text-muted mb-4">
          Aucun {scope === "subscriptions" ? "abonnement" : "rappel"} pour le moment.
        </p>
      ) : visible.length === 0 ? (
        <p className="text-sm text-muted mb-4">Aucun élément pour ce filtre.</p>
      ) : null}

      {pending > 0 && (
        <p className="text-xs text-brass mb-4">
          {pending} modification{pending > 1 ? "s" : ""} en attente de synchronisation
        </p>
      )}

      <div className="border-l border-border-log pl-6">
        {visible.map((r: R) => (
          <div key={r.id} className="relative pb-6">
            <button
              onClick={() => setOpen({ r })}
              className="relative block w-full text-left cursor-pointer group"
            >
              <div
                className={`absolute -left-[29px] top-1.5 w-2.5 h-2.5 rounded-full ${dotColor(r)}`}
              />
              <div className="flex items-center justify-between bg-surface border border-border-log rounded-md px-4 py-3 group-hover:border-brass">
                <div className="min-w-0 flex-1 mr-3">
                  <div className="flex items-center gap-2 mb-1 flex-wrap">
                    <span className="font-mono-log text-xs text-muted">
                      {new Date(r.dueDate).toLocaleDateString("fr-FR")} ·{" "}
                      {TYPE_LABELS[r.type] ?? r.type}
                    </span>
                    {r.category && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-muted">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: r.category.color || "#888" }}
                        />
                        <span className="truncate">{r.category.name}</span>
                      </span>
                    )}
                    {r.estimatedAmount != null && (
                      <span className="font-mono-log text-xs text-brass">
                        ~{Number(r.estimatedAmount).toLocaleString("fr-FR")} {currency}
                      </span>
                    )}
                    {r.items && r.items.length > 0 && (
                      <span className="font-mono-log text-[10px] text-brass">
                        ☐ {r.items.filter((i: any) => i.checked).length}/{r.items.length}
                      </span>
                    )}
                  </div>
                  <p className="text-parchment truncate">{r.title}</p>
                  {r.description && (
                    <p className="text-sm text-muted truncate">{r.description}</p>
                  )}
                </div>
                <StatusStamp status={derivedStatus(r)} />
              </div>
            </button>
            {derivedStatus(r) === "OVERDUE" && (
              <div className="flex justify-end mt-1.5">
                <button
                  onClick={() => setSnooze(r)}
                  className="px-3 py-1 text-xs rounded border border-rust text-rust hover:bg-rust hover:text-parchment"
                >
                  Repousser
                </button>
              </div>
            )}
          </div>
        ))}
      </div>

      {open && (
        <ReminderModal
          r={open.r}
          defaultType={open.defaultType}
          categories={categories}
          currency={currency}
          closing={openClosing}
          onClose={closeReminderModal}
          onSaved={handleSaved}
        />
      )}

      {snooze && (
        <SnoozeModal
          r={snooze}
          onClose={() => setSnooze(null)}
          onSaved={handleSaved}
        />
      )}
    </PageLayout>
  );
}

function ReminderModal({
  r,
  closing = false,
  onClose,
  onSaved,
  defaultType,
  categories = [],
  currency = "XOF",
}: {
  r?: R;
  closing?: boolean;
  onClose: () => void;
  onSaved: (updated: R | null, deletedId?: string, added?: R) => void;
  defaultType?: string;
  categories?: any[];
  currency?: string;
}) {
  const isNew = !r;
  const isSub = r?.type === "SUBSCRIPTION";
  const atEcheance =
    !!r && isSub && dayjs(r.dueDate).isBefore(dayjs().add(5, "day"));
  const [title, setTitle] = useState(r?.title ?? "");
  const [description, setDescription] = useState(r?.description ?? "");
  const [type, setType] = useState<string>(r?.type ?? defaultType ?? "TASK");
   const dateLabel =
     type === "SUBSCRIPTION" ? "Prochaine échéance" : "Date et heure du rappel";
   const [due, setDue] = useState(
     r ? dayjs(r.dueDate).format("YYYY-MM-DDTHH:mm") : ""
   );
   const [startDate, setStartDate] = useState(
     r?.startDate ? dayjs(r.startDate).format("YYYY-MM-DDTHH:mm") : ""
   );
  const [estimatedAmount, setEstimatedAmount] = useState(
    r?.estimatedAmount != null ? String(Number(r.estimatedAmount)) : ""
  );
  const [categoryId, setCategoryId] = useState(r?.categoryId ?? "");
  const [isRecurring, setIsRecurring] = useState<boolean>(r?.isRecurring ?? false);
  const [frequency, setFrequency] = useState<string>(r?.frequency ?? "MONTHLY");
  const [customIntervalDays, setCustomIntervalDays] = useState<string>(
    r?.customIntervalDays != null ? String(r.customIntervalDays) : ""
  );
  const [recurrenceEndDate, setRecurrenceEndDate] = useState<string>(
    r?.recurrenceEndDate ? dayjs.utc(r.recurrenceEndDate).format("YYYY-MM-DD") : ""
  );
  const [notifyTiming, setNotifyTiming] = useState<string>(
    r?.notifyTiming ?? "REALTIME"
  );
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [itemLoadingId, setItemLoadingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const [hasChecklist, setHasChecklist] = useState(
    (r?.items?.length ?? 0) > 0
  );
  const [checklistItems, setChecklistItems] = useState<{ label: string; checked?: boolean }[]>(
    r?.items?.map((i: any) => ({ label: i.label, checked: i.checked })) ?? []
  );
  const addChecklistItem = () =>
    setChecklistItems((l) => [...l, { label: "" }]);
  const removeChecklistItem = (idx: number) =>
    setChecklistItems((l) => l.filter((_, i) => i !== idx));

  const [editing, setEditing] = useState(isNew === true);
  const [confirming, setConfirming] = useState(false);

  const toggleStatus = async () => {
    if (!r) return;
    setSaving(true);
    try {
      if (r.status === "DONE") {
        if (!navigator.onLine) return;
        const res = await fetch(`/api/reminders/${r.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "PENDING" }),
        });
        if (res.ok) {
          const updated = await res.json();
          onSaved(updated);
        }
        return;
      }

      const rawDone = navigator.onLine
        ? await fetch(`/api/reminders/${r.id}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ status: "DONE" }),
          }).catch(() => null)
        : null;
      if (rawDone && !rawDone.ok && !notSaved(rawDone)) return;
      const doneRes = rawDone && rawDone.ok ? rawDone : null;
      const doneReminder: R = doneRes
        ? await doneRes.json()
        : { ...r, status: "DONE", completedAt: new Date().toISOString() };
      if (!doneRes) enqueue({ kind: "setStatus", reminderId: r.id, status: "DONE" });

      if (r.isRecurring) {
        const nd = nextDue(dayjs(), r);
        const end = r.recurrenceEndDate
          ? dayjs.utc(r.recurrenceEndDate).format("YYYY-MM-DD")
          : null;
        if (!end || nd.format("YYYY-MM-DD") <= end) {
          const payload: any = {
            id: newId(),
            title: r.title,
            description: r.description || undefined,
            type: r.type,
            dueDate: nd.toISOString(),
            estimatedAmount: r.estimatedAmount != null ? Number(r.estimatedAmount) : undefined,
            categoryId: r.categoryId || undefined,
            isRecurring: true,
            frequency: r.frequency,
            ...(r.frequency === "CUSTOM" && r.customIntervalDays
              ? { customIntervalDays: Number(r.customIntervalDays) }
              : {}),
            ...(r.recurrenceEndDate
              ? { recurrenceEndDate: r.recurrenceEndDate }
              : {}),
            status: "PENDING",
            ...(r.items && r.items.length > 0
              ? { items: r.items.map((i: any) => ({ id: newId(), label: i.label })) }
              : {}),
          };
          const newRes = doneRes
            ? await fetch("/api/reminders", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
              }).catch(() => null)
            : null;
          if (newRes?.ok) {
            const created: R = await newRes.json();
            onSaved(doneReminder, undefined, created);
            return;
          }
          if (newRes === null) {
            const created = buildLocalReminder(payload, categories);
            enqueue({ kind: "create", reminder: created, body: payload });
            onSaved(doneReminder, undefined, created);
            return;
          }
        }
      }
      onSaved(doneReminder);
    } finally {
      if (alive.current) setSaving(false);
    }
  };

  const renew = async () => {
    if (!r) return;
    setSaving(true);
    try {
      const nd = nextDue(dayjs(), r);
      const end = r.recurrenceEndDate
        ? dayjs.utc(r.recurrenceEndDate).format("YYYY-MM-DD")
        : null;
      if (end && nd.format("YYYY-MM-DD") > end) {
        const res = await fetch(`/api/reminders/${r.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ isRecurring: false, status: "DONE" }),
        });
        if (res.ok) {
          const updated = await res.json();
          onSaved(updated);
        }
        return;
      }
      const res = await fetch(`/api/reminders/${r.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dueDate: nd.toISOString() }),
      });
      if (res.ok) {
        const updated = await res.json();
        onSaved(updated);
      }
    } finally {
      if (alive.current) setSaving(false);
    }
  };

  const revoke = async () => {
    if (!r) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/reminders/${r.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isRecurring: false, status: "DONE" }),
      });
      if (res.ok) {
        const updated = await res.json();
        onSaved(updated);
      }
    } finally {
      if (alive.current) setSaving(false);
    }
  };

  const submit = async () => {
    setError("");
    if (!title.trim()) return setError("Le titre est requis.");
    if (!due) return setError("La date est requise.");
    if (startDate && new Date(startDate) > new Date(due)) {
      return setError("La date de début doit être avant ou égale à la date d'échéance.");
    }
    setSaving(true);
    try {
      const amt = estimatedAmount ? parseFloat(String(estimatedAmount).replace(",", ".")) : undefined;
      const payload: any = {
        title: title.trim(),
        description: description || undefined,
        type,
        startDate: startDate ? new Date(startDate).toISOString() : null,
        dueDate: new Date(due).toISOString(),
        estimatedAmount: amt && !isNaN(amt) && amt > 0 ? amt : null,
        categoryId: categoryId || null,
        isRecurring,
        notifyTiming,
        ...(isRecurring
          ? {
              frequency,
              ...(frequency === "CUSTOM" && customIntervalDays
                ? { customIntervalDays: Number(customIntervalDays) }
                : {}),
              ...(recurrenceEndDate
                ? { recurrenceEndDate: `${recurrenceEndDate}T23:59:59.000Z` }
                : {}),
            }
          : { frequency: undefined, customIntervalDays: undefined, recurrenceEndDate: undefined }),
        ...(hasChecklist && checklistItems.some((i) => i.label.trim())
          ? { items: checklistItems.filter((i) => i.label.trim()).map((i) => ({ label: i.label.trim(), checked: i.checked ?? false })) }
          : { items: [] }),
      };
      if (isNew) {
        const body = {
          ...payload,
          id: newId(),
          items: (payload.items ?? []).map((i: any) => ({ ...i, id: newId() })),
        };
        let saved: R | null = null;
        if (navigator.onLine) {
          const res = await fetch("/api/reminders", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }).catch(() => null);
          if (res && res.ok) saved = await res.json().catch(() => null);
          else if (res && !notSaved(res)) {
            const data = await res.json().catch(() => ({}));
            return setError(
              data?.error?.formErrors?.join(", ") || "Erreur lors de l'enregistrement."
            );
          }
        }
        if (!saved) {
          saved = buildLocalReminder(body, categories);
          enqueue({ kind: "create", reminder: saved, body });
        }
        onSaved(saved);
        return;
      }

      if (!navigator.onLine) return setError("Modification indisponible hors ligne.");
      const res = await fetch(`/api/reminders/${r!.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }).catch(() => null);
      if (!res) return setError("Connexion impossible, réessaie.");
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        return setError(
          data?.error?.formErrors?.join(", ") || "Erreur lors de l'enregistrement."
        );
      }
      const saved: R = await res.json();
      onSaved(saved);
    } finally {
      if (alive.current) setSaving(false);
    }
  };

  const remove = async () => {
    if (!r) return;
    if (!confirming) return setConfirming(true);
    setConfirming(false);
    setDeleting(true);
    try {
      const res = await fetch(`/api/reminders/${r.id}`, { method: "DELETE" });
      if (res.ok) onSaved(null, r.id);
    } finally {
      if (alive.current) setDeleting(false);
    }
  };

  const canSave = title.trim().length > 0 && !!due;

  return (
    <>
      <div
        className={`pwa-sheet-overlay fixed inset-0 flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4${
          closing ? " is-closing" : ""
        }`}
        onClick={onClose}
      >
      <div
        className={`pwa-sheet w-full sm:max-w-md max-h-[90vh] overflow-y-auto rounded-t-2xl sm:rounded-lg bg-surface border-0 sm:border border-border-log p-4 text-parchment${
          closing ? " is-closing" : ""
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-display text-lg">
            {isNew ? "Nouveau rappel" : editing ? "Modifier le rappel" : r?.title}
          </h2>
          <button
            onClick={onClose}
            aria-label="Fermer"
            className="text-muted hover:text-parchment text-sm"
          >
            ✕
          </button>
        </div>

        {editing ? (
          <div className="space-y-3">
            <div>
              <label className="block text-xs text-muted mb-1">Titre</label>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full rounded border border-border-log bg-ink px-2 py-1.5 text-sm outline-none focus:border-brass"
              />
            </div>

            <div>
              <label className="block text-xs text-muted mb-1">Description</label>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={2}
                className="w-full rounded border border-border-log bg-ink px-2 py-1.5 text-sm outline-none focus:border-brass"
              />
            </div>

            <div>
              <label className="block text-xs text-muted mb-1">Type</label>
              <select
                value={type}
                onChange={(e) => setType(e.target.value)}
                className="w-full rounded border border-border-log bg-ink px-2 py-1.5 text-sm outline-none focus:border-brass"
              >
                {Object.entries(TYPE_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs text-muted mb-1">
                Date de début (optionnel)
              </label>
              <input
                type="datetime-local"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="block w-full min-w-0 max-w-full rounded border border-border-log bg-ink px-2 py-1.5 text-sm outline-none focus:border-brass"
              />
              <p className="text-xs text-muted mt-1">
                Laisse vide pour garder le comportement actuel (anticipation à partir de la création du rappel).
              </p>
            </div>

            <div>
              <label className="block text-xs text-muted mb-1">{dateLabel}</label>
              <input
                type="datetime-local"
                value={due}
                onChange={(e) => setDue(e.target.value)}
                className="block w-full min-w-0 max-w-full rounded border border-border-log bg-ink px-2 py-1.5 text-sm outline-none focus:border-brass"
              />
            </div>

            <div>
              <label className="block text-xs text-muted mb-1">
                Prix estimé ({currency}) (optionnel)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={estimatedAmount}
                onChange={(e) => setEstimatedAmount(e.target.value)}
                placeholder="ex: 5000"
                className="w-full rounded border border-border-log bg-ink px-2 py-1.5 text-sm outline-none focus:border-brass"
              />
            </div>

            <div>
              <label className="block text-xs text-muted mb-1">
                Catégorie (optionnel)
              </label>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full rounded border border-border-log bg-ink px-2 py-1.5 text-sm outline-none focus:border-brass"
              >
                <option value="">Aucune</option>
                {categories
                  .filter((c: any) => c.type === "EXPENSE")
                  .map((c: any) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label className="block text-xs text-muted mb-1">Notification</label>
              <select
                value={notifyTiming}
                onChange={(e) => setNotifyTiming(e.target.value)}
                className="w-full rounded border border-border-log bg-ink px-2 py-1.5 text-sm outline-none focus:border-brass"
              >
                <option value="REALTIME">À l&apos;échéance (temps réel)</option>
                <option value="MORNING">Le matin (résumé 7h)</option>
              </select>
            </div>

            {type !== "SUBSCRIPTION" && (
              <>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={hasChecklist}
                    onChange={(e) => {
                      setHasChecklist(e.target.checked);
                      if (e.target.checked && checklistItems.length === 0) {
                        setChecklistItems([{ label: "" }]);
                      }
                    }}
                    className="accent-brass"
                  />
                  Checklist
                </label>

                {hasChecklist && (
                  <div className="space-y-2 pl-1 border-l border-border-log">
                    {checklistItems.map((item, idx) => (
                      <div key={idx} className="flex gap-2 items-center">
                        <input
                          value={item.label}
                          onChange={(e) =>
                            setChecklistItems((l) =>
                              l.map((it, i) =>
                                i === idx ? { ...it, label: e.target.value } : it
                              )
                            )
                          }
                          placeholder="Élément..."
                          className={`${inputCls} flex-1 min-w-0`}
                        />
                        <button
                          onClick={() => removeChecklistItem(idx)}
                          aria-label="Supprimer"
                          className="text-rust hover:underline text-sm shrink-0"
                        >
                          ✕
                        </button>
                      </div>
                    ))}
                    <button
                      onClick={addChecklistItem}
                      className="text-xs text-brass hover:underline flex items-center gap-1"
                    >
                      + Ajouter
                    </button>
                  </div>
                )}
              </>
            )}

            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={isRecurring}
                onChange={(e) => setIsRecurring(e.target.checked)}
                className="accent-brass"
              />
              Récurrent
            </label>

            {isRecurring && (
              <div className="space-y-3 pl-1 border-l border-border-log">
                <div>
                  <label className="block text-xs text-muted mb-1">Fréquence</label>
                  <select
                    value={frequency}
                    onChange={(e) => setFrequency(e.target.value)}
                    className="w-full rounded border border-border-log bg-ink px-2 py-1.5 text-sm outline-none focus:border-brass"
                  >
                    {Object.entries(FREQ_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>
                {frequency === "CUSTOM" && (
                  <div>
                    <label className="block text-xs text-muted mb-1">
                      Intervalle (jours)
                    </label>
                    <input
                      type="number"
                      min="1"
                      value={customIntervalDays}
                      onChange={(e) => setCustomIntervalDays(e.target.value)}
                      className="w-full rounded border border-border-log bg-ink px-2 py-1.5 text-sm outline-none focus:border-brass"
                    />
                  </div>
                )}
                <div>
                  <label className="block text-xs text-muted mb-1">
                    Fin de récurrence (optionnel)
                  </label>
                  <input
                    type="date"
                    value={recurrenceEndDate}
                    onChange={(e) => setRecurrenceEndDate(e.target.value)}
                    className="w-full min-w-0 rounded border border-border-log bg-ink px-2 py-1.5 text-sm outline-none focus:border-brass"
                  />
                </div>
              </div>
            )}

            {error && <p className="text-xs text-rust">{error}</p>}
          </div>
        ) : (
          <div className="space-y-3">
            <div>
              <p className="text-xs text-muted mb-1">Type</p>
              <p className="text-sm">{TYPE_LABELS[r?.type] ?? r?.type}</p>
            </div>
            {r?.startDate && (
              <div>
                <p className="text-xs text-muted mb-1">Date de début</p>
                <p className="text-sm">
                  {dayjs(r.startDate).format("D MMMM YYYY à HH:mm")}
                </p>
              </div>
            )}
            <div>
              <p className="text-xs text-muted mb-1">{dateLabel}</p>
              <p className="text-sm">
                {dayjs(r?.dueDate).format("D MMMM YYYY à HH:mm")}
              </p>
            </div>
            {r?.estimatedAmount != null && (
              <div>
                <p className="text-xs text-muted mb-1">Prix estimé</p>
                <p className="font-mono-log text-sm text-brass">
                  ~{Number(r.estimatedAmount).toLocaleString("fr-FR")} {currency}
                </p>
              </div>
            )}
            {r?.category && (
              <div>
                <p className="text-xs text-muted mb-1">Catégorie</p>
                <p className="text-sm flex items-center gap-1.5">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: r.category.color || "#888" }}
                  />
                  <span>{r.category.name}</span>
                </p>
              </div>
            )}
            {r?.completedAt && (
              <div>
                <p className="text-xs text-muted mb-1">Terminé le</p>
                <p className="text-sm text-teal-log font-mono-log">
                  {dayjs(r.completedAt).format("D MMMM YYYY à HH:mm")}
                </p>
              </div>
            )}
            {r?.description && (
              <div>
                <p className="text-xs text-muted mb-1">
                  {r.type === "PURCHASE" ? "Ingrédients" : "Description"}
                </p>
                <p className="text-sm whitespace-pre-line">{r.description}</p>
              </div>
            )}
            {r?.items && r.items.length > 0 && (() => {
              const sorted = [...r.items].sort(
                (a: any, b: any) => Number(a.checked) - Number(b.checked) || a.order - b.order
              );
              const allChecked = sorted.every((i: any) => i.checked);
              return (
                <div>
                  <p className="text-xs text-muted mb-1">Checklist</p>
                  <ul className="space-y-1">
                    {sorted.map((item: any) => (
                      <li key={item.id} className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={item.checked}
                          onChange={async () => {
                            setItemLoadingId(item.id);
                            const res = navigator.onLine
                              ? await fetch(`/api/reminders/${r.id}/items/${item.id}`, {
                                  method: "PUT",
                                  headers: { "Content-Type": "application/json" },
                                  body: JSON.stringify({ checked: true }),
                                }).catch(() => null)
                              : null;
                            if (res?.ok) {
                              const updated: R = await res.json();
                              onSaved(updated);
                            } else if (notSaved(res)) {
                              const op = {
                                kind: "checkItem" as const,
                                reminderId: r.id,
                                itemId: item.id,
                              };
                              enqueue(op);
                              onSaved(applyQueue([r], [op])[0]);
                            }
                            setItemLoadingId(null);
                          }}
                           disabled={itemLoadingId === item.id}
                          className="accent-brass"
                        />
                        {itemLoadingId === item.id && <Spinner className="ml-1" />}
                        <span
                          className={`text-sm ${
                            item.checked ? "line-through text-muted" : ""
                          }`}
                        >
                          {item.label}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })()}
            {r?.isRecurring && (
              <div>
                <p className="text-xs text-muted mb-1">Récurrence</p>
                <p className="text-sm">
                  {FREQ_LABELS[r.frequency] ?? r.frequency}
                  {r.frequency === "CUSTOM" && r.customIntervalDays
                    ? ` (${r.customIntervalDays} j)`
                    : ""}
                </p>
              </div>
            )}
            <div>
              <p className="text-xs text-muted mb-1">Statut</p>
              <StatusStamp status={derivedStatus(r!)} />
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 mt-4">
          <div className="flex items-center gap-3 flex-wrap">
            {!isNew && isSub && atEcheance && (
              <button
                onClick={renew}
                disabled={saving}
                className="text-xs text-teal-log hover:underline disabled:opacity-50 flex items-center gap-1.5"
              >
                {saving && <Spinner />}
                Renouveler
              </button>
            )}
            {!isNew && isSub && (
              <button
                onClick={revoke}
                disabled={saving}
                className="text-xs text-rust hover:underline disabled:opacity-50 flex items-center gap-1.5"
              >
                {saving && <Spinner />}
                Révoquer
              </button>
            )}
            {!isNew && (
              <button
                onClick={remove}
                disabled={deleting}
                className="text-xs text-rust hover:underline disabled:opacity-50 flex items-center gap-1.5"
              >
                {deleting && <Spinner />}
                Supprimer
              </button>
            )}
            {!isNew && !isSub && !editing && (
              <button
                onClick={toggleStatus}
                disabled={saving}
                className="text-xs text-teal-log hover:underline disabled:opacity-50 flex items-center gap-1.5"
              >
                {saving && <Spinner />}
                {r?.status === "DONE" ? "Marquer à faire" : "Marquer fait"}
              </button>
            )}
          </div>
          <div className="flex gap-2 ml-auto">
            {editing ? (
              <>
                <button
                  onClick={() => (isNew ? onClose() : setEditing(false))}
                  disabled={saving || deleting}
                  className="px-3 py-1.5 text-xs rounded border border-border-log text-muted hover:text-parchment disabled:opacity-50"
                >
                  Annuler
                </button>
                <button
                  onClick={submit}
                  disabled={!canSave || saving || deleting}
                  className={`px-3 py-1.5 text-xs rounded font-medium flex items-center gap-1.5 ${
                    canSave && !saving && !deleting
                      ? "bg-brass text-ink hover:opacity-90 cursor-pointer"
                      : "bg-surface-raised text-muted cursor-not-allowed"
                  }`}
                >
                  {saving && <Spinner />}
                  Enregistrer
                </button>
              </>
            ) : (
              <button
                onClick={() => setEditing(true)}
                className="px-3 py-1.5 text-xs rounded bg-brass text-ink font-medium hover:opacity-90"
              >
                Modifier
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
    {confirming && (
      <ConfirmDialog
        title="Supprimer le rappel ?"
        message="Cette action est définitive."
        onCancel={() => setConfirming(false)}
        onConfirm={remove}
      />
    )}
    </>
  );
}

// Mini-feuille « Repousser » : reporte l'échéance d'un rappel en retard.
// Le PUT remet sentStages et lastNudgeAt à zéro côté serveur, donc les paliers
// et la relance 12 h repartent à neuf pour la nouvelle date.
function SnoozeModal({
  r,
  onClose,
  onSaved,
}: {
  r: R;
  onClose: () => void;
  onSaved: (updated: R) => void;
}) {
  const [value, setValue] = useState(() => defaultSnoozeValue(r));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const submit = async () => {
    if (!value) return;
    setSaving(true);
    setError("");
    try {
      const res = await fetch(`/api/reminders/${r.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dueDate: new Date(value).toISOString() }),
      }).catch(() => null);
      if (!res) return setError("Connexion impossible, réessaie.");
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        return setError(
          data?.error?.formErrors?.join(", ") || "Erreur lors du report."
        );
      }
      onSaved(await res.json());
    } finally {
      if (alive.current) setSaving(false);
    }
  };

  return (
    <div
      className="pwa-sheet-overlay fixed inset-0 flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="pwa-sheet w-full sm:max-w-sm rounded-t-2xl sm:rounded-lg bg-surface border-0 sm:border border-border-log p-4 text-parchment"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-display text-lg">Repousser</h2>
          <button
            onClick={onClose}
            aria-label="Fermer"
            className="text-muted hover:text-parchment text-sm"
          >
            ✕
          </button>
        </div>

        <p className="text-sm text-muted mb-3 truncate">{r.title}</p>

        <label className="block text-xs text-muted mb-1">Nouvelle échéance</label>
        <input
          type="datetime-local"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="block w-full min-w-0 max-w-full rounded border border-border-log bg-ink px-2 py-1.5 text-sm outline-none focus:border-brass"
        />

        {error && <p className="text-xs text-rust mt-2">{error}</p>}

        <div className="flex gap-2 mt-4">
          <button
            onClick={onClose}
            className="flex-1 rounded border border-border-log text-muted px-3 py-2 text-sm"
          >
            Annuler
          </button>
          <button
            onClick={submit}
            disabled={saving || !value}
            className="flex-1 rounded bg-brass text-ink px-3 py-2 text-sm font-medium disabled:opacity-50 flex items-center justify-center"
          >
            {saving ? <Spinner /> : "Reporter"}
          </button>
        </div>
      </div>
    </div>
  );
}
