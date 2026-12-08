import { useCallback, useEffect, useRef, useState } from "react";

// Durée de l'animation de fermeture (cf. globals.css : la sortie dure au
// plus 320 ms, on laisse une marge avant le démontage).
const EXIT_MS = 360;

/**
 * Fermeture animée d'une feuille/modale .pwa-sheet.
 *
 * À instancier LÀ OÙ vit l'état qui démonte le composant (le plus souvent le
 * parent) : requestClose() pose la classe `is-closing` (animation de sortie),
 * puis appelle onClose une fois l'animation terminée. Si le hook vivait dans
 * la modale, son démontage prématuré annulerait le timer.
 *
 * - `closing` : à passer à la modale, qui l'applique en classe conditionnelle
 *   sur l'overlay ET la feuille (`${closing ? " is-closing" : ""}`).
 * - `requestClose` : à brancher sur toutes les fermetures (clic overlay, ✕,
 *   sauvegarde, suppression…). Stable et idempotent : un double clic ne
 *   relance pas le timer.
 */
export function useSheetClose(
  onClose: () => void,
  durationMs: number = EXIT_MS
): {
  closing: boolean;
  requestClose: () => void;
} {
  const [closing, setClosing] = useState(false);
  const timer = useRef<number | null>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const requestClose = useCallback(() => {
    if (timer.current !== null) return;
    setClosing(true);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setClosing(false);
      onCloseRef.current();
    }, durationMs);
  }, [durationMs]);

  // Démontage pendant l'animation (navigation, etc.) : on annule le timer.
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    []
  );

  return { closing, requestClose };
}
