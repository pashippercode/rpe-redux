/**
 * Provides the browser or Tauri system text clipboard to editor features while
 * keeping navigator access out of host-independent chart and edit modules.
 */
import type { SystemClipboard } from "../../core/edit/clipboard/clipboardFormat.ts";

/** Returns the system clipboard when the host exposes the async Clipboard API. */
export function systemClipboard(): SystemClipboard | null {
  if (typeof navigator === "undefined" || !navigator.clipboard) {
    return null;
  }
  return {
    async canReadSilently() {
      if (typeof navigator.permissions?.query !== "function") {
        return false;
      }
      try {
        const status = await navigator.permissions.query({
          name: "clipboard-read" as PermissionName,
        });
        return status.state === "granted";
      } catch {
        return false;
      }
    },
    readText: () => navigator.clipboard.readText(),
    writeText: (text) => navigator.clipboard.writeText(text),
  };
}
