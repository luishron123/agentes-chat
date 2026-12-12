import {
  MISSIONS_WAITING_COUNT,
  type ReviewItem,
  useApi,
  useIssues,
  useMissionList,
  useWaitingOnMe,
  useWorkingRuns,
} from "@agenteschat/client";
import { reviewQueue } from "@agenteschat/client/lib/review-queue";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useOrg } from "@/components/org-context";
import { useReviewMarks } from "./ReviewMarks";

export function useReviewQueue(open: boolean) {
  const { org, me } = useOrg();
  const user = me.user.id;
  const api = useApi();
  const { ids } = useReviewMarks();
  const inbox = useWaitingOnMe(org.id);
  const counts = useMissionList(org.id, MISSIONS_WAITING_COUNT);
  const any = (counts.data?.counts.waitingYou ?? 0) > 0;
  const missions = useMissionList(org.id, { status: "waiting_you", limit: 200 }, any);
  const issues = useIssues(org.id, "", "", { poll: false });
  const runs = useWorkingRuns(org.id, open, open ? 15000 : false);
  // The sidebar shares the inbox, work and task caches. Bookmarks cost one bounded batch, only for people using them.
  const marked = useQuery<ReviewItem[]>({
    queryKey: ["org", org.id, "review-items", user, ids],
    enabled: ids.length > 0 && !!api.chat.reviewItems,
    staleTime: 10000,
    gcTime: 0,
    retry: false,
    refetchOnMount: open ? "always" : true,
    refetchInterval: (query) => (open || query.state.data?.some((m) => m.working) ? 10000 : 60000),
    queryFn: async ({ signal }) => {
      const items: ReviewItem[] = [];
      for (let i = 0; i < ids.length; i += 100) {
        if (signal.aborted || !api.chat.reviewItems) break;
        items.push(...(await api.chat.reviewItems(org.id, ids.slice(i, i + 100))));
      }
      return items;
    },
  });
  const waiting = inbox.isError ? undefined : inbox.data?.items;
  const work = any && !missions.isPlaceholderData && !missions.isError ? missions.data?.missions : undefined;
  const tasks = issues.isError || issues.isPlaceholderData ? undefined : issues.data;
  const checking = open && ids.length > 0 && Boolean(api.chat.reviewItems) && !marked.isFetchedAfterMount;
  const pins = marked.isError || checking ? undefined : marked.data;
  const active = open && !runs.isError ? runs.data : undefined;
  const queue = useMemo(
    () =>
      reviewQueue({
        user,
        waiting: waiting ?? [],
        missions: work ?? [],
        issues: tasks ?? [],
        marked: pins ?? [],
        working: active ?? [],
      }),
    [user, waiting, work, tasks, pins, active],
  );
  const queries = [
    inbox,
    counts,
    issues,
    ...(any ? [missions] : []),
    ...(open ? [runs] : []),
    ...(ids.length ? [marked] : []),
  ];
  const failed = queries.find((query) => query.isError);
  return {
    ...queue,
    loading: checking || queries.some((query) => query.isLoading),
    error: failed?.error,
    retry: () => {
      for (const query of queries) if (query.isError) void query.refetch();
    },
  };
}
