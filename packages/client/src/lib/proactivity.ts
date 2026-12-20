import {
  type Browsing,
  byKey,
  categories,
  type InitiativeAction,
  type InitiativeEdit,
  type InitiativePanel,
  type InitiativePreferences,
  type InitiativeReply,
  initialPreferences,
  isTimeZone,
  localClock,
  preferencesSchema,
} from "@agenteschat/extensions/proactivity";
import { zonedInstant } from "@agenteschat/ui/recurrence";
import { focusManager, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useApi } from "../api/context";
import { ApiError } from "../api/http";
import { keys } from "../api/keys";
import { newClientId, useMe } from "../api/queries";
import { browserTimezone } from "./routines";

export * from "@agenteschat/extensions/proactivity";
export const panelPageSize = 25;
export type DeviceStore = { read: () => string | null; write: (id: string) => void };
export function thisDevice(store: DeviceStore) {
  const id = store.read() ?? newClientId();
  store.write(id);
  return store.read() === id ? id : null;
}

/** Only registered installations check their zone. A lost device cannot be replaced by a different browser. */
export function useInitiativeZone(orgId: string, store: DeviceStore) {
  const api = useApi(),
    qc = useQueryClient();
  useEffect(() => {
    let running = false,
      stopped = false,
      last = 0;
    const check = async () => {
      const id = store.read(),
        zone = browserTimezone();
      if (!id || !zone || running || stopped || !focusManager.isFocused()) return;
      running = true;
      try {
        const prefs = await api.orgs.teamWeek(orgId);
        const saved = prefs.personalClock;
        if (!saved || saved.device !== id || stopped || !prefs.personalInitiatives) return;
        if (saved.zone === zone && Date.now() - last < 6 * 3600000) return;
        await api.orgs.actInitiative(orgId, { op: "device", device: id, revision: saved.revision, zone });
        last = Date.now();
        await qc.invalidateQueries({ queryKey: keys.initiatives(orgId) });
      } catch {
        /* Last confirmed zone remains in force. */
      } finally {
        running = false;
      }
    };
    void check();
    const timer = setInterval(() => void check(), 15 * 60000);
    const unsubscribe = focusManager.subscribe((focused) => {
      if (focused) void check();
    });
    return () => {
      stopped = true;
      clearInterval(timer);
      unsubscribe();
    };
  }, [orgId, api, qc, store]);
}
export function wallTime(iso: string | null, zone: string) {
  if (!iso) return "";
  if (!iso.includes("T") || !iso.endsWith("Z")) return iso;
  const at = new Date(iso);
  if (!Number.isFinite(+at) || !isTimeZone(zone)) return iso;
  const parts = localClock(at, zone);
  return `${new Date(parts.date).toISOString().slice(0, 10)} ${parts.clock}`;
}
export function wallInstant(value: string, zone: string) {
  if (!/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d$/.test(value) || !isTimeZone(zone)) return null;
  const at = zonedInstant(value.slice(0, 10), value.slice(11), zone);
  if (!Number.isFinite(+at)) return null;
  const iso = at.toISOString();
  return wallTime(iso, zone) === value.replace("T", " ") ? iso : null;
}
export function removeLimits(p: InitiativePreferences): InitiativePreferences {
  return {
    ...p,
    daily: null,
    weekly: null,
    intervalHours: 0,
    categories: byKey(categories, (c) => ({ ...p.categories[c], max: null })),
  };
}
export function restoreDefaults(p: InitiativePreferences): InitiativePreferences {
  const {
    daily,
    weekly,
    intervalHours,
    quiet,
    windows,
    categories: limits,
    leadMinutes,
    toleranceMinutes,
  } = initialPreferences(p.zone);
  return {
    ...p,
    daily,
    weekly,
    intervalHours,
    quiet,
    windows,
    leadMinutes,
    toleranceMinutes,
    categories: byKey(categories, (c) => ({ ...limits[c], muted: p.categories[c].muted })),
  };
}

