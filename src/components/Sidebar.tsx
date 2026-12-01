"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Clock, House, ShieldAlert, UserCog, Users, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** Icon names, not components: items are built on the server and passed to this client component. */
export type NavIcon = "home" | "patients" | "queue" | "users" | "breakGlass";

const ICONS: Record<NavIcon, LucideIcon> = {
  home: House,
  patients: Users,
  queue: Clock,
  users: UserCog,
  breakGlass: ShieldAlert,
};

export interface NavItem {
  href: string;
  label: string;
  icon: NavIcon;
}

/** A link is current on its own page and on pages below it (e.g. /admin/users/123). */
function isCurrent(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * Role-based navigation (D-026), laid out as in the design references (D-039): brand at the top,
 * links with icons, a footer at the bottom. Hiding links is convenience only, every page checks
 * the role itself (D-025). Below md it becomes a row above the page.
 */
export function Sidebar({
  label,
  items,
  brand,
  footer,
}: {
  label: string;
  items: NavItem[];
  brand: ReactNode;
  footer?: ReactNode;
}) {
  const pathname = usePathname();
  // Only the most specific match is "current", so Home (/admin) isn't current on /admin/users.
  const current = items
    .filter((item) => isCurrent(pathname, item.href))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;

  return (
    <aside className="flex flex-col gap-4 border-b border-border bg-surface px-3 py-4 md:sticky md:top-0 md:h-dvh md:w-56 md:shrink-0 md:gap-6 md:border-r md:border-b-0">
      {brand}
      <nav aria-label={label}>
        <ul className="flex flex-wrap gap-1 md:flex-col">
          {items.map((item) => {
            const Icon = ICONS[item.icon];
            const isActive = item.href === current;
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  aria-current={isActive ? "page" : undefined}
                  className={cn(
                    "flex min-h-11 items-center gap-3 rounded-md px-3 text-base font-semibold text-text hover:bg-primary-soft",
                    isActive && "bg-primary-soft text-primary",
                  )}
                >
                  <Icon aria-hidden="true" className="size-5 shrink-0" />
                  {item.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      {footer ? <div className="hidden border-t border-border pt-4 md:mt-auto md:block">{footer}</div> : null}
    </aside>
  );
}
