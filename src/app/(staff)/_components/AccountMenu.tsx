"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { t } from "@/lib/i18n";
import { initialsOf } from "@/lib/initials";
import { cn } from "@/lib/utils";

/**
 * The account button in the top bar (D-039): avatar, name and role, opening a panel with the
 * account link, role switching and sign out. A disclosure, not an ARIA menu: the panel holds
 * ordinary links and form buttons reached with Tab. Escape closes it and returns focus.
 */
export function AccountMenu({ name, role, children }: { name: string; role: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const [openedOn, setOpenedOn] = useState(pathname);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  // Navigating from inside the panel closes it (adjusting state during render, not in an effect).
  if (open && openedOn !== pathname) setOpen(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    const onPointer = (event: PointerEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    const onFocus = (event: FocusEvent) => {
      if (root.current && event.target instanceof Node && !root.current.contains(event.target)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("focusin", onFocus);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("focusin", onFocus);
    };
  }, [open]);

  return (
    <div ref={root} className="relative">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          setOpenedOn(pathname);
          setOpen((value) => !value);
        }}
        className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 text-left hover:bg-primary-soft"
      >
        <span
          aria-hidden="true"
          className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary-soft font-bold text-primary"
        >
          {initialsOf(name)}
        </span>
        <span className="flex flex-col leading-tight sm:flex-row sm:items-center sm:gap-2">
          <span className="font-semibold text-heading">{name}</span>
          <span className="w-fit rounded-full bg-neutral-bg px-2 py-0.5 text-sm font-semibold text-neutral-text">
            {role}
          </span>
        </span>
        <ChevronDown aria-hidden="true" className={cn("size-5 text-muted transition-transform", open && "rotate-180")} />
        <span className="sr-only">{t("staff.accountMenu")}</span>
      </button>
      <div
        id={panelId}
        hidden={!open}
        className="absolute right-0 z-20 mt-2 w-72 space-y-3 rounded-md border border-border bg-surface p-3 shadow-lg"
      >
        {children}
      </div>
    </div>
  );
}
