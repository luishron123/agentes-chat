import {
  type BUILTINS,
  EXTENSION_API,
  type ExtensionEdit,
  type ExtensionShelf,
  MAX_ACTIONS,
  MAX_PACK_BYTES,
  MAX_PACKS,
  type ShortcutPack,
} from "@agenteschat/extensions";
import { applyEdit, readPack } from "@agenteschat/extensions/schema";
import { Alert, Button, Dialog, DialogBody, DialogFooter, Field, FormStack, Input, Textarea } from "@agenteschat/ui";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { fileSaver } from "../artifacts/fileSaver";

type Entry = ExtensionShelf["packs"][number];
export type ExtensionAction =
  | { kind: "about" | "removeBuiltin"; plugin: (typeof BUILTINS)[number] }
  | { kind: "view" | "removePack" | "rollback" | "edit" | "update"; entry: Entry }
  | { kind: "add" };

interface Props {
  action: ExtensionAction;
  shelf: ExtensionShelf;
  problem?: string;
  locked: boolean;
  pending: boolean;
  onClose: () => void;
  change: (command: ExtensionEdit["command"]) => void;
}

export function PluginDialog(props: Props) {
  const { action, onClose, change, locked, pending, problem } = props;
  const { t } = useTranslation();
  if (action.kind === "add" || action.kind === "edit" || action.kind === "update") {
    return <PackForm {...props} />;
  }
  const name = "plugin" in action ? t(`extensions.names.${action.plugin.id}`) : action.entry.current.name;
  const removing = action.kind === "removePack" || action.kind === "removeBuiltin";
  const title = removing
    ? t("extensions.removeName", { name })
    : action.kind === "rollback"
      ? t("extensions.rollback")
      : name;
  const command: ExtensionEdit["command"] | null =
    action.kind === "removeBuiltin"
      ? { kind: "builtin", id: action.plugin.id, state: "removed" }
      : action.kind === "removePack"
        ? { kind: "remove", id: action.entry.current.id }
        : action.kind === "rollback" && action.entry.previous
          ? { kind: "rollback", id: action.entry.current.id }
          : null;
  const entry = "entry" in action ? action.entry : null;
  return (
    <Dialog
      open
      title={title}
      size={removing ? "sm" : "md"}
      closable={!pending}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogBody>
        <FormStack>
          {action.kind === "about" && (
            <>
              <p>{t(`extensions.descriptions.${action.plugin.id}`)}</p>
              <div>
                <b>{t("extensions.whenOff")}</b>
                <p>{t(`extensions.off.${action.plugin.id}`)}</p>
              </div>
              <p className="small muted">
                {t("extensions.version", action.plugin)}
                <br />
                {t("extensions.updates")}
              </p>
            </>
          )}
          {removing && <p>{t(entry ? "extensions.removePack" : "extensions.removeBuiltin")}</p>}
          {action.kind === "view" && <PackPreview pack={action.entry.current} />}
          {action.kind === "rollback" && action.entry.previous && (
            <>
              <p>{t("extensions.rollbackNote")}</p>
              <PackPreview pack={action.entry.previous} from={action.entry.current.version} />
            </>
          )}
          {entry && <Download pack={entry.current} />}
          {problem && <Alert>{problem}</Alert>}
        </FormStack>
      </DialogBody>
      {command && (
        <DialogFooter>
          <Button disabled={pending} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant={removing ? "danger" : "primary"}
            disabled={locked}
            loading={pending}
            onClick={() => change(command)}
          >
            {t(removing ? "extensions.remove" : "extensions.rollback")}
          </Button>
        </DialogFooter>
      )}
    </Dialog>
  );
}

function Download({ pack, example = false }: { pack: ShortcutPack; example?: boolean }) {
  const { t } = useTranslation();
  // Compact JSON ensures a pack at the byte limit can be imported again.
  return (
    <div>
      <Button
        size="sm"
        icon="download"
        variant="ghost"
        onClick={() =>
          fileSaver.save(
            `data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(pack))}`,
            `${pack.id}-${pack.version}.json`,
          )
        }
      >
        {t(example ? "extensions.example" : "extensions.export")}
      </Button>
    </div>
  );
}

function PackPreview({ pack, from }: { pack: ShortcutPack; from?: string }) {
  const { t } = useTranslation();
  return (
    <div className="extension-preview">
      <div>
        <strong>{pack.name}</strong>
        <p className="small muted">
          {from
            ? t("extensions.change", { from, to: pack.version })
            : t("extensions.version", { version: pack.version, api: pack.schemaVersion })}
        </p>
        <code className="small muted">{pack.id}</code>
      </div>
      {pack.actions.map(({ id, label, text }) => (
        <div className="extension-preview__text" key={id}>
          <b>{label}</b>
          <p dir="auto">{text}</p>
        </div>
      ))}
    </div>
  );
}

function newAction() {
  return { id: `item-${crypto.randomUUID()}`, label: "", text: "" };
}

function nextVersion(version: string) {
  const parts = version.split(".").map(Number);
  for (let i = 2; i >= 0; i--) {
    const part = parts[i] ?? 0;
    if (part < 9999999) {
      parts[i] = part + 1;
      return parts.join(".");
    }
    parts[i] = 0;
  }
  return version;
}

