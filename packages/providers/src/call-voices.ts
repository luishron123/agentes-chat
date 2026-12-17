/** Call engines stay separate from the chat catalog and from the speech-to-text engines for voice notes. */
export const CALL_AUDIO_MODELS = {
  gemini: "gemini-live-1",
  openai: "gpt-realtime-2.1",
  elevenlabs: "eleven_v4_turbo",
} as const;
export const CALL_AUDIO_PROVIDERS = ["gemini", "openai", "elevenlabs"] as const;
export const CALL_AUDIO_MODES = ["standard", ...CALL_AUDIO_PROVIDERS] as const;
export type CallAudioProvider = (typeof CALL_AUDIO_PROVIDERS)[number];
export type CallAudioMode = (typeof CALL_AUDIO_MODES)[number];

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
  openai: ["marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse"],
};

export const isCallVoice = (provider: CallAudioProvider, id: string) =>
  provider === "elevenlabs"
    ? /^[a-zA-Z0-9]{10,32}$/.test(id) && !/^(?:sk|AIza)/.test(id)
    : LIVE_VOICES[provider].includes(id);
