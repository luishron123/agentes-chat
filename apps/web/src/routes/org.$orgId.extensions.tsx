import { createFileRoute } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { ExtensionsPage } from "@/pages/ExtensionsPage";

export const Route = createFileRoute("/org/$orgId/extensions")({
  component: function ExtensionsRoute() {
    return (
      <Main>
        <ExtensionsPage />
      </Main>
    );
  },
});
