import { ChevronRight, GitCompare } from "lucide-react";
import { StatusChip } from "@/components/StatusChip";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from "@/components/ui/table";
import { NOTE_FIELDS, toNoteText } from "@/lib/domain/notes";
import { t } from "@/lib/i18n";
import { formatHospitalDate, formatHospitalTime } from "@/lib/time";
import type { NoteVersionView, VisitDetail } from "@/server/services/clinical/record";
import { NoteEditor } from "./NoteEditor";

const stamp = (version: NoteVersionView) =>
  t("doctor.versions.stamp", {
    version: version.versionNo,
    author: version.author ?? t("patients.none"),
    date: formatHospitalDate(version.createdAt),
    time: formatHospitalTime(version.createdAt),
  });

/**
 * A visit's consultation note: a comparison when two versions were saved at once, the editor
 * (starting from the doctor's own draft, else the newest version), and every earlier version
 * (scope §5 M3: prior versions stay viewable).
 */
export function VisitNotes({ visit, patientId, returnPath }: { visit: VisitDetail; patientId: string; returnPath: string }) {
  const [head, ...older] = visit.noteVersions;
  const draft = visit.myDraft;
  const baseVersionId = draft ? draft.baseVersionId : (head?.id ?? null);
  // Someone saved a version after this doctor's draft was started.
  const staleDraft = draft !== null && (draft.baseVersionId ?? null) !== (head?.id ?? null);
  // The newest version was saved from an older one: show it beside the version it raced with.
  const rival = head?.isConflict ? older.find((v) => v.versionNo === head.versionNo - 1) : undefined;

  return (
    <div className="space-y-6">
      {head && rival ? <ConflictCompare newer={head} other={rival} /> : null}

      <NoteEditor
        key={`${head?.id ?? "none"}:${draft ? "draft" : "clean"}`}
        visitId={visit.id}
        patientId={patientId}
        baseVersionId={baseVersionId}
        initial={toNoteText(draft ? draft.fields : head)}
        draftSavedAt={draft?.updatedAt ?? null}
        staleDraft={staleDraft}
        addendum={visit.status === "closed"}
        returnPath={returnPath}
      />

      {visit.noteVersions.length > 0 ? (
        <section aria-labelledby="versions-title" className="space-y-3 border-t border-border pt-5">
          <h3 id="versions-title" className="text-xl font-bold">
            {t("doctor.versions.title")}
          </h3>
          <p className="text-muted">{t("doctor.versions.hint")}</p>
          <ul className="space-y-2">
            {visit.noteVersions.map((version) => (
              <li key={version.id}>
                <details className="group rounded-md border border-border">
                  <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-3 px-4 py-2 font-semibold">
                    <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-primary transition-transform group-open:rotate-90" />
                    {stamp(version)}
                    {version.id === head?.id ? <StatusChip tone="info">{t("doctor.versions.newest")}</StatusChip> : null}
                    {version.isConflict ? (
                      <StatusChip tone="warning" icon={GitCompare}>
                        {t("doctor.versions.conflict")}
                      </StatusChip>
                    ) : null}
                  </summary>
                  <NoteFieldsList version={version} />
                </details>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function NoteFieldsList({ version }: { version: NoteVersionView }) {
  return (
    <dl className="space-y-3 border-t border-border px-4 py-3">
      {NOTE_FIELDS.map((key) => (
        <div key={key}>
          <dt className="text-sm font-semibold text-muted">{t(`doctor.note.field.${key}`)}</dt>
          <dd className="whitespace-pre-wrap">{version[key] ?? t("patients.none")}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Two versions saved at the same time (D-037): both are kept. Shown field by field so the doctor
 * can combine them in the editor below; saving from the newest version resolves it.
 */
function ConflictCompare({ newer, other }: { newer: NoteVersionView; other: NoteVersionView }) {
  return (
    <section aria-labelledby="conflict-title" className="space-y-3 rounded-md border-2 border-warning-text bg-warning-bg p-4">
      <h3 id="conflict-title" className="flex items-center gap-2 text-xl font-bold text-warning-text">
        <GitCompare aria-hidden="true" className="size-6 shrink-0" />
        {t("doctor.conflict.title")}
      </h3>
      <p className="text-warning-text">{t("doctor.conflict.body", { newer: newer.versionNo, other: other.versionNo })}</p>
      <div className="bg-surface">
        <Table>
          <TableCaption>{t("doctor.conflict.caption", { newer: newer.versionNo, other: other.versionNo })}</TableCaption>
          <TableHead>
            <TableRow>
              <TableHeaderCell>{t("doctor.conflict.col.field")}</TableHeaderCell>
              <TableHeaderCell>{stamp(other)}</TableHeaderCell>
              <TableHeaderCell>{stamp(newer)}</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {NOTE_FIELDS.map((key) => (
              <TableRow key={key}>
                <TableCell className="font-semibold">
                  {t(`doctor.note.field.${key}`)}
                  {(other[key] ?? "") !== (newer[key] ?? "") ? (
                    <span className="block text-sm font-normal text-warning-text">{t("doctor.conflict.differs")}</span>
                  ) : null}
                </TableCell>
                <TableCell className="whitespace-pre-wrap align-top">{other[key] ?? t("patients.none")}</TableCell>
                <TableCell className="whitespace-pre-wrap align-top">{newer[key] ?? t("patients.none")}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}
