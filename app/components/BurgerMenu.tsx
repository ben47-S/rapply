"use client";

import { useRef, useState, useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { MoreIcon } from "@/app/components/IconButton";
import { SECONDARY_LINKS, isActive } from "@/app/lib/nav";
import { useSheetClose } from "@/app/lib/use-sheet-close";

export function BurgerMenu({
  align = "right",
  size = "sm",
}: {
  align?: "left" | "right";
  size?: "sm" | "md";
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const pathname = usePathname();
  // Dropdown, pas une feuille : sortie courte (180 ms) calée sur pwa-menu-out.
  const { closing, requestClose } = useSheetClose(() => setOpen(false), 180);
  // Garde-fous : requestClose sur un menu déjà fermé laisserait `closing` vrai
  // 180 ms — rouvrir pendant ce laps montrerait un menu qui se referme. Les
  // refs ne s'écrivent que dans des effets (règle react-hooks/refs).
  const openRef = useRef(false);
  const prevPathname = useRef(pathname);

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        requestClose();
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [open, requestClose]);

  useEffect(() => {
    if (prevPathname.current === pathname) return;
    prevPathname.current = pathname;
    if (openRef.current) requestClose();
  }, [pathname, requestClose]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => (open ? requestClose() : setOpen(true))}
        aria-label="Plus de liens"
        className={`hover:text-parchment transition-colors ${
          size === "md" ? "-m-1 p-1" : ""
        } ${open ? "text-parchment" : "text-muted"}`}
      >
        <MoreIcon className={size === "md" ? "w-6 h-6" : "w-4 h-4"} />
      </button>
      {open && (
        <div
          className={`absolute top-full mt-2 z-50 min-w-[140px] bg-surface-raised border border-border-log rounded-md py-1 shadow-lg pwa-menu${
            closing ? " is-closing" : ""
          } ${align === "left" ? "left-0 origin-top-left" : "right-0 origin-top-right"}`}
        >
          {SECONDARY_LINKS.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={`block px-3 py-2 text-sm transition-colors ${
                isActive(pathname, item.href)
                  ? "text-parchment bg-surface"
                  : "text-muted hover:text-parchment hover:bg-surface"
              }`}
            >
              {item.label}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

