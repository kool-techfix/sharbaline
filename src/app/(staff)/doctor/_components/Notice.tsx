import { CheckCircle2, GitCompare } from "lucide-react";
import { t } from "@/lib/i18n";

/** What happened, after a save that reloaded the page. Only fixed words come from the URL. */
export type NoticeKey = "saved" | "conflict" | "discarded" | "closed";

export function noticeFrom(params: { note?: string; visit?: string }): NoticeKey | null {
  if (params.note === "saved" || params.note === "conflict" || params.note === "discarded") return params.note;
  if (params.visit === "closed") return "closed";
  return null;
}

export function Notice({ notice }: { notice: NoticeKey | null }) {
  return (
    <div role="status">
      {notice ? (
        <p
          className={
            notice === "conflict"
              ? "flex items-center gap-2 rounded-md bg-warning-bg px-3 py-2 text-warning-text"
              : "flex items-center gap-2 rounded-md bg-info-bg px-3 py-2 text-info-text"
          }
        >
          {notice === "conflict" ? (
            <GitCompare aria-hidden="true" className="size-5 shrink-0" />
          ) : (
            <CheckCircle2 aria-hidden="true" className="size-5 shrink-0" />
          )}
          {t(`doctor.notice.${notice}`)}
        </p>
      ) : null}
    </div>
  );
}
