/**
 * Opt-in live smoke test against the real GMI Cloud APIs.
 *
 *   GMI_API_KEY=... bun run smoke            # LLM + media catalog checks (a few tokens)
 *   GMI_API_KEY=... bun run smoke --media    # also runs one short TTS request (billed)
 *
 * Optional: GMI_ORG_ID, GMI_SMOKE_MODEL (chat model to use), GMI_SMOKE_TTS_MODEL.
 * Exits 0 and does nothing when GMI_API_KEY / GMICLOUD_API_KEY is unset.
 */
import { GmiClient, GmiError, type Model } from "../src/index.js";

const apiKey = process.env.GMI_API_KEY ?? process.env.GMICLOUD_API_KEY;
if (!apiKey) {
  console.log("[smoke] GMI_API_KEY is not set; skipping live smoke test.");
  process.exit(0);
}

const runMedia = process.argv.includes("--media");
const client = new GmiClient({ apiKey, maxRetries: 1, timeoutMs: 60_000 });
const results: Array<{ name: string; ok: boolean; detail: string }> = [];

async function step(name: string, fn: () => Promise<string>): Promise<void> {
  const started = performance.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail });
    console.log(`  ok   ${name} (${Math.round(performance.now() - started)}ms) ${detail}`);
  } catch (error) {
    const detail = error instanceof GmiError ? `${error.name}: ${error.message}` : String(error);
    results.push({ name, ok: false, detail });
    console.log(`  FAIL ${name} (${Math.round(performance.now() - started)}ms) ${detail}`);
  }
}

function pickChatModel(models: Model[]): string | undefined {
  const preferred = process.env.GMI_SMOKE_MODEL;
  if (preferred) return preferred;
  const ids = models.map((m) => m.id);
  if (ids.includes("deepseek-ai/DeepSeek-V3-0324")) return "deepseek-ai/DeepSeek-V3-0324";
  return ids.find((id) => !/ultrafast|embed|rerank|whisper|tts/i.test(id));
}

console.log("[smoke] GMI Cloud live checks");
let chatModel: string | undefined;

await step("models.list", async () => {
  const list = await client.models.list();
  chatModel = pickChatModel(list.data);
  return `${list.data.length} models; using ${chatModel ?? "none"}`;
});

if (!chatModel) {
  console.log("  skip chat.completions (no suitable non-excluded chat model found; set GMI_SMOKE_MODEL)");
} else {
  const model = chatModel;
  await step("chat.completions.create", async () => {
    const completion = await client.chat.completions.create({
      model,
      messages: [{ role: "user", content: "Reply with exactly: pong" }],
      max_tokens: 16,
      temperature: 0,
    });
    const text = completion.choices[0]?.message.content ?? "";
    if (!text.trim()) throw new Error("empty completion");
    return `"${text.trim().slice(0, 40)}" usage=${completion.usage?.total_tokens ?? "?"}`;
  });

  await step("chat.completions.stream", async () => {
    const stream = await client.chat.completions.stream({
      model,
      messages: [{ role: "user", content: "Count from 1 to 5, separated by spaces." }],
      max_tokens: 32,
      temperature: 0,
      stream_options: { include_usage: true },
    });
    let chunks = 0;
    for await (const _chunk of stream) chunks++;
    const text = await stream.finalText();
    if (!text.trim()) throw new Error("empty streamed text");
    const usage = await stream.finalUsage();
    return `${chunks} chunks, "${text.trim().slice(0, 40)}" usage=${usage?.total_tokens ?? "n/a"}`;
  });
}

let mediaModels: string[] = [];
await step("media.models.list", async () => {
  mediaModels = (await client.media.models.list()).model_ids;
  return `${mediaModels.length} media models`;
});

if (runMedia) {
  const ttsModel =
    process.env.GMI_SMOKE_TTS_MODEL ?? ["inworld-tts-2", "inworld-tts-1.5-max"].find((id) => mediaModels.includes(id));
  if (!ttsModel) {
    console.log("  skip audio.speak (no known TTS model in the media catalog; set GMI_SMOKE_TTS_MODEL)");
  } else {
    await step(`audio.speak (${ttsModel})`, async () => {
      const result = await client.audio.speak(
        { model: ttsModel, text: "GMI smoke test.", voice_id: "Dennis" },
        { timeoutMs: 120_000 },
      );
      if (!result.url) throw new Error(`no artifact URL in outcome: ${JSON.stringify(result.outcome)}`);
      return `${result.status} ${result.url.slice(0, 80)}`;
    });
  }
} else {
  console.log("  skip media generation (pass --media to run a short TTS request)");
}

const failed = results.filter((r) => !r.ok);
console.log(`[smoke] ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
