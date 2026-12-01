import Link from "next/link";
import { ChevronRight, GitCompare } from "lucide-react";
import { StatusChip } from "@/components/StatusChip";
import { t } from "@/lib/i18n";
import { formatHospitalDate } from "@/lib/time";
import type { VisitSummary } from "@/server/services/clinical/record";
import { vitalsLine } from "../../_components/clinical/format";

/** Earlier visits, newest first, each expandable (scope §5 M3), with a link to its full notes. */
export function VisitTimeline({ visits, patientId, truncated }: { visits: VisitSummary[]; patientId: string; truncated: boolean }) {
  return (
    <section aria-labelledby="history-title" className="space-y-4 rounded-md border border-border bg-surface p-5">
      <h2 id="history-title" className="text-2xl font-bold">
        {t("clinical.history.title")}
      </h2>
      {visits.length === 0 ? (
        <p className="text-muted">{t("clinical.history.none")}</p>
      ) : (
        <ol className="space-y-2">
          {visits.map((visit) => (
            <li key={visit.id}>
              <details className="group rounded-md border border-border">
                <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
                  <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-primary transition-transform group-open:rotate-90" />
                  <span className="font-semibold">{formatHospitalDate(visit.openedAt)}</span>
                  <span>{t(`clinical.visitType.${visit.visitType}`)}</span>
                  <span className="text-muted">{visit.attendingDoctor ?? t("patients.none")}</span>
                  <span>
                    <span className="text-muted">{t("clinical.history.col.diagnosis")}: </span>
                    {visit.latestNote?.diagnosisText ?? t("patients.none")}
                  </span>
                </summary>
                <dl className="space-y-3 border-t border-border px-4 py-3">
                  <div>
                    <dt className="text-sm font-semibold text-muted">{t("doctor.note.field.presentingComplaint")}</dt>
                    <dd className="whitespace-pre-wrap">{visit.latestNote?.presentingComplaint ?? t("patients.none")}</dd>
                  </div>
                  <div>
                    <dt className="text-sm font-semibold text-muted">{t("clinical.history.col.vitals")}</dt>
                    <dd>{visit.vitals[0] ? vitalsLine(visit.vitals[0]) : t("patients.none")}</dd>
                  </div>
                  {visit.latestNote?.isConflict ? (
                    <StatusChip tone="warning" icon={GitCompare}>
                      {t("doctor.versions.conflict")}
                    </StatusChip>
                  ) : null}
                </dl>
                <div className="px-4 pb-3">
                  <Link
                    href={`/doctor/patients/${patientId}/visits/${visit.id}`}
                    className="inline-flex min-h-11 items-center font-semibold text-primary underline underline-offset-4"
                  >
                    {t("doctor.history.open", { date: formatHospitalDate(visit.openedAt) })}
                  </Link>
                </div>
              </details>
            </li>
          ))}
        </ol>
      )}
      {truncated ? <p className="text-muted">{t("clinical.history.truncated")}</p> : null}
    </section>
  );
}
