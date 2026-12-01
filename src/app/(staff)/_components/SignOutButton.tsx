"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, LogOut } from "lucide-react";
import { FormMessage } from "@/components/FormMessage";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { forgetDraftKey } from "@/lib/offline/draft-key";
import { countUnsent, indexedDbStorage, wipeLocalDrafts } from "@/lib/offline/draft-store";
import { signOut } from "../actions";

/**
 * Sign out, wiping this computer's local drafts (rule 17, D-041). Signing out destroys their
 * key on the server, so typing that never reached the server is lost: say so first.
 */
export function SignOutButton({
  userId,
  variant = "secondary",
  label = t("staff.signOut"),
}: {
  userId: string;
  variant?: "secondary" | "ghost";
  label?: string;
}) {
  const [warning, setWarning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const heading = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (warning) heading.current?.focus();
  }, [warning]);

  async function unsent(): Promise<number> {
    const storage = indexedDbStorage();
    return storage ? countUnsent(storage, userId).catch(() => 0) : 0;
  }

  async function go(confirmed: boolean) {
    setBusy(true);
    setError(null);
    if (!confirmed && (await unsent()) > 0) {
      setBusy(false);
      return setWarning(true);
    }
    forgetDraftKey();
    await wipeLocalDrafts().catch(() => undefined);
    try {
      await signOut();
    } catch (failure) {
      // A redirect is how signing out ends; anything else means the server wasn't reached.
      if (failure instanceof Error && failure.message.includes("NEXT_REDIRECT")) throw failure;
      setError(t("staff.signOutUnreachable"));
      setBusy(false);
    }
  }

  if (warning) {
    return (
      <div role="group" aria-labelledby="signout-warning" className="space-y-3 border-t border-border pt-3">
        <p id="signout-warning" ref={heading} tabIndex={-1} className="flex items-start gap-2 font-bold text-warning-text">
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
          {t("staff.signOutUnsent")}
        </p>
        <FormMessage message={error} />
        <div className="flex flex-col gap-2">
          <Button variant="danger" onClick={() => void go(true)} disabled={busy}>
            {t("staff.signOutAnyway")}
          </Button>
          <Button variant="ghost" onClick={() => setWarning(false)} disabled={busy}>
            {t("staff.signOutStay")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className={variant === "secondary" ? "border-t border-border pt-3" : "mt-3"}>
      <FormMessage message={error} />
      <Button variant={variant} className="w-full" onClick={() => void go(false)} disabled={busy}>
        {variant === "secondary" ? <LogOut aria-hidden="true" /> : null}
        {label}
      </Button>
    </div>
  );
}
