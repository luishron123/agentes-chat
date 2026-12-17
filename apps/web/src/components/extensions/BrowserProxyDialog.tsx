import { type AgentProxyTest, ApiError, useBrowserProxyPanel } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import type { BrowserProxy, BrowserProxyEdit, BrowserProxyPanel } from "@agenteschat/extensions";
import {
  Alert,
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  FormActions,
  FormStack,
  Input,
  Locked,
  MenuItem,
  MoreMenu,
  SearchSelect,
  Section,
  Select,
  SettingNote,
  SettingRow,
  SettingRows,
} from "@agenteschat/ui";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import "./browser-proxies.css";
import type { BrowserChoice } from "./BrowserProxyControl";

type Target = BrowserProxyPanel["targets"][number];
type Screen = { kind: "library" } | { kind: "add" } | { kind: "delete"; proxy: BrowserProxy };
const DEFAULT = "default";
const targetKey = (t: BrowserChoice) => `${t.kind}/${t.id}`;
const failures = {
  "browser_proxy.name": "invalidName",
  "browser_proxy.busy": "busy",
  "browser_proxy.duplicate": "duplicate",
  "browser_proxy.used": "used",
  "browser_proxy.stale": "stale",
  "browser_proxy.unavailable": "unavailable",
  "browser_proxy.incompatible": "incompatible",
  "browser_proxy.archived": "archived",
  "proxy.invalid": "invalid",
  "url.internal": "invalid",
} as const;

function useFailure(error: unknown) {
  const { t } = useTranslation();
  const key = error instanceof ApiError ? failures[error.code as keyof typeof failures] : undefined;
  return key ? t(`browserProxies.${key}`) : errorText(t, error);
}

/** Changing a binding has its own explicit save. A concurrent change never rebases an unsaved choice. */
function Choice({
  state,
  target,
  disabled,
  onSave,
  select,
}: {
  state: BrowserProxyPanel;
  target: Target;
  disabled: boolean;
  onSave: (e: BrowserProxyEdit) => void;
  select: (key: string) => void;
}) {
  const { t } = useTranslation();
  const [initial] = useState(target);
  const [proxy, setProxy] = useState(target.proxyId ?? DEFAULT);
  const profile = state.targets.find((x) => x.kind === "profile" && x.id === target.defaultProfileId);
  const changed = proxy !== (initial.proxyId ?? DEFAULT) || target.moved;
  const stale =
    target.revision !== initial.revision ||
    target.machineId !== initial.machineId ||
    (proxy !== DEFAULT && !state.proxies.some((p) => p.id === proxy));
  const selectable = target.supported || !!target.proxyId;
  const save = () =>
    onSave({
      id: target.id,
      kind: target.kind,
      machineId: target.machineId,
      revision: target.revision,
      proxyId: proxy === DEFAULT ? null : proxy,
    });
  return (
    <>
      {profile && (
        <SettingNote icon="info">
          {t("browserProxies.ownNote", { name: profile.name })}{" "}
          <Button size="sm" variant="link" onClick={() => select(targetKey(profile))}>
            {profile.name}
          </Button>
        </SettingNote>
      )}
      {target.kind === "profile" && <SettingNote icon="members">{t("browserProxies.profileNote")}</SettingNote>}
      <Field label={t("browserProxies.route")}>
        <Select
          value={proxy}
          disabled={disabled || !selectable || stale}
          onValueChange={setProxy}
          options={[
            { value: DEFAULT, label: t("browserProxies.inherit") },
            ...state.proxies.map((p) => ({ value: p.id, label: p.name, disabled: !target.supported })),
          ]}
        />
      </Field>
      {target.moved && <SettingNote icon="alert">{t("browserProxies.moved")}</SettingNote>}
      {!target.supported && <SettingNote icon="alert">{t("browserProxies.incompatible")}</SettingNote>}
      {stale ? (
        <Alert>{t("browserProxies.stale")}</Alert>
      ) : (
        <FormActions note={target.machineName ?? undefined}>
          <Button
            variant="primary"
            disabled={disabled || !changed || !selectable || (!target.supported && proxy !== DEFAULT)}
            onClick={save}
          >
            {t("browserProxies.apply")}
          </Button>
        </FormActions>
      )}
    </>
  );
}

