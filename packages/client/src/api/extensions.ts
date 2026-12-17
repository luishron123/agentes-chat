import { type ExtensionEdit, type ExtensionShelf, extensionPrefs } from "@agenteschat/extensions";
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { ChatPrefs } from "../lib/chat-look";
import { useApi } from "./context";
import { keys } from "./keys";
import type { Me } from "./types";

/** A late answer from a previous preferences write or a device on an older app cannot undo this choice. */
export function keepExtensionRevision(previous: ChatPrefs | undefined, next: ChatPrefs): ChatPrefs {
  const current = previous?.extensions;
  if (!current || (next.extensions?.revision ?? -1) >= current.revision) return next;
  return { ...next, extensions: current };
}

/** Apply just the projection. Never place the pack bodies in the device snapshot or in a different user's cache. */
export function syncExtensions(qc: QueryClient, orgId: string, userId: string, shelf: ExtensionShelf) {
  qc.setQueryData<Me | null>(keys.me, (me) => {
    if (me?.user.id !== userId) return me;
    const org = me.organizations.find((o) => o.id === orgId);
    if (!org || (org.chatPrefs?.extensions?.revision ?? -1) >= shelf.revision) return me;
    return {
      ...me,
      organizations: me.organizations.map((o) =>
        o === org ? { ...o, chatPrefs: { ...o.chatPrefs, extensions: extensionPrefs(shelf) } } : o,
      ),
    };
  });
}

export function useExtensionShelf(orgId: string, userId: string, revision: number) {
  const api = useApi();
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: keys.extensions(orgId, userId),
    queryFn: async () => {
      const shelf = await api.orgs.extensions(orgId);
      if (shelf.revision < revision) throw new Error("Outdated extension revision");
      return shelf;
    },
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
    structuralSharing: (old, next) => {
      const kept = old as ExtensionShelf | undefined;
      return kept && kept.revision > (next as ExtensionShelf).revision ? kept : next;
    },
  });
  const { data, refetch } = query;
  useEffect(() => {
    if (!data) return;
    if (data.revision < revision) void refetch();
    else if (data.revision > revision) syncExtensions(qc, orgId, userId, data);
  }, [qc, orgId, userId, data, revision, refetch]);
  return { ...query, data: data && data.revision >= revision ? data : undefined };
}

export function useEditExtensions(orgId: string, userId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const queryKey = keys.extensions(orgId, userId);
  return useMutation({
    mutationFn: (edit: ExtensionEdit) => api.orgs.editExtensions(orgId, edit),
    retry: false,
    onSuccess: (shelf) => {
      if (qc.getQueryData<Me | null>(keys.me)?.user.id !== userId) return;
      qc.setQueryData<ExtensionShelf>(queryKey, (current) =>
        !current || current.revision > shelf.revision ? current : shelf,
      );
      syncExtensions(qc, orgId, userId, shelf);
    },
    onError: () => {
      void qc.invalidateQueries({ queryKey });
    },
  });
}

export function useExtensionModules(orgId: string, userId: string) {
  const api = useApi();
  return useQuery({
    queryKey: keys.extensionModules(orgId, userId),
    queryFn: () => api.orgs.extensionModules(orgId),
    retry: false,
    staleTime: 30_000,
  });
}
