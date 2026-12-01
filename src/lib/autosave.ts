/*
 * Autosave bookkeeping for drafts (D-011, D-041). Every edit bumps a revision; a save remembers
 * the revision it sent, so an edit made while a save is in flight is never marked as saved.
 * Separately, the encrypted copy on this computer records the newest revision it holds.
 */

export interface AutosaveState {
  /** Bumped on every edit. */
  revision: number;
  /** The newest revision the server has confirmed. */
  savedRevision: number;
  /** The newest revision held in the encrypted copy on this computer (D-041). */
  storedRevision: number;
  /** The revision currently being sent, if any. */
  sending: number | null;
  savedAt: Date | null;
  /** Why the last save failed, until the next one succeeds. */
  error: "unreachable" | "refused" | null;
}

export type AutosaveEvent =
  | { type: "edit" }
  | { type: "send" }
  | { type: "saved"; revision: number; at: Date }
  | { type: "failed"; error: "unreachable" | "refused" }
  /** The encrypted local copy now holds this revision. */
  | { type: "stored"; revision: number }
  /** The draft was turned into a version or thrown away: nothing is pending. */
  | { type: "reset" };

export const initialAutosave = (savedAt: Date | null = null): AutosaveState => ({
  revision: 0,
  savedRevision: 0,
  storedRevision: 0,
  sending: null,
  savedAt,
  error: null,
});

export function autosaveReducer(state: AutosaveState, event: AutosaveEvent): AutosaveState {
  switch (event.type) {
    case "edit":
      return { ...state, revision: state.revision + 1 };
    case "send":
      return { ...state, sending: state.revision };
    case "saved":
      return {
        ...state,
        sending: null,
        savedRevision: Math.max(state.savedRevision, event.revision),
        savedAt: event.at,
        error: null,
      };
    case "failed":
      return { ...state, sending: null, error: event.error };
    case "stored":
      return { ...state, storedRevision: Math.max(state.storedRevision, event.revision) };
    case "reset":
      return { ...initialAutosave(), revision: state.revision, savedRevision: state.revision, storedRevision: state.revision };
  }
}

/** Something typed hasn't reached the server yet, and nothing is on its way. */
export const needsSave = (state: AutosaveState) => state.sending === null && state.revision > state.savedRevision;

/** Typing that hasn't reached the server is also not safe on this computer. */
export const needsLocalCopy = (state: AutosaveState) => state.revision > Math.max(state.savedRevision, state.storedRevision);

export type AutosaveStatus = "unchanged" | "pending" | "saving" | "saved" | "local" | "failed";

/**
 * What the "Saved" indicator shows. "local": the server can't be reached, but everything typed
 * is in the encrypted copy on this computer and will be sent when it's back.
 */
export function autosaveStatus(state: AutosaveState): AutosaveStatus {
  if (state.sending !== null) return "saving";
  if (state.revision > state.savedRevision) {
    if (!state.error) return "pending";
    return state.error === "unreachable" && state.storedRevision >= state.revision ? "local" : "failed";
  }
  return state.savedAt ? "saved" : "unchanged";
}
