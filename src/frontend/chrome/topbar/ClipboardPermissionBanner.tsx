/**
 * Adapts web clipboard permission state to the reusable design prompt.
 *
 * The prompt is armed by a real copy, cut, or paste action, then asks for a
 * user-gesture read. It never gates the editor's in-session clipboard.
 */
import { useEffect, useSyncExternalStore } from "react";
import { PermissionPrompt } from "../../../design/components/permissionPrompt/PermissionPrompt.tsx";
import { useTranslation } from "../../../i18n/react.ts";
import {
  dismissClipboardPermission,
  getClipboardPermissionSnapshot,
  shouldShowClipboardPermission,
  subscribeClipboardPermission,
} from "../../platform/clipboardPermission.ts";
import {
  getEditorVisibility,
  subscribeToEditorVisibility,
} from "../../../core/edit/state/visibility.ts";
import { useDocumentIdentityValue } from "../../contracts/editorHostReact.tsx";

/** Web title-bar prompt for optional cross-chart system clipboard access. */
export function ClipboardPermissionBanner() {
  const { t } = useTranslation();
  const permission = useSyncExternalStore(
    subscribeClipboardPermission,
    getClipboardPermissionSnapshot,
    getClipboardPermissionSnapshot,
  );
  const visibility = useSyncExternalStore(
    subscribeToEditorVisibility,
    getEditorVisibility,
    getEditorVisibility,
  );
  const identity = useDocumentIdentityValue();
  const enabled = !visibility.atHome && identity.open;
  const shouldShow = enabled && shouldShowClipboardPermission(permission);

  useEffect(() => {
    if (!enabled) {
      dismissClipboardPermission();
    }
  }, [enabled]);

  return (
    <PermissionPrompt
      open={shouldShow}
      icon="clipboard"
      title={t("chrome.clipboardPermission.title")}
      description={t("chrome.clipboardPermission.description")}
      closeLabel={t("chrome.clipboardPermission.dismiss")}
      onClose={dismissClipboardPermission}
    />
  );
}
