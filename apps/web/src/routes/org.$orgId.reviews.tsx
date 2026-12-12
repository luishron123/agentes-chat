import { createFileRoute } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { ReviewsPage } from "@/pages/ReviewsPage";

export const Route = createFileRoute("/org/$orgId/reviews")({
  component: () => (
    <Main>
      <ReviewsPage />
    </Main>
  ),
});
