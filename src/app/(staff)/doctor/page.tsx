import Link from "next/link";
import { t, tPlural } from "@/lib/i18n";
import { requestContext } from "@/server/http/context";
import { actorOf, requireRole } from "@/server/http/guard";
import { listQueue } from "@/server/services/queue/queue";
import { calendarDate } from "../_components/patients/format";
import { QueueTable, queueLinkClass } from "../_components/QueueTable";
import { SeePatient } from "./_components/SeePatient";

export const dynamic = "force-dynamic";

/**
 * Doctor home: today's queue (M3, D-040). "See patient" joins the visit the nurse opened, or
 * opens one, and moves the patient to "With doctor". The read is audited by the service.
 */
export default async function DoctorHomePage() {
  const session = await requireRole("doctor");
  const outcome = await listQueue(await requestContext(actorOf(session)), {});
  const entries = outcome.ok ? outcome.value.entries : [];
  const ready = entries.filter((entry) => entry.status === "waiting_doctor").length;

  return (
    <section aria-labelledby="welcome" className="space-y-6">
      <div>
        <h1 id="welcome" className="text-3xl font-bold">
          {t("staff.placeholderTitle", { name: session.user.displayName })}
        </h1>
        <p className="mt-2 text-muted">{t("doctor.home.intro")}</p>
      </div>

      <section aria-labelledby="queue-title" className="space-y-4">
        <div>
          <h2 id="queue-title" className="text-2xl font-bold">
            {t("queue.title")}
          </h2>
          <p className="mt-1 text-muted">
            {outcome.ok ? calendarDate(outcome.value.date) : null}
            {entries.length > 0 ? ` · ${tPlural("doctor.queue.summary", entries.length, { ready })}` : null}
          </p>
        </div>

        {!outcome.ok ? <p>{t("errors.unexpected")}</p> : null}
        {outcome.ok && entries.length === 0 ? (
          <p>
            {t("nurse.queue.empty")}{" "}
            <Link href="/doctor/patients" className="font-semibold text-primary underline">
              {t("nurse.queue.emptyLink")}
            </Link>
          </p>
        ) : null}

        {entries.length > 0 ? (
          <QueueTable
            entries={entries}
            recordPath="/doctor/patients"
            action={(entry, name, href) =>
              entry.status === "waiting" || entry.status === "waiting_doctor" ? (
                <SeePatient patientId={entry.patient.id} name={name} />
              ) : entry.status === "with_doctor" ? (
                <Link href={href} className={queueLinkClass} aria-label={t("nurse.queue.continueFor", { name })}>
                  {t("nurse.queue.continue")}
                </Link>
              ) : null
            }
          />
        ) : null}
      </section>
    </section>
  );
}