type Edit = { value: InitiativePreferences; revision: number };
export function useInitiatives(orgId: string, browse: Browsing = {}, enabled = true) {
  const api = useApi(),
    qc = useQueryClient(),
    me = useMe().data?.user.id;
  const root = keys.initiatives(orgId);
  const panel = useQuery({
    queryKey: [...root, me, browse],
    queryFn: () => api.orgs.initiativePanel(orgId, browse),
    enabled: enabled && !!me,
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: "always",
    refetchInterval: (q) => (q.state.data?.preferences.mode === "off" ? false : 60000),
  });
  const [edit, setEdit] = useState<Edit | null>(null);
  const [resume, setResume] = useState(false);
  const [notice, setNotice] = useState<"saved" | "conflict" | "failed" | "invalid" | null>(null);
  const data = panel.isError ? undefined : panel.data;
  const value = edit?.value ?? data?.preferences;
  const conflict = !!(edit && data && edit.revision !== data.revision);
  const update = (value: InitiativePreferences) => {
    setNotice(null);
    setEdit({ value, revision: edit?.revision ?? data?.revision ?? 0 });
  };
  const cancel = () => {
    setEdit(null);
    setNotice(null);
    setResume(false);
  };
  const save = useMutation({
    mutationFn: (input: InitiativeEdit | InitiativeAction): Promise<InitiativeReply> =>
      "op" in input ? api.orgs.actInitiative(orgId, input) : api.orgs.saveInitiatives(orgId, input),
    gcTime: 0,
    retry: false,
    onSuccess: async (_reply, input) => {
      if ("op" in input && input.op === "previewReminder") {
        setNotice(null);
        return;
      }
      if ("op" in input && input.op === "confirmReminder") {
        for (const queryKey of [keys.reminders(orgId), keys.calendar(orgId), keys.routines(orgId)])
          void qc.invalidateQueries({ queryKey });
      }
      if (!("op" in input) || input.op === "stop") cancel();
      setNotice("saved");
      await qc.invalidateQueries({ queryKey: root });
      await qc.invalidateQueries({ queryKey: keys.teamWeek(orgId) });
    },
    onError: async (e) => {
      const stale = e instanceof ApiError && e.status === 409;
      setNotice(stale ? "conflict" : "failed");
      if (stale) await qc.invalidateQueries({ queryKey: root });
    },
  });
  const destination = async (id: string, revision: number, target?: string) => {
    if (!me || !data?.room || conflict || edit) return null;
    try {
      const live = await api.orgs.initiativePanel(orgId, { item: id });
      if (
        live.revision === data.revision &&
        live.room === data.room &&
        (!target || live.consultants.some((c) => c.key === target)) &&
        live.items.some(
          (i) => i.id === id && i.revision === revision && i.canConsult && Date.parse(i.until) > Date.now(),
        )
      )
        return { user: me, room: data.room };
      setNotice("conflict");
      await qc.invalidateQueries({ queryKey: root });
    } catch {
      setNotice("failed");
    }
    return null;
  };
  const chosen = data?.analysisModels?.find(
    (m) => m.id === value?.analysisModel && m.binding === value.analysisBinding,
  );
  const valid =
    value &&
    preferencesSchema.safeParse(value).success &&
    (!value.ai ||
      value.mode === "off" ||
      !data?.analysisModels ||
      (!!chosen && (chosen.pricing === "known" || value.aiUnlimited || value.dailyCents === 0)));
  const submit = () => {
    if (!edit || !valid || conflict) {
      setNotice(conflict ? "conflict" : "invalid");
      return;
    }
    save.mutate({ preferences: edit.value, revision: edit.revision, resume });
  };
  return {
    destination,
    panel,
    data,
    value,
    update,
    submit,
    notice: conflict ? "conflict" : notice,
    act: (input: InitiativeAction) => save.mutate(input),
    save,
    valid,
    dirty: !!edit,
    cancel,
    resume,
    setResume,
    conflict,
  };
}
export type Controller = ReturnType<typeof useInitiatives>;
export function stampFor(panel: InitiativePanel, locale: string, iso: string | null) {
  return iso
    ? new Intl.DateTimeFormat(locale, {
        dateStyle: "short",
        timeStyle: "short",
        timeZone: panel.preferences.zone,
      }).format(new Date(iso))
    : "";
}
