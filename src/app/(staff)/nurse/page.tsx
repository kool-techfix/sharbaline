import Link from "next/link";
import { t, tPlural } from "@/lib/i18n";
import { requestContext } from "@/server/http/context";
import { actorOf, requireRole } from "@/server/http/guard";
import { listQueue } from "@/server/services/queue/queue";
import { calendarDate } from "../_components/patients/format";
import { QueueTable, queueLinkClass } from "../_components/QueueTable";
import { StartVisit } from "./_components/StartVisit";

export const dynamic = "force-dynamic";

/**
 * Nurse home: today's queue (M3, D-037). A waiting patient is started from here, which opens a
 * visit and moves them to "With nurse". The read is audited by the service.
 */
export default async function NurseHomePage() {
  const session = await requireRole("nurse");
  const outcome = await listQueue(await requestContext(actorOf(session)), {});
  const entries = outcome.ok ? outcome.value.entries : [];
  const waiting = entries.filter((entry) => entry.status === "waiting").length;

  return (
    <section aria-labelledby="welcome" className="space-y-6">
      <div>
        <h1 id="welcome" className="text-3xl font-bold">
          {t("staff.placeholderTitle", { name: session.user.displayName })}
        </h1>
        <p className="mt-2 text-muted">{t("nurse.home.intro")}</p>
      </div>

      <section aria-labelledby="queue-title" className="space-y-4">
        <div>
          <h2 id="queue-title" className="text-2xl font-bold">
            {t("queue.title")}
          </h2>
          <p className="mt-1 text-muted">
            {outcome.ok ? calendarDate(outcome.value.date) : null}
            {entries.length > 0 ? ` · ${tPlural("queue.summary", entries.length, { waiting })}` : null}
          </p>
        </div>

        {!outcome.ok ? <p>{t("errors.unexpected")}</p> : null}
        {outcome.ok && entries.length === 0 ? (
          <p>
            {t("nurse.queue.empty")}{" "}
            <Link href="/nurse/patients" className="font-semibold text-primary underline">
              {t("nurse.queue.emptyLink")}
            </Link>
          </p>
        ) : null}

        {entries.length > 0 ? (
          <QueueTable
            entries={entries}
            recordPath="/nurse/patients"
            action={(entry, name, href) =>
              entry.status === "waiting" ? (
                <StartVisit patientId={entry.patient.id} name={name} />
              ) : entry.status === "with_nurse" ? (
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
