import {
  ApiError,
  useEditExtensions,
  useExtensionModules,
  useExtensionShelf,
  useSetSidebarItem,
  useSidebarItems,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { sidebarPlace } from "@agenteschat/client/lib/sidebar-items";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { BUILTINS, type ExtensionEdit, type ExtensionShelf, MODULES, pluginState } from "@agenteschat/extensions";
import {
  Alert,
  Button,
  Card,
  Icon,
  MenuItem,
  MoreMenu,
  PageHeader,
  Section,
  SettingRow,
  SettingRows,
  Switch,
  TabPanel,
  Tabs,
} from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { BrowserProxyControl } from "@/components/extensions/BrowserProxyControl";
import { type ExtensionAction, PluginDialog } from "@/components/extensions/PluginDialog";
import { useOrg } from "@/components/org-context";
import { usePageTitle } from "@/lib/page-title";
import "./extensions.css";

export function ExtensionsPage() {
  const { org, me } = useOrg();
  const { t } = useTranslation();
  const [tab, setTab] = useState<"plugins" | "modules">("plugins");
  usePageTitle([t("shell.extensions")]);
  const personal = isPersonal(org);
  const items = useSidebarItems(org.id);
  const move = useSetSidebarItem(org.id, personal);
  const pinned = sidebarPlace(items.data, "extensions", personal) === "always";
  const pinText = t(pinned ? "extensions.unpin" : "extensions.pin");
  return (
    <div className="page extensions-page">
      <PageHeader
        title={t("shell.extensions")}
        actions={
          <Button
            icon="pin"
            variant={pinned ? "default" : "ghost"}
            iconOnly
            size="sm"
            aria-label={pinText}
            title={pinText}
            aria-pressed={pinned}
            disabled={!items.data || move.isPending}
            onClick={() => move.mutate({ item: "extensions", place: pinned ? "more" : "always" })}
          />
        }
      />
      {move.error && <Alert>{errorText(t, move.error)}</Alert>}
      <Tabs
        label={t("shell.extensions")}
        value={tab}
        onValueChange={setTab}
        items={[
          { value: "plugins", label: t("extensions.plugins") },
          { value: "modules", label: t("extensions.modules") },
        ]}
      >
        <TabPanel value={tab}>{tab === "plugins" ? <Plugins key={`${org.id}/${me.user.id}`} /> : <Modules />}</TabPanel>
      </Tabs>
    </div>
  );
}

function Plugins() {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const query = useExtensionShelf(org.id, me.user.id, org.chatPrefs?.extensions?.revision ?? 0);
  const edit = useEditExtensions(org.id, me.user.id);
  const [dialog, setDialog] = useState<{ action: ExtensionAction; snapshot: ExtensionShelf } | null>(null);
  const shelf = query.data;
  const locked = edit.isPending || Boolean(org.deletion) || query.isError;
  const close = () => {
    if (edit.isPending) return;
    edit.reset();
    setDialog(null);
  };
  const open = (action: ExtensionAction) => {
    if (!shelf || edit.isPending) return;
    edit.reset();
    setDialog({ action, snapshot: shelf });
  };
  const change = (command: ExtensionEdit["command"]) => {
    if (!shelf || locked) return;
    // Revisions belong to the preview. Never silently rebase a pending removal or import on another device's edit.
    edit.mutate(
      { command, expectedRevision: dialog?.snapshot.revision ?? shelf.revision },
      {
        onSuccess: () => setDialog(null),
      },
    );
  };
  const stale =
    (dialog && shelf && dialog.snapshot.revision !== shelf.revision) ||
    (edit.error instanceof ApiError && edit.error.status === 409);
  const problem = stale ? t("extensions.stale") : edit.error ? errorText(t, edit.error) : undefined;
  const installed = BUILTINS.filter(({ id }) => pluginState(shelf, id) !== "removed");
  const removed = BUILTINS.filter(({ id }) => pluginState(shelf, id) === "removed");
  return (
    <div className="extensions-body">
      <p className="muted">{t("extensions.pluginIntro")}</p>
      {query.isError ? (
        <LoadIssue error={query.error} retry={() => void query.refetch()} />
      ) : (
        !shelf && <p role="status">{t("common.loading")}</p>
      )}
      {!dialog && problem && <Alert>{problem}</Alert>}
      {shelf && (
        <>
          {installed.length > 0 && (
            <Section title={t("extensions.bundled")}>
              <Card>
                <SettingRows>
                  {installed.map((plugin) => {
                    const { id } = plugin;
                    const name = t(`extensions.names.${id}`);
                    return (
                      <SettingRow key={id} title={name} sub={t(`extensions.descriptions.${id}`)}>
                        <Switch
                          checked={pluginState(shelf, id) === "enabled"}
                          disabled={locked}
                          onCheckedChange={(enabled) =>
                            change({ kind: "builtin", id, state: enabled ? "enabled" : "disabled" })
                          }
                        />
                        <MoreMenu label={t("extensions.options", { name })} disabled={locked}>
                          <MenuItem icon="info" onSelect={() => open({ kind: "about", plugin })}>
                            {t("common.details")}
                          </MenuItem>
                          <MenuItem danger icon="trash" onSelect={() => open({ kind: "removeBuiltin", plugin })}>
                            {t("extensions.remove")}
                          </MenuItem>
                        </MoreMenu>
                      </SettingRow>
                    );
                  })}
                </SettingRows>
              </Card>
            </Section>
          )}
          <BrowserProxyControl plugin />
          <Section
            title={t("extensions.shortcuts")}
            action={
              <Button icon="plus" size="sm" disabled={locked} onClick={() => open({ kind: "add" })}>
                {t("extensions.add")}
              </Button>
            }
          >
            <p className="small muted">{t("extensions.draftOnly")}</p>
            {shelf.packs.length > 0 && (
              <Card>
                <SettingRows>
                  {shelf.packs.map((entry) => {
                    const { id, name, version } = entry.current;
                    return (
                      <SettingRow
                        key={id}
                        title={name}
                        sub={t("extensions.version", { version, api: entry.current.schemaVersion })}
                      >
                        <Switch
                          checked={entry.enabled}
                          disabled={locked}
                          onCheckedChange={(enabled) => change({ kind: "toggle", id, enabled })}
                        />
                        <MoreMenu label={t("extensions.options", { name })} disabled={locked}>
                          <MenuItem icon="info" onSelect={() => open({ kind: "view", entry })}>
                            {t("common.details")}
                          </MenuItem>
                          <MenuItem icon="edit" onSelect={() => open({ kind: "edit", entry })}>
                            {t("extensions.edit")}
                          </MenuItem>
                          <MenuItem icon="upload" onSelect={() => open({ kind: "update", entry })}>
                            {t("extensions.import")}
                          </MenuItem>
                          {entry.previous && (
                            <MenuItem icon="undo" onSelect={() => open({ kind: "rollback", entry })}>
                              {t("extensions.rollback")}
                            </MenuItem>
                          )}
                          <MenuItem danger icon="trash" onSelect={() => open({ kind: "removePack", entry })}>
                            {t("extensions.remove")}
                          </MenuItem>
                        </MoreMenu>
                      </SettingRow>
                    );
                  })}
                </SettingRows>
              </Card>
            )}
          </Section>
          {removed.length > 0 && (
            <Section title={t("extensions.available")}>
              <Card>
                <SettingRows>
                  {removed.map(({ id }) => (
                    <SettingRow key={id} title={t(`extensions.names.${id}`)} sub={t(`extensions.descriptions.${id}`)}>
                      <Button
                        size="sm"
                        disabled={locked}
                        onClick={() => change({ kind: "builtin", id, state: "enabled" })}
                      >
                        {t("extensions.reinstall")}
                      </Button>
                    </SettingRow>
                  ))}
                </SettingRows>
              </Card>
            </Section>
          )}
        </>
      )}
      {dialog && (
        <PluginDialog
          action={dialog.action}
          shelf={dialog.snapshot}
          onClose={close}
          change={change}
          pending={edit.isPending}
          locked={locked || Boolean(stale) || !shelf}
          problem={problem ?? (query.error ? errorText(t, query.error) : undefined)}
        />
      )}
    </div>
  );
}

function LoadIssue({ error, retry }: { error: unknown; retry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="extensions-note">
      <Alert>{errorText(t, error)}</Alert>
      <Button size="sm" onClick={retry}>
        {t("common.retry")}
      </Button>
    </div>
  );
}

function Modules() {
  const { org, me } = useOrg();
  const { t } = useTranslation();
  const query = useExtensionModules(org.id, me.user.id);
  const report = query.data;
  return (
    <div className="extensions-body">
      <p className="muted">{t("extensions.moduleIntro")}</p>
      {query.isError ? (
        <LoadIssue error={query.error} retry={() => void query.refetch()} />
      ) : report ? (
        <>
          <Card>
            <SettingRows>
              {MODULES.map(({ id, scope }) => {
                const state = report[id] ?? "unknown";
                const grouped =
                  scope === "runner" && report.computers ? (
                    <span className="extensions-devices">
                      <span>
                        {t("extensions.server")} <b>{t(`extensions.status.${state}`)}</b>
                      </span>
                      <span>
                        {t("devices.choose.computers")} <b>{t(`extensions.status.${report.computers[id]}`)}</b>
                      </span>
                    </span>
                  ) : null;
                return (
                  <SettingRow
                    key={id}
                    status={grouped}
                    title={t(`extensions.module.${id}`)}
                    sub={scope === "runner" ? t("extensions.drivers") : t(`extensions.services.${id}`)}
                  >
                    {!grouped && (
                      <span className="extensions-status small" data-state={state}>
                        <Icon
                          name={
                            state === "available"
                              ? "check"
                              : state === "failed"
                                ? "alert"
                                : scope === "runner"
                                  ? "code"
                                  : "layers"
                          }
                          size={14}
                        />
                        {t(`extensions.status.${state}`)}
                      </span>
                    )}
                  </SettingRow>
                );
              })}
            </SettingRows>
          </Card>
          <div className="extensions-note">
            <p className="small muted">{t("extensions.readOnly")}</p>
            <Button
              icon="refresh"
              size="sm"
              variant="ghost"
              loading={query.isFetching}
              onClick={() => void query.refetch()}
            >
              {t("extensions.refresh")}
            </Button>
          </div>
        </>
      ) : (
        <p role="status">{t("common.loading")}</p>
      )}
    </div>
  );
}