function PackForm({ action, shelf, locked, pending, problem, onClose, change }: Props) {
  const { t } = useTranslation();
  const current = "entry" in action ? action.entry.current : undefined;
  const [draft, setDraft] = useState<ShortcutPack>(() => ({
    schemaVersion: EXTENSION_API,
    id: current?.id ?? `pack-${crypto.randomUUID()}`,
    name: current?.name ?? "",
    version: current ? nextVersion(current.version) : "1.0.0",
    actions: current?.actions ?? [newAction()],
  }));
  const [preview, setPreview] = useState<{ pack: ShortcutPack; from?: string } | null>(null);
  const [invalid, setInvalid] = useState<string>();
  const [reading, setReading] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const example: ShortcutPack = {
    schemaVersion: 1,
    id: "sample-writing",
    name: t("extensions.exampleName"),
    version: "1.0.0",
    actions: [{ id: "review", label: t("extensions.exampleLabel"), text: t("extensions.exampleText") }],
  };
  const review = (pack: ShortcutPack | null) => {
    setInvalid(undefined);
    if (!pack) return setInvalid(t("extensions.invalid"));
    if (current && pack.id !== current.id) return setInvalid(t("extensions.wrongPack"));
    const existing = shelf.packs.find((p) => p.current.id === pack.id)?.current;
    const result = applyEdit(shelf, {
      expectedRevision: shelf.revision,
      command: { kind: existing ? "update" : "install", pack },
    });
    if ("error" in result)
      return setInvalid(
        t(
          result.error === "limit"
            ? "extensions.full"
            : result.error === "version"
              ? "extensions.versionError"
              : "extensions.invalid",
        ),
      );
    setPreview({ pack, from: existing?.version });
  };
  const openFile = async (file: File) => {
    setReading(true);
    try {
      if (file.size > MAX_PACK_BYTES) return review(null);
      const raw = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      review(readPack(raw));
    } catch {
      review(null);
    } finally {
      setReading(false);
    }
  };
  const importOnly = action.kind === "update";
  const blocked = locked || reading;
  const title = preview
    ? t("extensions.preview")
    : t(importOnly ? "extensions.import" : current ? "extensions.edit" : "extensions.add");
  const footer: ReactNode = preview ? (
    <>
      <Button disabled={pending} onClick={() => setPreview(null)}>
        {t("common.back")}
      </Button>
      <Button
        variant="primary"
        disabled={blocked}
        loading={pending}
        onClick={() => change({ kind: preview.from ? "update" : "install", pack: preview.pack })}
      >
        {t(preview.from ? "extensions.update" : "extensions.install")}
      </Button>
    </>
  ) : (
    <>
      <Button onClick={onClose}>{t("common.cancel")}</Button>
      {!importOnly && (
        <Button variant="primary" disabled={blocked} onClick={() => review(readPack(JSON.stringify(draft)))}>
          {t("extensions.preview")}
        </Button>
      )}
    </>
  );
  return (
    <Dialog
      open
      title={title}
      size="md"
      closable={!pending}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogBody>
        <FormStack>
          {preview ? (
            <>
              <p>{t("extensions.onlyText")}</p>
              {preview.from && (
                <Alert tone="neutral" icon="info">
                  {t("extensions.replace")}
                </Alert>
              )}
              <PackPreview pack={preview.pack} from={preview.from} />
            </>
          ) : (
            <>
              <p className="small muted">
                {t("extensions.limits", { packs: MAX_PACKS, actions: MAX_ACTIONS, kb: MAX_PACK_BYTES / 1024 })}
              </p>
              {action.kind !== "edit" && (
                <div className="ac-acts">
                  <Input
                    type="file"
                    hidden
                    ref={input}
                    accept=".json,application/json"
                    aria-label={t("extensions.import")}
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      event.currentTarget.value = "";
                      if (file && !blocked) void openFile(file);
                    }}
                  />
                  <Button
                    icon="upload"
                    size="sm"
                    onClick={() => input.current?.click()}
                    disabled={blocked}
                    loading={reading}
                  >
                    {t("extensions.import")}
                  </Button>
                  {!importOnly && <Download pack={example} example />}
                </div>
              )}
              {!importOnly && (
                <>
                  <Field label={t("extensions.name")}>
                    <Input
                      maxLength={64}
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    />
                  </Field>
                  {draft.actions.map((item, i) => {
                    const replace = (patch: Partial<typeof item>) =>
                      setDraft({ ...draft, actions: draft.actions.map((a) => (a === item ? { ...a, ...patch } : a)) });
                    return (
                      <div className="extension-editor" key={item.id}>
                        <Field
                          label={t("extensions.label")}
                          labelAside={
                            draft.actions.length > 1 && (
                              <Button
                                size="sm"
                                variant="ghost"
                                iconOnly
                                icon="trash"
                                aria-label={t("extensions.discard", { number: i + 1 })}
                                onClick={() => setDraft({ ...draft, actions: draft.actions.filter((a) => a !== item) })}
                              />
                            )
                          }
                        >
                          <Input
                            value={item.label}
                            maxLength={64}
                            onChange={(e) => replace({ label: e.target.value })}
                          />
                        </Field>
                        <Field label={t("extensions.text")}>
                          <Textarea
                            value={item.text}
                            rows={3}
                            maxLength={2000}
                            onChange={(e) => replace({ text: e.target.value })}
                          />
                        </Field>
                      </div>
                    );
                  })}
                  {draft.actions.length < MAX_ACTIONS && (
                    <div>
                      <Button
                        size="sm"
                        variant="ghost"
                        icon="plus"
                        onClick={() => setDraft({ ...draft, actions: [...draft.actions, newAction()] })}
                      >
                        {t("extensions.another")}
                      </Button>
                    </div>
                  )}
                </>
              )}
            </>
          )}
          {(problem || invalid) && <Alert>{problem ?? invalid}</Alert>}
        </FormStack>
      </DialogBody>
      <DialogFooter>{footer}</DialogFooter>
    </Dialog>
  );
}
