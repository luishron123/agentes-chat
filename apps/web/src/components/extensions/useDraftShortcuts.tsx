import { ErrorBoundary } from "@agenteschat/client/lib/error-boundary";
import { Dialog, DialogBody, MenuItem } from "@agenteschat/ui";
import { useRouter } from "@tanstack/react-router";
import { Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DraftStore } from "@/hooks/useComposerDraft";
import { isVisibleInActivity } from "@/lib/activity-dom";
import { preloadable } from "@/lib/lazy-dialog";
import { useOrg } from "../org-context";

const Picker = preloadable(() => import("./ShortcutPicker").then((m) => m.ShortcutPicker));

/** No pack lookup on navigation, typing or hover. Only the open menu can request its private text. */
export function useDraftShortcuts(
  draft: DraftStore,
  id: string | undefined,
  enabled: boolean,
  onTyped: (text: string) => void,
) {
  const { org, me } = useOrg();
  const { t } = useTranslation();
  const router = useRouter();
  const prefs = org.chatPrefs?.extensions;
  const [target, setTarget] = useState<{ path: string; draft: DraftStore; owner: string; revision: number } | null>(
    null,
  );
  const owner = `${org.id}/${me.user.id}/${id}`;
  const available = enabled && id && prefs?.shortcuts && !org.deletion;
  const current = !!(
    available &&
    target &&
    target.owner === owner &&
    target.draft === draft &&
    target.revision === prefs.revision
  );
  useEffect(() => {
    if (!target) return;
    if (!current || target.path !== router.state.location.href) {
      setTarget(null);
      return;
    }
    // React Activity pauses a hidden chat's effects, so close before the route changes.
    return router.subscribe("onBeforeNavigate", ({ toLocation }) => {
      if (toLocation.href !== target.path) setTarget(null);
    });
  }, [current, target, router]);
  if (!available || !id || !prefs) return null;
  const close = () => setTarget(null);
  return {
    item: (
      <MenuItem
        icon="plug"
        onSelect={() => setTarget({ path: router.state.location.href, draft, owner, revision: prefs.revision })}
      >
        {t("extensions.shortcuts")}
      </MenuItem>
    ),
    dialog: current && target && (
      <ErrorBoundary
        resetKey={target}
        fallback={() => (
          <Dialog open title={t("extensions.shortcuts")} onOpenChange={close}>
            <DialogBody>{t("common.unknownError")}</DialogBody>
          </Dialog>
        )}
      >
        <Suspense fallback={null}>
          <Picker
            path={target.path}
            close={close}
            revision={target.revision}
            insert={(text) => {
              const field = document.getElementById(id);
              // A pooled conversation may still be mounted but hidden. An off-screen editor never receives a shortcut.
              if (
                router.state.location.href !== target.path ||
                !field?.isConnected ||
                !isVisibleInActivity(field) ||
                field.closest("[hidden]") ||
                field.matches(":disabled, [readonly]")
              ) {
                close();
                return;
              }
              const before = draft.get();
              const next = before ? `${before}${before.endsWith("\n") ? "" : "\n"}${text}` : text;
              draft.set(next);
              onTyped(next);
              close();
              requestAnimationFrame(() => {
                if (field.isConnected && isVisibleInActivity(field) && router.state.location.href === target.path)
                  field.focus();
              });
            }}
          />
        </Suspense>
      </ErrorBoundary>
    ),
  };
}
