import type { Artifact, ArtifactDetail } from "@agenteschat/client";
import { isPreviewImage, previewKind, previewKindOfName } from "@agenteschat/client/lib/files";
import { useRouterState } from "@tanstack/react-router";
import { createContext, type ReactNode, Suspense, useCallback, useContext, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useChannelActions } from "@/components/channel-actions";
import { useOrg } from "@/components/org-context";
import type { MenuEntry } from "@/lib/context-menu";
import { lazyDialog } from "@/lib/lazy-dialog";

const Compare = lazyDialog(() => import("./CompareDialog").then((m) => m.CompareDialog));
export interface FileRef {
  id: string;
  version: number;
}
export interface Comparison extends FileRef {
  author?: { channelId: string; threadId: string | null; append: (text: string) => boolean };
}
const context = createContext<((x: Comparison) => void) | null>(null);
export function CompareHost({ children }: { children: ReactNode }) {
  const { org, me } = useOrg();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const scope = JSON.stringify([me.user.id, org.id, path]);
  const [current, setCurrent] = useState<{ scope: string; file: Comparison } | null>(null);
  const open = useCallback((file: Comparison) => setCurrent({ scope, file }), [scope]);
  useEffect(() => {
    if (current && current.scope !== scope) setCurrent(null);
  }, [current, scope]);
  return (
    <context.Provider value={open}>
      {children}
      {current?.scope === scope && (
        <Suspense fallback={null}>
          <Compare target={current.file} close={() => setCurrent(null)} />
        </Suspense>
      )}
    </context.Provider>
  );
}

type Summary = Pick<Artifact, "id" | "title" | "kind" | "version"> & {
  shownVersion?: number;
  content?: ArtifactDetail["content"];
};
export function useCompareActions() {
  const open = useContext(context);
  const { t } = useTranslation();
  const actions = useChannelActions();
  return (a: Summary): MenuEntry[] => {
    if (!open || a.kind !== "file") return [];
    const file = a.content?.kind === "file" ? a.content : null;
    const kind = file ? previewKind(file.contentType) : previewKindOfName(a.title);
    if (kind && kind !== "image" && kind !== "video") return [];
    if (file && kind !== "video" && !isPreviewImage(file)) return [];
    // Drive rows may carry a user-defined title without an extension. Validate the actual media when it opens.
    return [
      {
        kind: "item",
        id: "compare",
        icon: "sidebar",
        label: t("reviewTools.compare"),
        run: () =>
          open({
            id: a.id,
            version: a.shownVersion ?? a.version,
            ...(actions?.comparison ? { author: actions.comparison } : {}),
          }),
      },
    ];
  };
}
