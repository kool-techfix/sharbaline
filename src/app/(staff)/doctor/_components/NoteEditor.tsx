"use client";

import { useCallback, useEffect, useReducer, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Check, CloudOff, HardDrive, History, Save, Trash2 } from "lucide-react";
import { FormMessage } from "@/components/FormMessage";
import { useConnection } from "@/components/connection/ConnectionProvider";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { autosaveReducer, autosaveStatus, initialAutosave, needsLocalCopy, needsSave } from "@/lib/autosave";
import { isBlankNote, NOTE_FIELD_MAX, NOTE_FIELDS, overLongFields, toNoteFields, type NoteField, type NoteText } from "@/lib/domain/notes";
import { t } from "@/lib/i18n";
import { uuidv7 } from "@/lib/ids";
import { localDraftStore } from "@/lib/offline/draft-key";
import type { LocalDraftStore } from "@/lib/offline/draft-store";
import { decideRestore, isLocalNote, type LocalNote } from "@/lib/offline/note-restore";
import { formatHospitalTime } from "@/lib/time";
import { FieldError } from "../../_components/RadioCards";
import { autosaveNoteDraft, discardDraft, localDraftKey, saveNoteVersion } from "../actions";

/** Pause after typing before the draft is sent (D-011). */
const AUTOSAVE_MS = 2_000;
/** How soon a failed autosave is tried again. */
const RETRY_MS = 15_000;
/** Pause after typing before the encrypted copy on this computer is written (D-041). */
const LOCAL_MS = 500;

const ROWS: Record<NoteField, number> = { presentingComplaint: 2, history: 4, examination: 4, diagnosisText: 2, plan: 4 };

/**
 * The doctor's consultation note (scope §5 M3, D-037, D-040). Typing autosaves to the doctor's
 * own server draft; "Save note" turns it into a new, permanent version. A version always names
 * the one it started from, so if someone else saved meanwhile both are kept and shown for
 * comparison. The page re-keys this component when the newest version or the draft changes,
 * so it always starts from what the server has.
 *
 * Until the server has it, typing is also kept encrypted on this computer (D-013, D-041), so a
 * crash or an unreachable server loses nothing; the copy is offered back when the page reopens.
 */
