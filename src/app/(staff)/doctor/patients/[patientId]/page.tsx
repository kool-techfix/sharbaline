import Link from "next/link";
import { notFound } from "next/navigation";
import { t } from "@/lib/i18n";
import { UUID_PATTERN } from "@/lib/ids";
import { formatHospitalTime } from "@/lib/time";
import { requestContext } from "@/server/http/context";
import { actorOf, requireRole } from "@/server/http/guard";
import { getClinicalSummary, getVisit } from "@/server/services/clinical/record";
import { AllergiesSection } from "../../../_components/clinical/AllergiesSection";
import { PatientHeader } from "../../../_components/clinical/PatientHeader";
import { VitalsTable } from "../../../_components/clinical/VitalsTable";
import { QueueStatusChip } from "../../../_components/QueueStatusChip";
import { CloseVisit } from "../../_components/CloseVisit";
import { Notice, noticeFrom } from "../../_components/Notice";
import { SeePatient } from "../../_components/SeePatient";
import { VisitNotes } from "../../_components/VisitNotes";
import { VisitTimeline } from "../../_components/VisitTimeline";

export const dynamic = "force-dynamic";

/**
 * The doctor's consultation page (M3, D-037, D-040): today's visit with the nurse's vitals and
 * the consultation note, allergies, and the visit history. Both reads are audited by their
 * services (rule 7). Nothing but opaque ids and fixed words go in the URL (rule 2).
 */
export default async function DoctorPatientPage({
  params,
  searchParams,
}: {
  params: Promise<{ patientId: string }>;
  searchParams: Promise<{ note?: string; visit?: string }>;
}) {
  const session = await requireRole("doctor");
  const { patientId } = await params;
  if (!UUID_PATTERN.test(patientId)) notFound();
  const notice = noticeFrom(await searchParams);

  const ctx = await requestContext(actorOf(session));
  const summary = await getClinicalSummary(ctx, { patientId });
  if (!summary.ok) notFound();
  const { patient, allergies, visits } = summary.value;

  const open = visits.find((visit) => visit.status === "open") ?? null;
  const detail = open ? await getVisit(ctx, { patientId, visitId: open.id }) : null;
  const visit = detail?.ok ? detail.value : null;
  const earlier = visits.filter((v) => v.status === "closed");
  // Not yet with a doctor: offer to take it, which makes this doctor the attending doctor and,
  // for a queued patient, moves them to "With doctor".
  const canTake =
    visit !== null &&
    (visit.queueStatus === "waiting" ||
      visit.queueStatus === "with_nurse" ||
      visit.queueStatus === "waiting_doctor" ||
      (visit.queueStatus === null && visit.attendingDoctor === null));

  return (
    <section aria-labelledby="patient-title" className="space-y-6">
      <Link href="/doctor" className="inline-flex min-h-11 items-center font-semibold text-primary underline">
        {t("nurse.back")}
      </Link>
      <Notice notice={notice} />

      <PatientHeader patient={patient} allergies={allergies} />

      <section aria-labelledby="visit-title" className="space-y-5 rounded-md border border-border bg-surface p-5">
        <h2 id="visit-title" className="text-2xl font-bold">
          {t("nurse.visit.title")}
        </h2>
        {!open ? (
          <>
            <p className="text-muted">{t("doctor.visit.none")}</p>
            <SeePatient patientId={patientId} chooseType label="start" />
          </>
        ) : !visit ? (
          <p>{t("errors.unexpected")}</p>
        ) : (
          <>
            <p className="flex flex-wrap items-center gap-3">
              <span className="font-semibold">{t(`clinical.visitType.${visit.visitType}`)}</span>
              <span>{t("nurse.visit.openedAt", { time: formatHospitalTime(visit.openedAt) })}</span>
              {visit.attendingDoctor ? <span>{t("nurse.visit.doctor", { name: visit.attendingDoctor })}</span> : null}
              {visit.queueStatus ? <QueueStatusChip status={visit.queueStatus} /> : null}
            </p>
            {canTake ? (
              <div className="space-y-2 rounded-md bg-primary-soft p-4">
                <p>{t("doctor.visit.takeHint")}</p>
                <SeePatient patientId={patientId} label="take" />
              </div>
            ) : null}

            <section aria-labelledby="vitals-title" className="space-y-3">
              <h3 id="vitals-title" className="text-xl font-bold">
                {t("clinical.vitals.title")}
              </h3>
              <VitalsTable rows={visit.vitals} caption={t("clinical.vitals.caption")} />
            </section>

            <section aria-label={t("doctor.note.title")} className="border-t border-border pt-5">
              <VisitNotes visit={visit} patientId={patientId} returnPath={`/doctor/patients/${patientId}`} />
            </section>

            <section aria-labelledby="close-title" className="space-y-3 border-t border-border pt-5">
              <h3 id="close-title" className="text-xl font-bold">
                {t("doctor.close.title")}
              </h3>
              <CloseVisit visitId={visit.id} patientId={patientId} hasDraft={visit.myDraft !== null} />
            </section>
          </>
        )}
      </section>

      <AllergiesSection patientId={patientId} allergies={allergies} />

      <VisitTimeline visits={earlier} patientId={patientId} truncated={summary.value.truncated} />
    </section>
  );
}
