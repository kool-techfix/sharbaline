import type { ReactNode } from "react";
import Link from "next/link";
import { HeartPulse, Lock, LogOut, UserRound } from "lucide-react";
import { Sidebar } from "@/components/Sidebar";
import { Button } from "@/components/ui/button";
import { ConnectionProvider, LiveConnectionChip } from "@/components/connection/ConnectionProvider";
import { t } from "@/lib/i18n";
import { serverEnv } from "@/server/config/env";
import { requireSignedIn } from "@/server/http/guard";
import { currentIdleMs } from "@/server/services/auth/session";
import { signOut } from "./actions";
import { AccountMenu } from "./_components/AccountMenu";
import { IdleLock } from "./_components/IdleLock";
import { LockedPage } from "./_components/LockedPage";
import { RoleSwitcher } from "./_components/RoleSwitcher";
import { navFor } from "./_components/nav";

export const dynamic = "force-dynamic";

function Brand() {
  return (
    <div className="flex items-center gap-3 px-1">
      <span
        aria-hidden="true"
        className="flex size-10 shrink-0 items-center justify-center rounded-md bg-primary-soft text-primary"
      >
        <HeartPulse className="size-6" />
      </span>
      <span className="flex flex-col leading-tight">
        <span className="font-bold text-heading">{serverEnv().HOSPITAL_NAME}</span>
        <span className="text-sm text-muted">{t("app.staffPortal")}</span>
      </span>
    </div>
  );
}

/**
 * Every staff page sits behind this layout, laid out as in the design references (D-039):
 * a full-height sidebar, a top bar with the connection state and the account menu, and the page
 * on the tinted canvas. A locked session renders only the lock screen, never the page, with the
 * brand and connection state still shown (rule 16). The layout is not the enforcement point:
 * each page also calls requireRole()/requireSignedIn(), which refuse locked sessions (D-025).
 */
export default async function StaffLayout({ children }: { children: ReactNode }) {
  const session = await requireSignedIn({ allowLocked: true });
  const name = session.user.displayName;
  const idleMs = currentIdleMs();

  const lockedFrame = (
    <header className="flex min-h-16 flex-wrap items-center justify-between gap-3 border-b border-border bg-surface px-4">
      <Brand />
      <LiveConnectionChip />
    </header>
  );

  return (
    <ConnectionProvider>
      {session.status === "locked" ? (
        <div className="flex min-h-dvh flex-col">
          {lockedFrame}
          <LockedPage displayName={name} />
        </div>
      ) : (
        <IdleLock idleMs={idleMs} displayName={name} lockedFrame={lockedFrame}>
          <div className="flex min-h-dvh flex-col md:flex-row">
            <Sidebar
              label={t("staff.nav")}
              items={navFor(session.role)}
              brand={<Brand />}
              footer={
                <p className="flex items-center gap-2 px-1 text-sm font-semibold text-muted">
                  <Lock aria-hidden="true" className="size-4 shrink-0" />
                  {t("staff.autoLock", { minutes: Math.max(1, Math.round(idleMs / 60_000)) })}
                </p>
              }
            />
            <div className="flex min-w-0 flex-1 flex-col">
              <header className="flex min-h-16 flex-wrap items-center justify-end gap-x-4 gap-y-2 border-b border-border bg-surface px-4 py-2 md:px-6">
                <LiveConnectionChip />
                <AccountMenu name={name} role={t(`role.${session.role}`)}>
                  <Link
                    href="/account"
                    className="flex min-h-11 items-center gap-2 rounded-md px-3 font-semibold text-primary hover:bg-primary-soft"
                  >
                    <UserRound aria-hidden="true" className="size-5 shrink-0" />
                    {t("staff.account")}
                  </Link>
                  <RoleSwitcher roles={session.user.roles} active={session.role} />
                  <form action={signOut} className="border-t border-border pt-3">
                    <Button type="submit" variant="secondary" className="w-full">
                      <LogOut aria-hidden="true" />
                      {t("staff.signOut")}
                    </Button>
                  </form>
                </AccountMenu>
              </header>
              <main className="w-full flex-1 px-4 py-8 md:px-8">
                <div className="mx-auto w-full max-w-6xl">{children}</div>
              </main>
            </div>
          </div>
        </IdleLock>
      )}
    </ConnectionProvider>
  );
}
