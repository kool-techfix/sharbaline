import type { ReactNode } from "react";
import Link from "next/link";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from "@/components/ui/table";
import { t } from "@/lib/i18n";
import { formatHospitalTime } from "@/lib/time";
import type { QueueItem } from "@/server/services/queue/queue";
import { ageLabel, displayName, sexLabel } from "./patients/format";
import { QueueStatusChip } from "./QueueStatusChip";

/**
 * Today's queue for the clinical workspaces: position, patient, status, and the workspace's own
 * action for each row. Each name links to the patient's page in that workspace.
 */
export function QueueTable({
  entries,
  recordPath,
  action,
}: {
  entries: QueueItem[];
  /** Where a name links to: `${recordPath}/${patientId}`. */
  recordPath: string;
  action: (entry: QueueItem, name: string, href: string) => ReactNode;
}) {
  return (
    <Table>
      <TableCaption>{t("queue.title")}</TableCaption>
      <TableHead>
        <TableRow>
          <TableHeaderCell>{t("queue.col.position")}</TableHeaderCell>
          <TableHeaderCell>{t("patients.col.name")}</TableHeaderCell>
          <TableHeaderCell>{t("patients.col.number")}</TableHeaderCell>
          <TableHeaderCell>{t("queue.col.patient")}</TableHeaderCell>
          <TableHeaderCell>{t("queue.col.added")}</TableHeaderCell>
          <TableHeaderCell>{t("queue.col.status")}</TableHeaderCell>
          <TableHeaderCell>
            <span className="sr-only">{t("queue.col.actions")}</span>
          </TableHeaderCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {entries.map((entry) => {
          const name = displayName(entry.patient);
          const href = `${recordPath}/${entry.patient.id}`;
          return (
            <TableRow key={entry.id}>
              <TableCell className="text-lg font-bold">{entry.position}</TableCell>
              <TableCell>
                <Link href={href} className="inline-flex min-h-11 items-center font-semibold text-primary underline underline-offset-4">
                  {name}
                </Link>
              </TableCell>
              <TableCell className="font-mono">{entry.patient.patientNumber}</TableCell>
              <TableCell>
                {sexLabel(entry.patient.sex)} · {ageLabel(entry.patient)}
              </TableCell>
              <TableCell>{formatHospitalTime(entry.addedAt)}</TableCell>
              <TableCell>
                <QueueStatusChip status={entry.status} />
              </TableCell>
              <TableCell>{action(entry, name, href)}</TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

/** A "Continue"-style link that looks like a secondary button. */
export const queueLinkClass =
  "inline-flex min-h-11 items-center rounded-md border border-primary bg-surface px-4 font-semibold text-primary hover:bg-primary-soft";
