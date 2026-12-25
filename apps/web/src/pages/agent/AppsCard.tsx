import { useAgentBrowserSettings, useApprovalRules, useQuickLevels } from "@agenteschat/client";
import type { AccessResource, Level, LevelState } from "@agenteschat/client/lib/access-levels";
import { asksAt } from "@agenteschat/client/lib/access-levels";
import { runCodeNote } from "@agenteschat/client/lib/brain";
import { computerNameOf } from "@agenteschat/client/lib/computer";
import { errorText } from "@agenteschat/client/lib/errors";
import { addsConnectors } from "@agenteschat/client/lib/permissions";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import {
  Button,
  Card,
  Dialog,
  DialogBody,
  DialogFooter,
  Icon,
  Locked,
  LogoMark,
  Menu,
  MenuHeading,
  MenuItem,
  MenuSeparator,
} from "@agenteschat/ui";
import type { TFunction } from "i18next";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LevelRow,
  levelText,
  PersonalTag,
  ResourceIcon,
  resourceName,
  toolLabel,
  useConnectedById,
} from "@/components/AccessLevels";
import { useOpenAppStore } from "@/components/app-store-context";
import { ConnectorIcon, hasOwnMark } from "@/components/ConnectorIcon";
import { LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { AlwaysApprove } from "./AlwaysApprove";
import { CardHead, useAgentEdit } from "./context";
import { useRepoWords } from "./Repos";

/**
 * Overview › Aplicativos: the apps the agent uses, each at its level, changed right there. A level saves at once,
 * outside the page's save bar, and its toast takes it back ("Desfazer"). "Adicionar app" gives it one more of the
 * workspace's (or opens the store), and its built-in tools come last, in a dialog of their own. An app taken off stays
 * in the list at "Sem acesso" until the page is left, so a slip is one press away. Each row says what of it asks for
 * approval, and GitHub which repositories it reaches. Who may not change levels reads them.
 */
export function AppsCard() {
  const { t } = useTranslation();
  const toast = useToast();
  const { org } = useOrg();
  const { agent, g, viewer, saved, can, resources, accessState, changeOf, revert } = useAgentEdit();
  const items = useConnectedById();
  const quick = useQuickLevels(org.id, agent.id);
  const repos = useRepoWords();
  const rules = useApprovalRules(org.id, agent.id).data ?? null;
  const [kept, setKept] = useState<string[]>([]);
  const [natives, setNatives] = useState(false);
  // Who may not read its access sees no card, never an empty one.
  if (accessState === "unavailable") return null;
  const editable = can("levels");
  // While a level is on its way, the one asked for.
  const asked = quick.set.isPending ? quick.set.variables : undefined;
  const level = (r: AccessResource): LevelState => asked?.[r.id] ?? saved.levels?.[r.id] ?? "none";
  const personalOf = (r: AccessResource) => Boolean(r.connectionId && items.get(r.connectionId)?.ownerUserId);
  // The team's first, then the viewer's own personal ones.
  const connectors = resources
    .filter((r) => r.kind === "connector")
    .sort((a, b) => Number(personalOf(a)) - Number(personalOf(b)));
  const builtins = resources.filter((r) => r.kind === "builtin");
  const shown = connectors.filter((r) => level(r) !== "none" || kept.includes(r.id));
  const free = connectors.filter((r) => level(r) === "none" && !kept.includes(r.id));
  const on = builtins.filter((r) => level(r) !== "none").length;

  const setLevel = (r: AccessResource, next: Level) => {
    if (quick.busy) return;
    const name = resourceName(t, r, items);
    if (next === "none") setKept((k) => (k.includes(r.id) ? k : [...k, r.id]));
    quick.set.mutate(
      { [r.id]: next },
      {
        onSuccess: ({ before }) => {
          // An edit of the same level left in the page's draft would undo this one on the next save.
          if (changeOf(`levels:${r.id}`)) revert(`levels:${r.id}`);
          toast.show(t(`agentPage.overview.appsNow.${next}`, { agent: agent.name, name }), "info", {
            label: t("agentPage.undo"),
            run: () => quick.undo.mutate(before, { onError: (e) => toast.show(errorText(t, e), "error") }),
          });
        },
        onError: (e) => toast.show(errorText(t, e), "error"),
      },
    );
  };
  // A new app starts at its first level past "Sem acesso": reading, where it has one.
  const add = (r: AccessResource) => setLevel(r, r.levels.includes("read") ? "read" : "write");

  const row = (r: AccessResource) => {
    const name = resourceName(t, r, items);
    const now = level(r);
    return (
      <LevelRow
        key={r.id}
        icon={<ResourceIcon resource={r} items={items} name={name} />}
        area={r.area}
        name={name}
        hint={personalOf(r) ? t("connectors.personal.worksWhenAsked") : levelText(t, r, now, g)}
        asks={asksAt(r, now, agent.approvalsLevel, rules).map((x) => toolLabel(t, r, x))}
        levels={r.levels}
        value={now}
        onChange={editable ? (l) => setLevel(r, l) : undefined}
        meta={
          personalOf(r) ? (
            <PersonalTag />
          ) : r.connector === "github" && now !== "none" && repos ? (
            <span>{repos}</span>
          ) : undefined
        }
      />
    );
  };

  return (
    <Card as="section" className="agp-card" aria-labelledby="ov-apps">
      <CardHead
        id="ov-apps"
        icon="plug"
        title={t("agentPage.tabs.access")}
        // A member reads who edits it once, over the cards.
        lock={viewer === "member" ? undefined : "levels"}
        action={
          editable && accessState === "ready" ? (
            <AddApp free={free.map((r) => ({ ...addableApp(t, r, items), onAdd: () => add(r) }))} />
          ) : undefined
        }
      />
      {accessState === "loading" ? (
        <LoadingLine width={200} />
      ) : shown.length === 0 ? (
        <p className="muted">{t("agentPage.overview.noAppsTitle", g)}</p>
      ) : null}
      {accessState === "ready" && (shown.length > 0 || builtins.length > 0) && (
        <ul className="level-list" aria-label={t("access.kind.connectors")}>
          {shown.map(row)}
          {builtins.length > 0 && (
            <li className="level-row level-row--meta ac-mediarow">
              <span className="ac-mediarow__face">
                <span className="connector-icon connector-icon--brand" aria-hidden="true">
                  <LogoMark size={20} />
                </span>
              </span>
              <span className="ac-mediarow__head">
                <span className="level-row__name">{t("agentPage.access.builtin")}</span>
                <span className="ac-mediarow__meta">
                  {t("agentPage.overview.builtinCount", { count: on, total: builtins.length })}
                </span>
              </span>
              <span className="ac-mediarow__end">
                <Button size="sm" onClick={() => setNatives(true)}>
                  {editable ? t("agentPage.overview.builtinChange") : t("agentPage.overview.seeAccess")}
                </Button>
              </span>
            </li>
          )}
        </ul>
      )}
      <BuiltinsDialog open={natives} onClose={() => setNatives(false)} builtins={builtins} />
    </Card>
  );
}

/** One entry of "Adicionar app". */
export interface Addable {
  id: string;
  name: string;
  /** Its own mark at an icon's size; a service without one goes by its name alone, as in a line of words. */
  mark: ReactNode;
  /** It can't be added yet, and why ("Connecting"). */
  waits?: string;
  onAdd: () => void;
}

/** A connected app as an entry of "Adicionar app". */
export function addableApp(t: TFunction, r: AccessResource, items: ReturnType<typeof useConnectedById>) {
  const name = resourceName(t, r, items);
  const item = r.connectionId ? items.get(r.connectionId) : undefined;
  return {
    id: r.id,
    name,
    mark:
      item && hasOwnMark(item.def, item.image) ? (
        <ConnectorIcon def={item.def} image={item.image} label={name} size="line" />
      ) : null,
  };
}

/**
 * "Adicionar app": the workspace's apps the agent doesn't use yet, then the store for one the workspace hasn't
 * connected, for who may connect apps. `primary`: the one button of an empty place.
 */
export function AddApp({ free, primary }: { free: Addable[]; primary?: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const openStore = useOpenAppStore();
  const store = addsConnectors(org);
  if (free.length === 0 && !store) return null;
  const label = t("connectors.add");
  return (
    <Menu
      label={label}
      align={primary ? undefined : "end"}
      trigger={
        <Button {...(primary ? { variant: "primary" } : { size: "sm" })} icon="plus">
          {label}
        </Button>
      }
    >
      {free.length > 0 && <MenuHeading>{t("agentPage.overview.addFromWorkspace")}</MenuHeading>}
      {free.map((a) => (
        <MenuItem
          key={a.id}
          {...(a.mark ? { leading: a.mark } : { icon: "plug" as const })}
          disabled={Boolean(a.waits)}
          hint={a.waits}
          onSelect={a.onAdd}
        >
          {a.name}
        </MenuItem>
      ))}
      {free.length > 0 && store && <MenuSeparator />}
      {store && (
        <MenuItem icon="apps" description={t("agentPage.overview.opensStore")} onSelect={() => openStore()}>
          {t("connectors.add")}
        </MenuItem>
      )}
    </Menu>
  );
}

/**
 * Its browser is on, but its computer has no Google Chrome: the sentence that says so, said where the browser is turned
 * on; null while all is well.
 */
export function useNoChrome(asked = true): string | null {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { agent } = useAgentEdit();
  const browser = useAgentBrowserSettings(org.id, agent.id, asked).data;
  return browser?.chromeMissing && browser.machine
    ? t("browser.chrome.notFound", { computer: computerNameOf(t, org.name, browser.machine.name, isPersonal(org)) })
    : null;
}

/**
 * The built-in tools (Drive, Tarefas, the browser…), one level each, saved together with Salvar and taken back with the
 * toast's "Desfazer", then the commands its computer runs without asking. Who may not change levels reads them and
 * closes.
 */
export function BuiltinsDialog({
  open,
  onClose,
  builtins,
}: {
  open: boolean;
  onClose: () => void;
  builtins: AccessResource[];
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const { agent, g, saved, can, changeOf, revert } = useAgentEdit();
  const items = useConnectedById();
  const noChrome = useNoChrome(open);
  const quick = useQuickLevels(org.id, agent.id);
  const [draft, setDraft] = useState<Record<string, Level>>({});
  const editable = can("levels");
  const savedLevel = (id: string): LevelState => saved.levels?.[id] ?? "none";
  const level = (r: AccessResource): LevelState => draft[r.id] ?? savedLevel(r.id);
  const changes = Object.fromEntries(Object.entries(draft).filter(([id, l]) => l !== savedLevel(id)));
  const close = () => {
    setDraft({});
    onClose();
  };
  const builtinNote = (r: AccessResource, now: LevelState) => {
    if (r.area === "browser" && noChrome && now !== "none")
      return (
        <span className="level-row__owner ac-iconline">
          <Icon name="alert" size={14} />
          <span>{noChrome}</span>
        </span>
      );
    // Its CLI's own shell and files go with "Run code", its files alone with "Files only" (ADR 0252 addendum).
    const note = runCodeNote(t, r.area, agent.brain?.kind, now);
    return note ? <span className="muted">{note}</span> : undefined;
  };
  const save = () =>
    quick.set.mutate(changes, {
      onSuccess: ({ before }) => {
        for (const id of Object.keys(changes)) if (changeOf(`levels:${id}`)) revert(`levels:${id}`);
        close();
        toast.show(t("agentPage.overview.builtinSaved", { ...g, name: agent.name }), "info", {
          label: t("agentPage.undo"),
          run: () => quick.undo.mutate(before, { onError: (e) => toast.show(errorText(t, e), "error") }),
        });
      },
      onError: (e) => toast.show(errorText(t, e), "error"),
    });
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && close()}
      title={t("agentPage.access.builtin")}
      closeLabel={t("common.close")}
    >
      <Locked when={quick.set.isPending}>
        <DialogBody>
          <ul className="level-list" aria-label={t("access.kind.builtin")}>
            {builtins.map((r) => {
              const name = resourceName(t, r, items);
              const now = level(r);
              return (
                <LevelRow
                  key={r.id}
                  icon={<ResourceIcon resource={r} items={items} name={name} />}
                  area={r.area}
                  name={name}
                  hint={levelText(t, r, now, g)}
                  asks={asksAt(r, now, agent.approvalsLevel).map((x) => toolLabel(t, r, x))}
                  extra={builtinNote(r, now)}
                  levels={r.levels}
                  value={now}
                  onChange={editable ? (l) => setDraft((d) => ({ ...d, [r.id]: l })) : undefined}
                />
              );
            })}
          </ul>
          <AlwaysApprove connectionId={null} />
        </DialogBody>
      </Locked>
      <DialogFooter>
        {editable ? (
          <>
            <Button onClick={close}>{t("common.cancel")}</Button>
            <Button
              variant="primary"
              disabled={Object.keys(changes).length === 0}
              loading={quick.set.isPending}
              onClick={save}
            >
              {t("common.save")}
            </Button>
          </>
        ) : (
          <Button onClick={close}>{t("common.close")}</Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}
