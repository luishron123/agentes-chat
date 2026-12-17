import { useApi } from "@agenteschat/client";
import { can } from "@agenteschat/client/lib/permissions";
import { BROWSER_PROXIES, type BrowserProxyEdit } from "@agenteschat/extensions";
import { Button, Card, Section, SettingRow, SettingRows } from "@agenteschat/ui";
import { Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { preloadable } from "@/lib/lazy-dialog";

const Panel = preloadable(() => import("./BrowserProxyDialog").then((m) => m.BrowserProxyDialog));
export type BrowserChoice = Pick<BrowserProxyEdit, "kind" | "id">;

export function useCanManageBrowserProxies() {
  const { org } = useOrg();
  const api = useApi();
  return !!api.browserProxies && can(org, "configure") && can(org, "manage_connectors") && !org.deletion;
}

export function BrowserProxyModal({ target, onClose }: { target?: BrowserChoice; onClose: () => void }) {
  const { org, me } = useOrg();
  const { t } = useTranslation();
  const allowed = useCanManageBrowserProxies();
  if (!allowed) return null;
  return (
    <Suspense fallback={<span role="status">{t("common.loading")}</span>}>
      <Panel key={`${org.id}/${me.user.id}/${target?.id ?? ""}`} initial={target} onClose={onClose} />
    </Suspense>
  );
}

export function BrowserProxyControl({ target, plugin = false }: { target?: BrowserChoice; plugin?: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const allowed = useCanManageBrowserProxies();
  if (!allowed) return null;
  const show = () => setOpen(true);
  const title = t("browserProxies.title");
  return (
    <>
      {plugin ? (
        <Section title={t("browserProxies.workspace")}>
          <Card data-plugin={BROWSER_PROXIES.id}>
            <SettingRows>
              <SettingRow title={title} sub={t("browserProxies.intro")} onOpen={show} />
            </SettingRows>
          </Card>
        </Section>
      ) : (
        <div>
          <Button variant="ghost" size="sm" icon="globe" onClick={show}>
            {title}
          </Button>
        </div>
      )}
      {open && <BrowserProxyModal target={target} onClose={() => setOpen(false)} />}
    </>
  );
}