function TestLine({ result }: { result: AgentProxyTest }) {
  const { t } = useTranslation();
  return (
    <SettingNote icon={result.ok ? "check" : "alert"} live>
      {result.ok
        ? t("browserProxies.testResult", { ip: result.country ? `${result.ip} · ${result.country}` : result.ip })
        : t(`agentProxy.failed.${result.reason}`)}
    </SettingNote>
  );
}

export function BrowserProxyDialog({ initial, onClose }: { initial?: BrowserChoice; onClose: () => void }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const { api, panel } = useBrowserProxyPanel(org.id, me.user.id);
  const [screen, screenTo] = useState<Screen>({ kind: "library" });
  const [selected, setSelected] = useState(initial ? targetKey(initial) : undefined);
  const [saved, setSaved] = useState<string>();
  const [revision, refresh] = useState(0);
  const [error, setError] = useState<unknown>();
  const [pending, setPending] = useState<string>();
  const [tested, setTested] = useState<{ id: string; result: AgentProxyTest }>();
  const [name, setName] = useState("");
  const [typed, setTyped] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const locked = useRef(false);
  const state = panel.data;
  const current = state?.targets.find((x) => targetKey(x) === selected);
  const failure = useFailure(error ?? panel.error);
  const busy = !!pending;
  const navigate = (s: Screen) => {
    if (input.current) input.current.value = "";
    setName("");
    setTyped(false);
    setSaved(undefined);
    setError(undefined);
    setTested(undefined);
    screenTo(s);
  };
  const select = (key: string) => {
    setSaved(undefined);
    setError(undefined);
    setSelected(key);
  };
  const run = async (id: string, action: () => Promise<void>) => {
    if (locked.current) return;
    locked.current = true;
    setPending(id);
    setError(undefined);
    setTested(undefined);
    setSaved(undefined);
    try {
      await action();
    } catch (e) {
      setError(e);
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) await panel.refetch();
    } finally {
      locked.current = false;
      setPending(undefined);
    }
  };
  if (!api) return null;
  const commit = async () => {
    if (screen.kind === "add") {
      // Never store the URL in the shelf, a query, mutation variables or React state.
      if (!input.current?.value.trim() || !name.trim()) return;
      await api.add(org.id, { name: name.trim(), url: input.current.value.trim() });
    } else if (screen.kind === "delete") await api.remove(org.id, screen.proxy.id);
    else return;
    navigate({ kind: "library" });
    await panel.refetch();
  };
  const save = (edit: BrowserProxyEdit) =>
    void run("assign", async () => {
      await api.assign(org.id, edit);
      const result = await panel.refetch();
      if (current && result.isSuccess) {
        refresh((n) => n + 1);
        setSaved(current.name);
      }
    });
  const check = (id: string) => void run(id, async () => setTested({ id, result: await api.test(org.id, id) }));
  const routeName = (r: Target) => state?.proxies.find((p) => p.id === r.proxyId)?.name ?? t("browserProxies.inherit");
  const library = screen.kind === "library";
  const add = screen.kind === "add";
  const title = add
    ? t("browserProxies.add")
    : screen.kind === "delete"
      ? t("extensions.removeName", { name: screen.proxy.name })
      : t("browserProxies.title");
  return (
    <Dialog
      open
      size={screen.kind === "delete" ? "sm" : "md"}
      title={title}
      closable={!busy}
      onOpenChange={(open) => {
        if (!open && !locked.current) onClose();
      }}
    >
      <DialogBody>
        <Locked when={busy}>
          <FormStack className="browser-proxy-panel">
            {add ? (
              <>
                <Field label={t("browserProxies.name")}>
                  <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} autoComplete="off" />
                </Field>
                <Field label={t("agentProxy.address")}>
                  <Input
                    ref={input}
                    type="password"
                    autoComplete="new-password"
                    autoCapitalize="none"
                    data-1p-ignore="true"
                    spellCheck={false}
                    maxLength={1200}
                    placeholder={t("agentProxy.example")}
                    onChange={(e) => setTyped(!!e.target.value.trim())}
                  />
                </Field>
                <SettingNote icon="lock">{t("browserProxies.privacy")}</SettingNote>
              </>
            ) : screen.kind === "delete" ? (
              <p>{t("browserProxies.remove", { name: screen.proxy.name })}</p>
            ) : panel.isError ? (
              <Button onClick={() => void panel.refetch()}>{t("common.retry")}</Button>
            ) : !state ? (
              <p role="status">{t("common.loading")}</p>
            ) : !state.proxies.length ? (
              <>
                <p>{t("browserProxies.empty")}</p>
                <SettingNote icon="shield">{t("browserProxies.rules")}</SettingNote>
              </>
            ) : (
              <>
                <Field label={t("browserProxies.target")}>
                  <SearchSelect
                    value={current ? selected : undefined}
                    onValueChange={select}
                    disabled={busy}
                    placeholder={t("browserProxies.search")}
                    options={state.targets.map((x) => ({
                      value: targetKey(x),
                      label: x.name,
                      group: t(x.kind === "profile" ? "browserProxies.profiles" : "browserProxies.agents"),
                      description: routeName(x),
                    }))}
                    labels={{
                      search: t("browserProxies.search"),
                      searchPlaceholder: t("browserProxies.search"),
                      list: t("browserProxies.target"),
                      noResults: t("browserProxies.none"),
                    }}
                  />
                </Field>
                {current && (
                  <Choice
                    key={`${selected}/${revision}`}
                    state={state}
                    target={current}
                    disabled={busy}
                    onSave={save}
                    select={select}
                  />
                )}
                {selected && !current && <SettingNote icon="alert">{t("browserProxies.stale")}</SettingNote>}
                {saved && (
                  <SettingNote icon="check" live>
                    {t("browserProxies.applied", { name: saved })}
                  </SettingNote>
                )}
                <SettingNote icon="shield">{t("browserProxies.rules")}</SettingNote>
                <Section divider title={t("browserProxies.saved")}>
                  <SettingRows>
                    {state.proxies.map((p) => {
                      const used = state.targets.filter((target) => target.proxyId === p.id);
                      const names = used.map((x) => x.name).join(", ");
                      return (
                        <SettingRow
                          key={p.id}
                          title={p.name}
                          sub={[p.scheme.toUpperCase(), p.hasAuth ? t("agentProxy.withSignIn") : ""]
                            .filter(Boolean)
                            .join(" · ")}
                          status={names ? t("browserProxies.inUse", { names }) : undefined}
                          under={tested?.id === p.id ? <TestLine result={tested.result} /> : undefined}
                        >
                          <Button size="sm" disabled={busy} loading={pending === p.id} onClick={() => check(p.id)}>
                            {t("agentProxy.test")}
                          </Button>
                          <MoreMenu label={t("extensions.options", { name: p.name })} disabled={busy}>
                            <MenuItem
                              icon="trash"
                              danger
                              onSelect={() => {
                                if (p.uses) {
                                  setError(new ApiError(409, "browser_proxy.used", ""));
                                  return;
                                }
                                navigate({ kind: "delete", proxy: p });
                              }}
                            >
                              {t("agentProxy.remove")}
                            </MenuItem>
                          </MoreMenu>
                        </SettingRow>
                      );
                    })}
                  </SettingRows>
                  <SettingNote icon="info">{t("browserProxies.testHint")}</SettingNote>
                </Section>
              </>
            )}
          </FormStack>
        </Locked>
        {(!!error || panel.isError) && <Alert>{failure}</Alert>}
      </DialogBody>
      <DialogFooter>
        {library ? (
          <>
            <Button disabled={busy} onClick={onClose}>
              {t("common.close")}
            </Button>
            {state && !panel.isError && (
              <Button
                variant={state.proxies.length ? "default" : "primary"}
                icon="plus"
                disabled={busy}
                onClick={() => navigate({ kind: "add" })}
              >
                {t("browserProxies.add")}
              </Button>
            )}
          </>
        ) : (
          <>
            <Button disabled={busy} onClick={() => navigate({ kind: "library" })}>
              {t("common.cancel")}
            </Button>
            <Button
              variant={add ? "primary" : "danger"}
              disabled={busy || (add && (!name.trim() || !typed))}
              loading={busy}
              onClick={() => void run("manage", commit)}
            >
              {t(add ? "common.save" : "agentProxy.remove")}
            </Button>
          </>
        )}
      </DialogFooter>
    </Dialog>
  );
}
