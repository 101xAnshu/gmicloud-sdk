/**
 * Stream a chat completion token by token, then print reasoning and usage.
 *
 *   GMI_API_KEY=... bun examples/chat-stream.ts "Explain SSE in one paragraph"
 */
// In your project: import { GmiClient } from "gmicloud-sdk";
import { GmiClient } from "../src/index.js";

const client = new GmiClient();
const prompt = process.argv[2] ?? "Write a haiku about GPUs.";

const stream = await client.chat.completions.stream({
  model: process.env.GMI_MODEL ?? "deepseek-ai/DeepSeek-V3-0324",
  messages: [
    { role: "system", content: "You are concise." },
    { role: "user", content: prompt },
  ],
  max_tokens: 512,
  stream_options: { include_usage: true },
});

for await (const chunk of stream) {
  const delta = chunk.choices[0]?.delta;
  if (delta?.content) process.stdout.write(delta.content);
}
process.stdout.write("\n");

const reasoning = await stream.finalReasoning();
if (reasoning) console.log(`\n[reasoning: ${reasoning.length} chars]`);
console.log("usage:", await stream.finalUsage());
