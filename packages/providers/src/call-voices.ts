/** Call engines stay separate from the chat catalog and from the speech-to-text engines for voice notes. */
export const CALL_AUDIO_MODELS = {
  gemini: "gemini-live-1",
  openai: "gpt-realtime-2.1",
  live: "gpt-live-1.2",
  elevenlabs: "eleven_v4_turbo",
} as const;
export const CALL_AUDIO_KEYS = ["gemini", "openai", "elevenlabs"] as const;
export const CALL_AUDIO_PROVIDERS = ["gemini", "openai", "live", "elevenlabs"] as const;
export const CALL_AUDIO_MODES = ["standard", ...CALL_AUDIO_PROVIDERS] as const;
export type CallAudioProvider = (typeof CALL_AUDIO_PROVIDERS)[number];
export type CallAudioMode = (typeof CALL_AUDIO_MODES)[number];

export type CallAudioKey = (typeof CALL_AUDIO_KEYS)[number];
export const callAudioKey = (provider: CallAudioProvider): CallAudioKey => (provider === "live" ? "openai" : provider);

export const LIVE_TIMINGS = ["low", "medium", "high"] as const;
export const LIVE_MINUTES = [5, 15, 30, 60] as const;
export type LivePreferences = { eagerness: (typeof LIVE_TIMINGS)[number]; minutes: (typeof LIVE_MINUTES)[number] };
export const LIVE_DEFAULTS: LivePreferences = { eagerness: "low", minutes: 15 };

/** Relative to each agent's normal call voice. Voice notes have their own player. */
export const CALL_SPEECH_SPEEDS = [0.9, 1, 1.1, 1.2, 1.3, 1.5] as const;
export type CallSpeechSpeed = (typeof CALL_SPEECH_SPEEDS)[number];
export const isCallSpeechSpeed = (value: unknown): value is CallSpeechSpeed =>
  CALL_SPEECH_SPEEDS.some((speed) => speed === value);

/** A small preset list, first entry is the default. ElevenLabs voices belong to the connected account. */
export const LIVE_VOICES: Record<Exclude<CallAudioProvider, "elevenlabs">, readonly string[]> = {
  gemini: [
    "Kore",
    "Puck",
    "Aoede",
    "Charon",
    "Leda",
    "Fenrir",
    "Zephyr",
    "Orus",
    "Callirrhoe",
    "Autonoe",
    "Enceladus",
    "Iapetus",
    "Umbriel",
    "Algieba",
    "Despina",
    "Erinome",
    "Algenib",
    "Rasalgethi",
    "Laomedeia",
    "Achernar",
    "Alnilam",
    "Schedar",
    "Gacrux",
    "Pulcherrima",
    "Achird",
    "Zubenelgenubi",
    "Vindemiatrix",
    "Sadachbia",
    "Sadaltager",
    "Sulafat",
  ],
  live: ["bossa", "tempo", "marin"],
  openai: ["marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse"],
};

export const isCallVoice = (provider: CallAudioProvider, id: string) =>
  provider === "elevenlabs"
    ? /^[a-zA-Z0-9]{10,32}$/.test(id) && !/^(?:sk|AIza)/.test(id)
    : LIVE_VOICES[provider].includes(id);
