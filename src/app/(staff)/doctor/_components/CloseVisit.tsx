"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCheck } from "lucide-react";
import { FormMessage } from "@/components/FormMessage";
import { useAction } from "@/components/useAction";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { finishVisit } from "../actions";

/**
 * Close the visit: the patient leaves today's queue as done. Confirmed on the page, never with a
 * browser dialog. Notes can still be added afterwards as an addendum (D-037).
 */
export function CloseVisit({ visitId, patientId, hasDraft }: { visitId: string; patientId: string; hasDraft: boolean }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const { busy, message, run } = useAction();
  const heading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);

  useEffect(() => {
    if (confirming) heading.current?.focus();
    else if (wasConfirming.current) trigger.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);

  async function close() {
    const done = await run(() => finishVisit({ visitId, patientId }), () => t("doctor.close.done"));
    if (done) router.replace(`/doctor/patients/${patientId}?visit=closed`, { scroll: false });
  }

  if (!confirming) {
    return (
      <div className="space-y-3">
        <p className="text-muted">{t("doctor.close.hint")}</p>
        <Button ref={trigger} variant="secondary" onClick={() => setConfirming(true)}>
          <CheckCheck aria-hidden="true" />
          {t("doctor.close")}
        </Button>
      </div>
    );
  }

  return (
    <div role="group" aria-labelledby="close-visit-title" className="space-y-4 rounded-md border border-border-strong p-4">
      <h4 id="close-visit-title" ref={heading} tabIndex={-1} className="text-lg font-bold text-heading">
        {t("doctor.close.confirmTitle")}
      </h4>
      <p>{t("doctor.close.confirmBody")}</p>
      {hasDraft ? <p className="rounded-md bg-warning-bg px-3 py-2 text-warning-text">{t("doctor.close.draftWarning")}</p> : null}
      <FormMessage message={message?.tone === "error" ? message.text : null} />
      <div className="flex flex-wrap gap-3">
        <Button onClick={close} disabled={busy}>
          {t("doctor.close.confirm")}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>
          {t("doctor.close.cancel")}
        </Button>
      </div>
    </div>
  );
}
