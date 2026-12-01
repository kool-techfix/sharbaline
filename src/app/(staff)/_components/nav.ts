import { t } from "@/lib/i18n";
import type { NavItem } from "@/components/Sidebar";
import { ROLE_HOME } from "@/server/auth/stage";
import type { Role } from "@/server/permissions/roles";

/**
 * Navigation for each role's workspace. Grows with each slice; every link target must itself
 * call requireRole()/requireSignedIn() (D-025), so this list is never what enforces access.
 * "My account" lives in the account menu in the top bar (D-039).
 */
export function navFor(role: Role): NavItem[] {
  if (role === "front_desk") {
    return [
      { href: "/front-desk", label: t("staff.patients"), icon: "patients" },
      { href: "/front-desk/queue", label: t("staff.queue"), icon: "queue" },
    ];
  }
  if (role === "nurse") {
    return [
      { href: ROLE_HOME[role], label: t("staff.queue"), icon: "queue" },
      { href: "/nurse/patients", label: t("staff.patients"), icon: "patients" },
    ];
  }
  if (role === "doctor") {
    return [
      { href: ROLE_HOME[role], label: t("staff.queue"), icon: "queue" },
      { href: "/doctor/patients", label: t("staff.patients"), icon: "patients" },
    ];
  }
  if (role === "admin") {
    return [
      { href: ROLE_HOME[role], label: t("staff.home"), icon: "home" },
      { href: "/admin/patients", label: t("staff.patients"), icon: "patients" },
      { href: "/admin/break-glass", label: t("staff.breakGlass"), icon: "breakGlass" },
      { href: "/admin/users", label: t("staff.users"), icon: "users" },
    ];
  }
  return [{ href: ROLE_HOME[role], label: t("staff.home"), icon: "home" }];
}
