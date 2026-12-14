import type { Approval } from "@agenteschat/client";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, HoldButton, IconButton, TOUCH } from "@/ui";
import type { ButtonSize } from "@/ui/Button";
import { showActionSheet } from "../shared/PickerSheet";
import { approveAlwaysHint, approveAlwaysLabel, approveAlwaysOffered } from "./logic";
import { useWhenAsks } from "./when-asks";

/** One entry of a decision's ⋯: its words, what it does under them, the choice it changes as it is now. */
export interface DecisionEntry {
  label: string;
  sub?: string | undefined;
  value?: string | undefined;
  icon: "check" | "shield";
  onPress: () => void;
}

/**
 * What a request's ⋯ holds, as on the web's card: "Aprovar sempre" ("Aprovar sempre leituras", "Sempre nesta rotina")
 * where the request offers it and the person decides it, with what it covers and where to undo it under its name; and
 * "Mudar quando perguntar" with the agent's choice now, for who decides it and may set the agent's level.
 * `onAlways: null` leaves "Aprovar sempre" out (a row whose run's ⋯ holds it).
 */
export function useApprovalEntries(
  a: Approval | undefined,
  name: string,
  onAlways: (() => void) | null,
): DecisionEntry[] {
  const { t } = useTranslation();
  const when = useWhenAsks(a);
  if (a?.status !== "pending") return [];
  const entries: DecisionEntry[] = [];
  if (onAlways && a.canDecide && approveAlwaysOffered(a))
    entries.push({
      label: approveAlwaysLabel(t, a),
      sub: approveAlwaysHint(t, a, name || t("channel.unknownAgent")),
      icon: "check",
      onPress: onAlways,
    });
  if (when.shown)
    entries.push({ label: t("approvalsLevel.change"), value: when.value, icon: "shield", onPress: when.open });
  return entries;
}

/**
 * A request's decision, the same on every surface of the phone: Refuse, then Approve (held for a second when the risk
 * is high), then the ⋯ with the rest when there is any (`useApprovalEntries`). Side by side each is as wide as its words
 * and they share what is left; when they don't fit (a narrow phone, a long translation, a larger text) Approve and its
 * ⋯ go under Refuse, each line full width, so no label is ever cut.
 *
 * On a request card in the conversation (`tint`, its agent's color) it is the request cards' decision
 * (`RequestDecision`).
 */
export function ApprovalDecision({
  high,
  label,
  refuseLabel,
  onApprove,
  onRefuse,
  disabled = false,
  loading = false,
  size = "card",
  more = [],
  moreTitle = "",
  tint,
}: {
  high: boolean;
  /** Approve's words ("Hold to approve" when held). */
  label: string;
  refuseLabel: string;
  onApprove: () => void;
  onRefuse: () => void;
  disabled?: boolean;
  loading?: boolean;
  size?: ButtonSize;
  more?: DecisionEntry[];
  /** The ⋯ sheet's title: what the request does. */
  moreTitle?: string;
  /**
   * On a request card in the conversation, or its sheet: Approve's fill, its agent's color (`useAskTint`), in the cards'
   * order; at the cards' size unless `size` says otherwise (the sheet's: `md`).
   */
  tint?: string | undefined;
}) {
  const { t } = useTranslation();
  if (tint)
    return (
      <RequestDecision
        tint={tint}
        size={size === "card" ? "ask" : size}
        high={high}
        label={label}
        refuseLabel={refuseLabel}
        onApprove={onApprove}
        onRefuse={onRefuse}
        disabled={disabled}
        loading={loading}
        more={more}
        moreTitle={moreTitle}
      />
    );
  return (
    <View style={styles.row}>
      <View style={styles.cell}>
        <Button variant="secondary" size={size} wide label={refuseLabel} disabled={disabled} onPress={onRefuse} />
      </View>
      <View style={[styles.cell, styles.approve]}>
        <View style={styles.grow}>
          {high ? (
            <HoldButton size={size} label={label} disabled={disabled} onConfirm={onApprove} />
          ) : (
            <Button
              variant="primary"
              size={size}
              wide
              label={label}
              // Working on it: the spinner says so, without the dimmed look.
              disabled={disabled && !loading}
              loading={loading}
              onPress={onApprove}
            />
          )}
        </View>
        {more.length > 0 ? (
          <IconButton
            icon="more"
            small
            label={t("common.more")}
            disabled={disabled}
            onPress={() => showActionSheet(moreTitle, more)}
          />
        ) : null}
      </View>
    </View>
  );
}

/**
 * The decision on a request card in the conversation (`ApprovalDecision`'s `tint`), as `AskButtons`' `request` lays
 * one out: Approve first, a capsule in its agent's color (held when the risk is high), then Refuse as its words alone,
 * then the ⋯. Refuse and ⋯ move to the next line together at large text sizes. Each row centres the
 * shorter buttons against the menu's full touch target, including on Android.
 */
function RequestDecision({
  tint,
  size,
  high,
  label,
  refuseLabel,
  onApprove,
  onRefuse,
  disabled,
  loading,
  more,
  moreTitle,
}: {
  tint: string;
  size: ButtonSize;
  high: boolean;
  label: string;
  refuseLabel: string;
  onApprove: () => void;
  onRefuse: () => void;
  disabled: boolean;
  loading: boolean;
  more: DecisionEntry[];
  moreTitle: string;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.request}>
      <View style={styles.target}>
        {high ? (
          <HoldButton size={size} tint={tint} label={label} disabled={disabled} onConfirm={onApprove} />
        ) : (
          <Button
            variant="primary"
            size={size}
            tint={tint}
            label={label}
            // Working on it: the spinner says so, without the dimmed look.
            disabled={disabled && !loading}
            loading={loading}
            onPress={onApprove}
          />
        )}
      </View>
      <View style={styles.request}>
        <View style={styles.target}>
          <Button variant="ghost" size={size} muted label={refuseLabel} disabled={disabled} onPress={onRefuse} />
        </View>
        {more.length > 0 ? (
          <IconButton
            icon="more"
            small
            label={t("common.more")}
            disabled={disabled}
            onPress={() => showActionSheet(moreTitle, more)}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // Each cell starts at its words' width (flex-basis auto) and grows into what is left; past the row, the second wraps.
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, alignSelf: "stretch" },
  cell: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
  approve: { flexDirection: "row", alignItems: "center", gap: 8 },
  // A request card's: each at the width of its words, from the card's edge.
  request: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  // A button's extra tap area cannot extend past its parent.
  target: { minHeight: TOUCH, justifyContent: "center", maxWidth: "100%" },
  grow: { flexGrow: 1, flexShrink: 1 },
});
