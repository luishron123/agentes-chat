/** Published list prices in nano-USD per token (per character for TTS).
 * https://aistudio.google.com/docs/pricing#gemini-live-1
 * https://developers.openai.com/api/docs/models/gpt-realtime-2.1
 * https://elevenlabs.io/pricing/api
 * Final invoices can differ, for example for volume rates. */
export interface CallAudioUsage {
  inputTokens: number;
  outputTokens: number;
  costNanoUsd: number;
}

const count = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value < 10_000_000 ? value : 0;
export const elevenUsage = (text: string): CallAudioUsage => {
  const inputTokens = Array.from(text).length;
  return { inputTokens, outputTokens: 0, costNanoUsd: inputTokens * 40_000 };
};

type RealtimeBreakdown = { text_tokens?: number; audio_tokens?: number; image_tokens?: number };
export function realtimeUsage(usage: {
  input_tokens?: number;
  output_tokens?: number;
  input_token_details?: RealtimeBreakdown & { cached_tokens_details?: RealtimeBreakdown };
  output_token_details?: RealtimeBreakdown;
}): CallAudioUsage {
  const input = usage.input_token_details;
  const cache = input?.cached_tokens_details;
  const output = usage.output_token_details;
  const audio = count(input?.audio_tokens);
  const image = count(input?.image_tokens);
  const spoken = count(output?.audio_tokens);
  const inputTokens = count(usage.input_tokens) || audio + image + count(input?.text_tokens);
  const outputTokens = count(usage.output_tokens) || spoken + count(output?.text_tokens);
  const part = (n: number, c: unknown, price: number, read: number) =>
    n * price - Math.min(n, count(c)) * (price - read);
  const costNanoUsd =
    part(Math.max(0, inputTokens - audio - image), cache?.text_tokens, 4000, 400) +
    part(audio, cache?.audio_tokens, 32000, 400) +
    part(image, cache?.image_tokens, 5000, 500) +
    Math.max(0, outputTokens - spoken) * 24000 +
    spoken * 64000;
  return { inputTokens, outputTokens, costNanoUsd };
}

type Modalities = { modality: string; tokenCount: number }[];
export function geminiLiveUsage(usage: {
  promptTokenCount?: number;
  responseTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  promptTokensDetails?: Modalities;
  cacheTokensDetails?: Modalities;
  responseTokensDetails?: Modalities;
}): CallAudioUsage {
  const by = (list: Modalities | undefined, ...kinds: string[]) =>
    list?.reduce((s, d) => s + (kinds.includes(d.modality) ? count(d.tokenCount) : 0), 0) ?? 0;
  const input = usage.promptTokensDetails;
  const cache = usage.cacheTokensDetails;
  const output = usage.responseTokensDetails;
  const audio = by(input, "AUDIO");
  const image = by(input, "IMAGE", "VIDEO");
  const spoken = by(output, "AUDIO");
  const inputTokens = count(usage.promptTokenCount) || audio + image + by(input, "TEXT");
  const outputTokens =
    (count(usage.responseTokenCount ?? usage.candidatesTokenCount) || spoken + by(output, "TEXT")) +
    count(usage.thoughtsTokenCount);
  const part = (n: number, c: number, price: number) => n * price - Math.min(n, c) * price * 0.95;
  const costNanoUsd = Math.round(
    part(Math.max(0, inputTokens - audio - image), by(cache, "TEXT"), 750) +
      part(audio, by(cache, "AUDIO"), 3000) +
      part(image, by(cache, "IMAGE", "VIDEO"), 1000) +
      Math.max(0, outputTokens - spoken) * 4500 +
      spoken * 12000,
  );
  return { inputTokens, outputTokens, costNanoUsd };
}
