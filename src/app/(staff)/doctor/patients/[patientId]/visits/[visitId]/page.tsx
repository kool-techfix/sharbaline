import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { t } from "@/lib/i18n";
import { UUID_PATTERN } from "@/lib/ids";
import { formatHospitalDate, formatHospitalTime } from "@/lib/time";
import { requestContext } from "@/server/http/context";
import { actorOf, requireRole } from "@/server/http/guard";
import { getClinicalSummary, getVisit } from "@/server/services/clinical/record";
import { PatientHeader } from "../../../../../_components/clinical/PatientHeader";
import { VitalsTable } from "../../../../../_components/clinical/VitalsTable";
import { Notice, noticeFrom } from "../../../../_components/Notice";
import { VisitNotes } from "../../../../_components/VisitNotes";

export const dynamic = "force-dynamic";

/**
 * One earlier visit in full: its vitals and every note version, with an addendum editor
 * (D-037: notes can be added to a closed visit). The open visit lives on the patient page.
 */
export default async function DoctorVisitPage({
  params,
  searchParams,
}: {
  params: Promise<{ patientId: string; visitId: string }>;
  searchParams: Promise<{ note?: string }>;
}) {
  const session = await requireRole("doctor");
  const { patientId, visitId } = await params;
  if (!UUID_PATTERN.test(patientId) || !UUID_PATTERN.test(visitId)) notFound();
  const notice = noticeFrom(await searchParams);

  const ctx = await requestContext(actorOf(session));
  const detail = await getVisit(ctx, { patientId, visitId });
  if (!detail.ok) notFound();
  const visit = detail.value;
  if (visit.status === "open") redirect(`/doctor/patients/${patientId}`);
  const summary = await getClinicalSummary(ctx, { patientId });
  if (!summary.ok) notFound();
  const patientHref = `/doctor/patients/${patientId}`;

  return (
    <section aria-labelledby="patient-title" className="space-y-6">
      <Link href={patientHref} className="inline-flex min-h-11 items-center font-semibold text-primary underline">
        {t("doctor.visitPage.back")}
      </Link>
      <Notice notice={notice} />

      <PatientHeader patient={summary.value.patient} allergies={summary.value.allergies} />

      <section aria-labelledby="visit-title" className="space-y-5 rounded-md border border-border bg-surface p-5">
        <h2 id="visit-title" className="text-2xl font-bold">
          {t("doctor.visitPage.title", { date: formatHospitalDate(visit.openedAt) })}
        </h2>
        <p className="flex flex-wrap items-center gap-3">
          <span className="font-semibold">{t(`clinical.visitType.${visit.visitType}`)}</span>
          {visit.attendingDoctor ? <span>{t("nurse.visit.doctor", { name: visit.attendingDoctor })}</span> : null}
          {visit.closedAt ? (
            <span>
              {t("doctor.visitPage.closedAt", {
                date: formatHospitalDate(visit.closedAt),
                time: formatHospitalTime(visit.closedAt),
              })}
            </span>
          ) : null}
        </p>

        <section aria-labelledby="vitals-title" className="space-y-3">
          <h3 id="vitals-title" className="text-xl font-bold">
            {t("clinical.vitals.title")}
          </h3>
          <VitalsTable rows={visit.vitals} caption={t("clinical.vitals.caption")} />
        </section>

        <section aria-label={t("doctor.note.title")} className="border-t border-border pt-5">
          <VisitNotes visit={visit} patientId={patientId} returnPath={`${patientHref}/visits/${visitId}`} />
        </section>
      </section>
    </section>
  );
}
