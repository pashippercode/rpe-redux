/**
 * Tracks browser clipboard-read permission and exposes the user-gesture request
 * used by the web-only title-bar prompt.
 *
 * The editor may keep its in-session clipboard fully usable without this state;
 * this module only governs optional system clipboard synchronization.
 */
import { createValue } from "../../core/state/values.ts";
import { isWebHost } from "../../core/platform/environment.ts";

/** Browser clipboard permission states relevant to the prompt. */
export type ClipboardPermissionStatus = "unknown" | "granted" | "prompt" | "denied" | "unsupported";

/** Clipboard actions that may make cross-chart synchronization useful. */
export type ClipboardAction = "copy" | "cut" | "paste";

/** Observable state consumed by the title-bar prompt and editor runtime. */
export interface ClipboardPermissionSnapshot {
  readonly status: ClipboardPermissionStatus;
  /** True only after the user attempted a copy, cut, or paste since dismissal. */
  readonly eligible: boolean;
  /** True while the prompt's user-gesture read is awaiting the browser decision. */
  readonly requesting: boolean;
}

const snapshot = createValue<ClipboardPermissionSnapshot>({
  initial: {
    status: "unknown",
    eligible: false,
    requesting: false,
  },
});

let watchedStatus: PermissionStatus | null = null;
let stopWatchingStatus: (() => void) | null = null;

/** True when the host exposes the async system clipboard API. */
function hasClipboardApi(): boolean {
  return typeof navigator !== "undefined" && Boolean(navigator.clipboard);
}

/** True when a read failed because the host refused clipboard permission. */
function isPermissionDeniedError(error: unknown): boolean {
  const name =
    typeof error === "object" && error !== null && "name" in error ? String(error.name) : "";
  return name === "NotAllowedError" || name === "SecurityError";
}

/** Map the browser permission state into the closed state set used by the UI. */
function normalizePermissionState(state: PermissionState): ClipboardPermissionStatus {
  if (state === "granted" || state === "denied" || state === "prompt") {
    return state;
  }
  return "unknown";
}

/** Update the observable state only when one of its fields actually changed. */
function updateSnapshot(patch: Partial<ClipboardPermissionSnapshot>): void {
  const current = snapshot.get();
  const next: ClipboardPermissionSnapshot = { ...current, ...patch };
  if (
    current.status === next.status &&
    current.eligible === next.eligible &&
    current.requesting === next.requesting
  ) {
    return;
  }
  snapshot.set(next);
}

/** Watch a permission object so address-bar changes hide the prompt immediately. */
function watchPermissionStatus(status: PermissionStatus): void {
  if (watchedStatus === status) {
    return;
  }
  stopWatchingStatus?.();
  watchedStatus = status;
  const onChange = () => {
    const next = normalizePermissionState(status.state);
    updateSnapshot({
      status: next,
      eligible: next === "granted" || next === "denied" ? false : snapshot.get().eligible,
      requesting: next === "granted" || next === "denied" ? false : snapshot.get().requesting,
    });
  };
  status.addEventListener("change", onChange);
  stopWatchingStatus = () => {
    status.removeEventListener("change", onChange);
    if (watchedStatus === status) {
      watchedStatus = null;
      stopWatchingStatus = null;
    }
  };
}

/** Query the browser without attempting a clipboard read or triggering a prompt. */
async function queryPermissionStatus(): Promise<ClipboardPermissionStatus> {
  if (!hasClipboardApi()) {
    return "unsupported";
  }
  if (typeof navigator.permissions?.query !== "function") {
    // The Permissions API is optional, but a direct read can still be a valid
    // user-gesture request in browsers that do not implement this query.
    return "prompt";
  }
  try {
    const status = await navigator.permissions.query({ name: "clipboard-read" as PermissionName });
    watchPermissionStatus(status);
    return normalizePermissionState(status.state);
  } catch {
    // Treat an unsupported permission descriptor as requestable; the click path
    // below is still the authoritative test and will hide itself on failure.
    return "prompt";
  }
}

