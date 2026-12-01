"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Stethoscope } from "lucide-react";
import { FormMessage } from "@/components/FormMessage";
import { useAction } from "@/components/useAction";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { uuidv7 } from "@/lib/ids";
import { RadioCards } from "../../_components/RadioCards";
import { seePatient } from "../actions";

type VisitType = "outpatient" | "follow_up" | "emergency";
const TYPES: VisitType[] = ["outpatient", "follow_up", "emergency"];

/**
 * Start seeing a patient: joins the visit the nurse opened, or opens one, and makes this doctor
 * the attending doctor (D-037, D-040). From the queue it goes straight to the patient's page.
 */
export function SeePatient({
  patientId,
  name,
  chooseType,
  label = "see",
}: {
  patientId: string;
  /** For the button's accessible name in a queue row. */
  name?: string;
  /** No visit is open yet: let the doctor choose the visit type first. */
  chooseType?: boolean;
  /** "see" in the queue; "take" on a visit someone else opened; "start" when none is open. */
  label?: "see" | "take" | "start";
}) {
  const router = useRouter();
  const [id] = useState(() => uuidv7());
  const [visitType, setVisitType] = useState<VisitType>("outpatient");
  const { busy, message, run } = useAction();

  async function start() {
    const result = await run(
      () => seePatient({ id, patientId, visitType }),
      (data) => (data.joined ? t("doctor.visit.joined") : t("doctor.visit.started")),
    );
    if (result) router.push(`/doctor/patients/${patientId}`);
  }

  return (
    <div className="space-y-3">
      {chooseType ? (
        <RadioCards
          name="visit-type"
          legend={t("nurse.visit.type")}
          value={visitType}
          options={TYPES.map((value) => ({ value, label: t(`clinical.visitType.${value}`) }))}
          onChange={(value) => setVisitType(value as VisitType)}
        />
      ) : null}
      <Button onClick={start} disabled={busy} aria-label={name ? t("doctor.see.for", { name }) : undefined}>
        <Stethoscope aria-hidden="true" />
        {label === "take" ? t("doctor.see.take") : label === "start" ? t("nurse.visit.start") : t("doctor.see")}
      </Button>
      <FormMessage message={message?.tone === "error" ? message.text : null} />
    </div>
  );
}
