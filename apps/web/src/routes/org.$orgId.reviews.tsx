import { createFileRoute, redirect } from "@tanstack/react-router";

/** Old bookmarks lead to pending decisions in the same workspace. */
export const Route = createFileRoute("/org/$orgId/reviews")({
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/org/$orgId/notifications", params, search: { filter: "waiting" }, replace: true });
  },
});
