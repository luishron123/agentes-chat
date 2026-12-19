/** Optional verification of a single, already-authorized Realtime microphone utterance.
 * There is no chat context, screen, tool output, arbitrary file, configurable URL or retry. */
export const CALL_CAPTION_MODEL = "gpt-transcribe";
const endpoint = "https://api.openai.com/v1/audio/transcriptions";
const bytesPerSecond = 16_000 * 2;
export const captionEligible = (pcm: Uint8Array) =>
  pcm.byteLength >= 6000 && pcm.byteLength <= 5 * bytesPerSecond && pcm.byteLength % 2 === 0;

function wave(pcm: Uint8Array) {
  const size = pcm.byteLength;
  const wav = new Uint8Array(44 + size);
  const data = new DataView(wav.buffer);
  const label = (key: string, at: number) => wav.set(new TextEncoder().encode(key), at);
  label("RIFF", 0);
  data.setUint32(4, size + 36, true);
  label("WAVEfmt ", 8);
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, 1, true);
  data.setUint32(24, 16_000, true);
  data.setUint32(28, bytesPerSecond, true);
  data.setUint16(32, 2, true);
  data.setUint16(34, 16, true);
  label("data", 36);
  data.setUint32(40, size, true);
  wav.set(pcm, 44);
  return new Blob([wav], { type: "audio/wav" });
}

export async function transcribeCallCaption(
  key: string,
  pcm: Uint8Array,
  signal: AbortSignal,
  send: (url: string, options: RequestInit) => Promise<Response> = fetch,
) {
  if (!key || !captionEligible(pcm)) return;
  signal.throwIfAborted();
  const form = new FormData();
  form.set("model", CALL_CAPTION_MODEL);
  form.set("file", wave(pcm), "speech.wav");
  form.append("languages[]", "pt");
  form.set("prompt", "Conversa por voz em português brasileiro. Pode haver nomes e termos em outros idiomas.");
  const response = await send(endpoint, {
    method: "POST",
    body: form,
    headers: { Authorization: `Bearer ${key}` },
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(2500)]),
  });
  if (!response.ok) {
    await response.body?.cancel();
    return;
  }
  // $0.0045 per minute. A valid response is billable even if the text is unusable.
  const costNanoUsd = Math.ceil((4_500_000 * pcm.byteLength) / (60 * bytesPerSecond));
  const result = (await response.json().catch(() => null)) as {
    text?: unknown;
    languages?: { code?: string }[];
  } | null;
  const text = typeof result?.text === "string" ? result.text.trim().replace(/\s+/g, " ") : "";
  const pt = Array.isArray(result?.languages) && result.languages.some((l) => l?.code === "pt" || l?.code === "pt-BR");
  return { costNanoUsd, text: pt && text.length <= 200 && !signal.aborted ? text : "" };
}
