import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

/**
 * The calls that ring this phone by themselves on Android (modules/push-faces `CallRings`, ADR 0298): the system's
 * notification sounds while the app is away, the app's own ring screen while it is in front, and the two tell each
 * other. Nothing on an iPhone, and in a build without it.
 */
interface CallRingNative {
  here(ringId: string): void;
  over(ringId: string): void;
  fullScreenHeld(): boolean;
  openFullScreenSettings(): void;
  theme?(preference: string): void;
  leaveLocked(): void;
  unlock(): void;
  addListener(event: "onOver", listener: (ring: RingEnded) => void): { remove(): void };
}

/** A ring a push or the lock screen ended. */
export interface RingEnded {
  ringId: string;
  callId: string;
  orgId: string;
}

const native = Platform.OS === "android" ? requireOptionalNativeModule<CallRingNative>("CallRing") : null;

/** The app's ring screen sounds from here on: the system's notification goes. It takes the ring back as the app leaves. */
export const ringIsHere = (ringId: string | undefined) => void (ringId && native?.here(ringId));

/** This ring is over on this phone, or was just answered or declined here: the system never rings for it again. */
export const ringIsOver = (ringId: string | undefined) => void (ringId && native?.over(ringId));

export function onRingOver(hear: (ring: RingEnded) => void): () => void {
  const sub = native?.addListener("onOver", hear);
  return () => sub?.remove();
}

/** Android withholds full screen from the app's calls (from Android 14): they come as a banner. */
export const fullScreenHeld = () => native?.fullScreenHeld() ?? false;
export const openFullScreenSettings = () => native?.openFullScreenSettings();

/** Light, dark or the system's: what rings with the app closed, and the call answered there, take the app's own choice. */
export const ringTheme = (preference: string) => native?.theme?.(preference);

/** The call over the lock screen (`LockedCall`) goes: over, or for the app itself once the person unlocks the phone. */
export const leaveLocked = () => native?.leaveLocked();
export const openUnlocked = () => native?.unlock();