/** Refresh the silent permission state after a user copy, cut, or paste action. */
async function refreshPermissionStatus(): Promise<ClipboardPermissionStatus> {
  const next = await queryPermissionStatus();
  updateSnapshot({
    status: next,
    eligible: next === "prompt" ? snapshot.get().eligible : false,
  });
  return next;
}

/** Read the current prompt state for React's external-store contract. */
export function getClipboardPermissionSnapshot(): ClipboardPermissionSnapshot {
  return snapshot.get();
}

/** Subscribe to clipboard permission and prompt visibility changes. */
export function subscribeClipboardPermission(listener: () => void): () => void {
  return snapshot.subscribe(listener);
}

/** True while the current action can still request clipboard permission. */
export function shouldShowClipboardPermission(
  state: ClipboardPermissionSnapshot = snapshot.get(),
): boolean {
  return isWebHost() && state.eligible && state.status === "prompt";
}

/** True when a paste may read the system clipboard without opening a prompt. */
export function isClipboardReadAllowed(
  state: ClipboardPermissionSnapshot = snapshot.get(),
): boolean {
  return !isWebHost() ? hasClipboardApi() : state.status === "granted";
}

/** Mark a copy, cut, or paste as the next opportunity to explain web permission. */
export function notifyClipboardAction(_action: ClipboardAction): void {
  if (!isWebHost() || !hasClipboardApi()) {
    return;
  }
  updateSnapshot({ eligible: true, requesting: false });
  void refreshPermissionStatus().catch(() => {
    updateSnapshot({ status: "prompt" });
  });
}

/** Hide the prompt until the next copy, cut, or paste action. */
export function dismissClipboardPermission(): void {
  updateSnapshot({ eligible: false, requesting: false });
}

/** Read the system clipboard and record the result without importing editor state. */
export async function readClipboardText(): Promise<string> {
  if (!hasClipboardApi()) {
    if (isWebHost()) {
      updateSnapshot({ status: "unsupported", eligible: false, requesting: false });
    }
    throw new Error("The system clipboard is unavailable.");
  }
  try {
    const text = await navigator.clipboard.readText();
    if (isWebHost()) {
      updateSnapshot({ status: "granted", eligible: false, requesting: false });
    }
    return text;
  } catch (error) {
    if (isWebHost() && isPermissionDeniedError(error)) {
      updateSnapshot({ status: "denied", eligible: false, requesting: false });
    }
    throw error;
  }
}

/** Write system clipboard text through the host adapter. */
export async function writeClipboardText(text: string): Promise<void> {
  if (!hasClipboardApi()) {
    throw new Error("The system clipboard is unavailable.");
  }
  await navigator.clipboard.writeText(text);
}

/**
 * Request clipboard access from a real user gesture.
 *
 * The read call is intentionally made before the first await so browsers can
 * associate their native permission prompt with the button click.
 */
export async function requestClipboardReadPermission(): Promise<boolean> {
  if (!isWebHost() || !hasClipboardApi()) {
    updateSnapshot({ status: "unsupported", eligible: false, requesting: false });
    return false;
  }
  updateSnapshot({ requesting: true });
  try {
    await readClipboardText();
    return true;
  } catch (error) {
    updateSnapshot({
      status: isPermissionDeniedError(error) ? "denied" : snapshot.get().status,
      eligible: false,
      requesting: false,
    });
    return false;
  } finally {
    updateSnapshot({ requesting: false });
  }
}

/**
 * Return whether background reads are already silent on this host.
 *
 * Desktop keeps the pre-PR behavior because its host owns clipboard access;
 * browser reads require an explicit granted permission before polling starts.
 */
export async function canReadClipboardSilently(): Promise<boolean> {
  if (!hasClipboardApi()) {
    if (isWebHost()) {
      updateSnapshot({ status: "unsupported", eligible: false });
    }
    return false;
  }
  if (!isWebHost()) {
    return true;
  }
  return (await refreshPermissionStatus()) === "granted";
}