export function NoteEditor({
  visitId,
  patientId,
  baseVersionId,
  initial,
  draftSavedAt,
  staleDraft,
  addendum,
  returnPath,
}: {
  visitId: string;
  patientId: string;
  /** The version this edit starts from (the draft's, else the newest); null before the first note. */
  baseVersionId: string | null;
  initial: NoteText;
  /** Set when a draft was restored. */
  draftSavedAt: Date | null;
  /** A newer version was saved after the restored draft was started. */
  staleDraft: boolean;
  /** The visit is closed: what's saved is an addendum. */
  addendum: boolean;
  /** Where to go after saving or discarding (this page). */
  returnPath: string;
}) {
  const router = useRouter();
  const { state: connection, reportUnreachable } = useConnection();
  const [text, setText] = useState<NoteText>(initial);
  const [autosave, dispatch] = useReducer(autosaveReducer, draftSavedAt, initialAutosave);
  const [versionId, setVersionId] = useState(() => uuidv7());
  const [errors, setErrors] = useState<Partial<Record<NoteField | "note", string>>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  /** A local copy that doesn't follow on from the server's draft: the doctor chooses. */
  const [offered, setOffered] = useState<LocalNote | null>(null);
  const [restored, setRestored] = useState(false);
  const fieldRefs = useRef<Partial<Record<NoteField, HTMLTextAreaElement | null>>>({});

  // Latest values for timers and unmount, which outlive the render that scheduled them.
  const textRef = useRef(text);
  const stateRef = useRef(autosave);
  const inFlight = useRef<Promise<void> | null>(null);
  const [hasServerDraft, setHasServerDraft] = useState(draftSavedAt !== null);
  const stopped = useRef(false);
  const local = useRef<LocalDraftStore | null>(null);
  useEffect(() => {
    textRef.current = text;
    stateRef.current = autosave;
  });

  /** Write what's typed now to the encrypted copy on this computer, if it isn't there yet. */
  const storeLocally = useCallback(
    async (force = false) => {
      const store = local.current;
      const state = stateRef.current;
      if (!store || stopped.current || (!force && !needsLocalCopy(state))) return;
      const revision = state.revision;
      const value: LocalNote = { text: textRef.current, baseVersionId, serverDraftAt: state.savedAt?.toISOString() ?? null };
      try {
        await store.save("note", visitId, value);
        dispatch({ type: "stored", revision });
      } catch {
        // Storage full or blocked: the server autosave still runs; nothing else to do here.
      }
    },
    [visitId, baseVersionId],
  );

  // Open the local store; offer back anything left from a crash or an outage.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const store = await localDraftStore(localDraftKey);
      if (cancelled || !store) return;
      local.current = store;
      const found = await store.load<unknown>("note", visitId).catch(() => null);
      if (cancelled || !found) return;
      if (!isLocalNote(found)) return void store.remove("note", visitId).catch(() => undefined);
      const decision = decideRestore(found, { baseVersionId, draftSavedAt, text: initial });
      if (decision === "discard") return void store.remove("note", visitId).catch(() => undefined);
      // Typing already started here: never overwrite it without asking.
      if (decision === "restore" && stateRef.current.revision === 0) {
        setText(found.text);
        textRef.current = found.text;
        dispatch({ type: "edit" });
        dispatch({ type: "stored", revision: stateRef.current.revision + 1 });
        setRestored(true);
      } else {
        setOffered(found);
      }
    })();
    return () => {
      cancelled = true;
    };
    // Once per mount: the page re-keys the editor when the server's state changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const flush = useCallback(async () => {
    if (stopped.current || !needsSave(stateRef.current)) return inFlight.current ?? undefined;
    const revision = stateRef.current.revision;
    dispatch({ type: "send" });
    stateRef.current = { ...stateRef.current, sending: revision };
    const send = (async () => {
      try {
        const result = await autosaveNoteDraft({
          visitId,
          patientId,
          baseVersionId,
          fields: toNoteFields(textRef.current),
        });
        if (result.ok) {
          const at = new Date(result.data.savedAt);
          setHasServerDraft(true);
          dispatch({ type: "saved", revision, at });
          stateRef.current = { ...stateRef.current, savedAt: at, savedRevision: Math.max(stateRef.current.savedRevision, revision) };
          // The server has it: the local copy goes. If more was typed meanwhile, re-record it
          // against the server draft as it is now, so a restore knows what it follows on from.
          if (stateRef.current.revision === revision) await local.current?.remove("note", visitId).catch(() => undefined);
          else await storeLocally(true);
        } else {
          dispatch({ type: "failed", error: "refused" });
          if (result.code === "session_invalid") router.refresh();
        }
      } catch {
        reportUnreachable();
        dispatch({ type: "failed", error: "unreachable" });
      }
    })();
    inFlight.current = send;
    await send;
    if (inFlight.current === send) inFlight.current = null;
  }, [visitId, patientId, baseVersionId, router, reportUnreachable, storeLocally]);

  // Autosave after a pause in typing; retry a failed save every so often.
  const status = autosaveStatus(autosave);
  useEffect(() => {
    if (!needsSave(autosave)) return;
    const timer = setTimeout(() => void flush(), autosave.error ? RETRY_MS : AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [autosave, flush]);

  // The encrypted local copy follows the typing more closely than the server autosave.
  useEffect(() => {
    if (!needsLocalCopy(autosave)) return;
    const timer = setTimeout(() => void storeLocally(), LOCAL_MS);
    return () => clearTimeout(timer);
  }, [autosave, storeLocally]);

  // The server is back: send what's waiting now rather than at the next retry.
  useEffect(() => {
    if (connection !== "server_unreachable" && stateRef.current.error === "unreachable") void flush();
  }, [connection, flush]);

  // Leaving the tab or the page: send what's typed now rather than waiting for the pause.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState !== "hidden") return;
      void storeLocally();
      void flush();
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      const now = autosaveStatus(stateRef.current);
      if (stopped.current || now === "saved" || now === "unchanged" || now === "local") return;
      void storeLocally();
      void flush();
      event.preventDefault();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("beforeunload", onBeforeUnload);
      void storeLocally();
      void flush();
    };
  }, [flush, storeLocally]);

  /** Take the text kept on this computer instead of what the server has. */
  function takeOffered() {
    if (!offered) return;
    setText(offered.text);
    textRef.current = offered.text;
    dispatch({ type: "edit" });
    setOffered(null);
    setRestored(true);
  }

  function keepServerVersion() {
    setOffered(null);
    void local.current?.remove("note", visitId).catch(() => undefined);
  }

  function edit(key: NoteField, value: string) {
    setText((current) => ({ ...current, [key]: value }));
    dispatch({ type: "edit" });
    if (errors[key] || errors.note) setErrors({});
  }

  /** Stop autosaving and let any save in flight land, so it can't recreate a draft afterwards. */
  async function settle() {
    stopped.current = true;
    await inFlight.current;
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const found: typeof errors = {};
    if (isBlankNote(text)) found.note = t("doctor.note.error.blank");
    for (const key of overLongFields(text)) found[key] = t("doctor.note.error.tooLong", { max: NOTE_FIELD_MAX.toLocaleString("en-GB") });
    setErrors(found);
    if (found.note) return fieldRefs.current.presentingComplaint?.focus();
    const firstLong = NOTE_FIELDS.find((key) => found[key]);
    if (firstLong) return fieldRefs.current[firstLong]?.focus();

    setBusy(true);
    setMessage(null);
    await settle();
    try {
      const result = await saveNoteVersion({
        id: versionId,
        visitId,
        patientId,
        parentVersionId: baseVersionId,
        fields: toNoteFields(text),
      });
      if (!result.ok) {
        stopped.current = false;
        setMessage(result.message);
        if (result.code === "session_invalid") router.refresh();
        return;
      }
      dispatch({ type: "reset" });
      await local.current?.remove("note", visitId).catch(() => undefined);
      setVersionId(uuidv7());
      router.replace(`${returnPath}?note=${result.data.isConflict ? "conflict" : "saved"}`, { scroll: false });
      router.refresh();
    } catch {
      // The version id stays the same, so trying again can't save it twice (rule 11).
      stopped.current = false;
      reportUnreachable();
      setMessage(t("doctor.note.error.unreachable"));
    } finally {
      setBusy(false);
    }
  }

  async function discard() {
    setBusy(true);
    setMessage(null);
    await settle();
    try {
      const result = await discardDraft({ visitId, patientId });
      if (!result.ok) {
        stopped.current = false;
        setMessage(result.message);
        return;
      }
      dispatch({ type: "reset" });
      await local.current?.remove("note", visitId).catch(() => undefined);
      router.replace(`${returnPath}?note=discarded`, { scroll: false });
      router.refresh();
    } catch {
      stopped.current = false;
      reportUnreachable();
      setMessage(t("doctor.note.error.unreachable"));
    } finally {
      setBusy(false);
      setConfirmDiscard(false);
    }
  }

  const canDiscard = hasServerDraft || autosave.revision > 0;
  const hintId = "note-hint";

  return (
    <form onSubmit={onSubmit} noValidate aria-labelledby="note-title" className="space-y-5">
      <div className="space-y-1">
        <h3 id="note-title" className="text-xl font-bold">
          {addendum ? t("doctor.note.addendumTitle") : t("doctor.note.title")}
        </h3>
        <p id={hintId} className="text-muted">
          {addendum ? t("doctor.note.addendumHint") : t("doctor.note.hint")}
        </p>
      </div>

      {offered ? (
        <div role="group" aria-labelledby="offered-title" className="space-y-3 rounded-md border-2 border-warning-text bg-warning-bg p-4">
          <p id="offered-title" className="flex items-start gap-2 font-bold text-warning-text">
            <History aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
            {t("doctor.note.local.offerTitle")}
          </p>
          <p className="text-warning-text">{t("doctor.note.local.offerBody")}</p>
          <div className="flex flex-wrap gap-3">
            <Button onClick={takeOffered}>{t("doctor.note.local.useLocal")}</Button>
            <Button variant="ghost" onClick={keepServerVersion}>
              {t("doctor.note.local.keepServer")}
            </Button>
          </div>
        </div>
      ) : null}

      {restored ? (
        <p role="status" className="flex items-start gap-2 rounded-md bg-info-bg px-3 py-2 text-info-text">
          <History aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
          {t("doctor.note.local.restored")}
        </p>
      ) : null}

      {staleDraft ? (
        <p className="flex items-start gap-2 rounded-md bg-warning-bg px-3 py-2 text-warning-text">
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
          {t("doctor.note.staleDraft")}
        </p>
      ) : null}

      {NOTE_FIELDS.map((key) => {
        const id = `note-${key}`;
        const error = key === "presentingComplaint" ? (errors.note ?? errors[key]) : errors[key];
        return (
          <div key={key} className="space-y-2">
            <Label htmlFor={id}>
              {t(`doctor.note.field.${key}`)} <span className="font-normal text-muted">{t("patients.optional")}</span>
            </Label>
            <Textarea
              id={id}
              ref={(element) => {
                fieldRefs.current[key] = element;
              }}
              rows={ROWS[key]}
              className="min-h-0"
              value={text[key]}
              onChange={(event) => edit(key, event.target.value)}
              onBlur={() => void flush()}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-error` : undefined}
            />
            <FieldError id={`${id}-error`} message={error} />
          </div>
        );
      })}

      <SaveIndicator status={status} savedAt={autosave.savedAt} error={autosave.error} />
      <FormMessage message={message} />

      {confirmDiscard ? (
        <div role="group" aria-labelledby="discard-title" className="space-y-3 rounded-md border border-border-strong p-4">
          <p id="discard-title" className="font-bold text-heading">
            {t("doctor.note.discardConfirm")}
          </p>
          <div className="flex flex-wrap gap-3">
            <Button variant="danger" onClick={discard} disabled={busy}>
              {t("doctor.note.discardYes")}
            </Button>
            <Button variant="ghost" onClick={() => setConfirmDiscard(false)} disabled={busy}>
              {t("doctor.note.discardNo")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-3">
          <Button type="submit" disabled={busy}>
            <Save aria-hidden="true" />
            {addendum ? t("doctor.note.saveAddendum") : t("doctor.note.save")}
          </Button>
          {canDiscard ? (
            <Button variant="ghost" onClick={() => setConfirmDiscard(true)} disabled={busy}>
              <Trash2 aria-hidden="true" />
              {t("doctor.note.discard")}
            </Button>
          ) : null}
        </div>
      )}
    </form>
  );
}

/**
 * The autosave state, as text and an icon (never colour alone). Only the outcomes are announced
 * to screen readers; "Saving…" would repeat after every pause in typing.
 */
function SaveIndicator({
  status,
  savedAt,
  error,
}: {
  status: ReturnType<typeof autosaveStatus>;
  savedAt: Date | null;
  error: "unreachable" | "refused" | null;
}) {
  const announced =
    status === "saved" && savedAt
      ? t("doctor.note.autosave.saved", { time: formatHospitalTime(savedAt) })
      : status === "local"
        ? t("doctor.note.autosave.local")
        : status === "failed"
          ? t(error === "unreachable" ? "doctor.note.autosave.unreachable" : "doctor.note.autosave.refused")
          : null;
  const quiet = status === "saving" ? t("doctor.note.autosave.saving") : status === "pending" ? t("doctor.note.autosave.pending") : null;
  return (
    <div className="flex min-h-6 items-center gap-2 text-muted">
      {status === "saved" ? <Check aria-hidden="true" className="size-5 shrink-0 text-success-text" /> : null}
      {status === "local" ? <HardDrive aria-hidden="true" className="size-5 shrink-0 text-warning-text" /> : null}
      {status === "failed" ? <CloudOff aria-hidden="true" className="size-5 shrink-0 text-danger-text" /> : null}
      <span
        role="status"
        className={status === "failed" ? "font-semibold text-danger-text" : status === "local" ? "font-semibold text-warning-text" : undefined}
      >
        {announced}
      </span>
      {quiet ? <span aria-hidden="true">{quiet}</span> : null}
    </div>
  );
}
