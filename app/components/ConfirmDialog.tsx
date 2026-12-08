"use client";

import { useEffect } from "react";
import { useSheetClose } from "@/app/lib/use-sheet-close";

export function ConfirmDialog({
  title,
  message,
  confirmLabel = "Supprimer",
  cancelLabel = "Annuler",
  onCancel,
  onConfirm,
}: {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  // Dialogue auto-géré : le démontage arrive par ces callbacks, donc le hook
  // vit ici (dans la modale) — requestClose joue la sortie puis appelle le
  // callback, qui démonte. requestClose est stable : pas de ré-abonnement clavier.
  const { closing: cancelClosing, requestClose: requestCloseCancel } =
    useSheetClose(onCancel);
  const { closing: confirmClosing, requestClose: requestCloseConfirm } =
    useSheetClose(onConfirm);
  const closing = cancelClosing || confirmClosing;

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") requestCloseCancel();
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [requestCloseCancel]);

  return (
    <div
      className={`pwa-sheet-overlay fixed inset-0 flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4${
        closing ? " is-closing" : ""
      }`}
      style={{ zIndex: 70 }}
      onClick={requestCloseCancel}
      role="alertdialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        className={`pwa-sheet w-full sm:max-w-sm rounded-t-2xl sm:rounded-lg bg-surface border-0 sm:border border-border-log p-4 text-parchment${
          closing ? " is-closing" : ""
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="font-display text-base mb-1">{title}</h2>
        <p className="text-sm text-muted">{message}</p>
        <div className="flex gap-2 mt-4 justify-end">
          <button
            onClick={requestCloseCancel}
            className="px-3 py-1.5 text-xs rounded border border-border-log text-muted hover:text-parchment"
          >
            {cancelLabel}
          </button>
          <button
            onClick={requestCloseConfirm}
            className="px-3 py-1.5 text-xs rounded font-medium bg-rust text-ink hover:opacity-90 cursor-pointer"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
