import { useExtensionShelf } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { Alert, Button, Dialog, DialogBody, Section, SettingRow } from "@agenteschat/ui";
import { useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "../org-context";

export function ShortcutPicker({
  path,
  revision,
  close,
  insert,
}: {
  path: string;
  revision: number;
  close: () => void;
  insert: (text: string) => void;
}) {
  const { org, me } = useOrg();
  const { t } = useTranslation();
  const location = useRouterState({ select: (s) => s.location.href });
  const query = useExtensionShelf(org.id, me.user.id, revision);
  useEffect(() => {
    if (path !== location || (query.data && query.data.revision !== revision)) close();
  }, [path, location, query.data, revision, close]);
  if (location !== path) return null;
  return (
    <Dialog
      open
      size="md"
      title={t("extensions.shortcuts")}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogBody>
        <p className="small muted">{t("extensions.draftOnly")}</p>
        {query.isError ? (
          <>
            <Alert>{errorText(t, query.error)}</Alert>
            <Button onClick={() => void query.refetch()}>{t("common.retry")}</Button>
          </>
        ) : !query.data || query.isFetching ? (
          <p role="status">{t("common.loading")}</p>
        ) : (
          query.data.packs
            .filter((pack) => pack.enabled)
            .map(({ current }) => (
              <Section key={current.id} title={current.name}>
                {current.actions.map((action) => (
                  <SettingRow
                    key={action.id}
                    title={action.label}
                    sub={<span style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{action.text}</span>}
                  >
                    <Button
                      size="sm"
                      aria-label={t("extensions.insertName", { name: action.label })}
                      onClick={() => insert(action.text)}
                    >
                      {t("extensions.insert")}
                    </Button>
                  </SettingRow>
                ))}
              </Section>
            ))
        )}
      </DialogBody>
    </Dialog>
  );
}
