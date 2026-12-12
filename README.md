# gmicloud-sdk

A zero-dependency, strictly typed TypeScript SDK for [GMI Cloud](https://www.gmicloud.ai/). It covers both GMI REST surfaces:

- **Inference API** (`https://api.gmi-serving.com/v1`): OpenAI-compatible chat completions with streaming, tool calls, and `reasoning_content`.
- **Request Queue media API** (`https://console.gmicloud.ai/api/v1/ie/requestqueue/apikey`): video, image, and audio generation, job polling, and file uploads.

It uses only Web Standard APIs (`fetch`, `ReadableStream`, `AbortSignal`, `TextDecoder`), so it runs on Bun, Node.js 18+, Deno, Cloudflare Workers, Vercel Edge, and other edge runtimes. It ships as ESM and CommonJS with type declarations.

## Install

```bash
bun add gmicloud-sdk
# or
npm install gmicloud-sdk
```

## Quick start

```ts
import { GmiClient } from "gmicloud-sdk";

const client = new GmiClient(); // reads GMI_API_KEY from the environment

const completion = await client.chat.completions.create({
  model: "deepseek-ai/DeepSeek-V3-0324",
  messages: [{ role: "user", content: "Say hello in three languages." }],
  max_tokens: 128,
});
console.log(completion.choices[0]?.message.content);
```

CommonJS works too:

```js
const { GmiClient } = require("gmicloud-sdk");
```

## Configuration

```ts
const client = new GmiClient({
  apiKey: "...",               // default: GMI_API_KEY, then GMICLOUD_API_KEY
  organizationId: "...",       // sent as X-Organization-ID; default: GMI_ORG_ID
  baseUrl: "https://api.gmi-serving.com/v1",
  mediaBaseUrl: "https://console.gmicloud.ai/api/v1/ie/requestqueue/apikey",
  timeoutMs: 60_000,           // per HTTP attempt; 0 disables
  maxRetries: 2,               // transient failures only, see "Retries"
  retryInitialDelayMs: 500,
  retryMaxDelayMs: 8_000,
  fetch: customFetch,          // default: globalThis.fetch
  defaultHeaders: { "X-Trace": "..." },
});
```

Environment variables are read only where they exist (`process.env` in Node and Bun, `Deno.env` in Deno). In browsers and edge runtimes, pass `apiKey` explicitly. If no key is found, the constructor throws `GmiConfigError`.

`createGmiClient(options)` is a functional alias for `new GmiClient(options)`.

Every method takes an optional last argument of per-call `RequestOptions`: `{ signal, timeoutMs, maxRetries, headers }`.

> Keep your API key on the server. Do not ship it in browser bundles.

## Chat completions

### Non-streaming

```ts
const completion = await client.chat.completions.create({
  model: "deepseek-ai/DeepSeek-V3-0324", // any ID from client.models.list()
  messages: [
    { role: "system", content: "Be concise." },
    {
      role: "user",
      content: [
        { type: "text", text: "What is in this image?" },
        { type: "image_url", image_url: { url: "https://example.com/cat.png" } },
      ],
    },
  ],
  max_tokens: 512,
  temperature: 0.6,
  top_k: 40,
  response_format: { type: "json_object" },
  context_length_exceeded_behavior: "truncate",
});

const message = completion.choices[0]?.message;
console.log(message?.reasoning_content); // reasoning models only
console.log(message?.content);
console.log(completion.usage);
```

Parameters that are specific to a model (for example `chat_template_kwargs`) can be added to the params object and are sent unchanged.

### Streaming

`create({ ..., stream: true })` and `stream({ ... })` both resolve to a `ChatCompletionStream`, which is an `AsyncIterable<ChatCompletionChunk>`:

```ts
const stream = await client.chat.completions.stream({
  model: "deepseek-ai/DeepSeek-V3-0324",
  messages: [{ role: "user", content: "Tell me a short story." }],
  stream_options: { include_usage: true },
});

for await (const chunk of stream) {
  process.stdout.write(chunk.choices[0]?.delta.content ?? "");
}

const usage = await stream.finalUsage();
```

If you only need the result, skip the loop:

```ts
const text = await stream.finalText();
// also: finalCompletion(), finalMessage(), finalReasoning(), finalToolCalls(), finalUsage()
```

Stream behavior:

- The SSE parser handles UTF-8 characters split across network chunks, `\n` / `\r\n` / `\r` line endings, keepalive comments, and `data: [DONE]`.
- Breaking out of `for await` cancels the response body and closes the connection. The `final*()` helpers then return what was received before the break.
- `stream.abort()` or the call's `signal` cancels the stream; the loop rejects with `GmiAbortError`.
- An in-band error event or malformed chunk rejects with `GmiStreamError`.
- A stream can be iterated once.
- For streaming calls, `timeoutMs` covers the wait for response headers. A long generation is not cut off by it; use `signal` to bound the whole stream.

### Tool calls

```ts
const completion = await client.chat.completions.create({
  model: "deepseek-ai/DeepSeek-V3-0324",
  messages: [{ role: "user", content: "What's the weather in Paris?" }],
  tools: [
    {
      type: "function",
      function: {
        name: "get_weather",
        parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
      },
    },
  ],
  tool_choice: "auto",
});

for (const call of completion.choices[0]?.message.tool_calls ?? []) {
  console.log(call.function.name, JSON.parse(call.function.arguments));
}
```

When streaming, `await stream.finalToolCalls()` returns the tool calls with their argument fragments joined.

### Models

```ts
const { data } = await client.models.list();
console.log(data.map((m) => m.id));
```

## Media generation (Request Queue API)

### Modality shortcuts

`client.video.generate`, `client.image.generate`, and `client.audio.speak` take the model ID plus payload fields in one flat object. They submit the request, wait for it to finish, and return a `MediaGenerationResult`:

```ts
import type { SeedanceVideoPayload } from "gmicloud-sdk";

const video = await client.video.generate<SeedanceVideoPayload>(
  { model: "seedance-2-0-260128", prompt: "A lighthouse in a storm, cinematic" },
  { timeoutMs: 15 * 60_000, onUpdate: (r) => console.log(r.status) },
);
console.log(video.url, video.urls, video.requestId);

const image = await client.image.generate({ model: "gemini-3.1-flash-image", prompt: "A red fox, watercolor" });

const speech = await client.audio.speak({ model: "inworld-tts-2", text: "Hello!", voice_id: "Dennis" });
console.log(speech.url);
```

Payload fields differ between models and change over time. The exported payload types (`SeedanceVideoPayload`, `KlingVideoPayload`, `VeoVideoPayload`, `WanVideoPayload`, `GeminiImagePayload`, `InworldSpeechPayload`, `MiniMaxSpeechPayload`) type the fields shown in GMI's docs and accept any other field. Any model ID string is accepted. Use `client.media.models.get(modelId)` to see a model's exact parameters:

```ts
const detail = await client.media.models.get("Veo3");
console.log(detail.parameters);
```

### Requests, polling, and results

```ts
// Submit only
const request = await client.media.requests.create({
  model: "Veo3",
  payload: { prompt: "An eagle over mountains at sunset", durationSeconds: "8", aspectRatio: "16:9" },
});

// Check once (never throws on a failed status)
const current = await client.media.requests.get(request.request_id);

// Poll until done
const done = await client.media.requests.wait(request.request_id, {
  pollIntervalMs: 2_000,    // default 2000
  backoffFactor: 1.5,       // default 1.5; use 1 for a fixed interval
  maxPollIntervalMs: 10_000, // default 10000
  timeoutMs: 300_000,       // default 300000; 0 waits forever
  signal: controller.signal,
  onUpdate: (r) => console.log(r.status),
});

// Submit and wait in one call
const result = await client.media.requests.run({ model: "inworld-tts-2", payload: { text: "Hi" } });

// List requests, optionally by model
const history = await client.media.requests.list({ model_id: "Veo3" });
```

Status handling:

| Status | Meaning | `wait` / `run` |
| - | - | - |
| `queued`, `dispatched`, `processing` | In flight | keep polling |
| `success`, `finished` | Done | resolve with the request |
| `failed`, `cancelled` | Done, unsuccessful | reject with `GmiJobFailedError` |

Some models (for example `inworld-tts-2` and some image models) finish inside `POST /requests`. `run` returns those results immediately without polling. Async models such as Seedance, WAN, Kling, and Veo are polled.

`wait` rejects with `GmiTimeoutError` when `timeoutMs` runs out and with `GmiAbortError` when `signal` aborts. The job keeps running on GMI's side, so you can call `wait` or `get` again later with the same ID.

### Extracting artifact URLs

```ts
import { extractMediaUrls } from "gmicloud-sdk";

extractMediaUrls(result.outcome);                            // video_url, audio_url, image_url, media_urls[].url, media[].url
extractMediaUrls(result.outcome, { includeThumbnail: true }); // also thumbnail_image_url
```

URLs are returned in a stable order without duplicates. A `null` or missing outcome returns `[]`.

### Uploading files

`client.media.upload` runs GMI's two-step upload. It gets a pre-signed URL from `POST /upload-url`, then `PUT`s the bytes to it with the matching `Content-Type`. It returns a stable public URL to use in payloads:

```ts
import { readFile } from "node:fs/promises";

const upload = await client.media.upload(await readFile("./character.png"), "png");
console.log(upload.publicUrl);

await client.video.generate({
  model: "seedance-2-0-260128",
  prompt: "The character waves",
  reference_images: [upload.publicUrl],
});
```

- Accepted data: `Uint8Array` (including Node's `Buffer`), `ArrayBuffer`, or `Blob`.
- Accepted types: `jpeg`, `jpg`, `png` (images), `mp4` (video), `mp3`, `wav` (audio). `inferUploadFileType("clip.MP4")` derives the type from a filename.
- The `PUT` to the pre-signed storage URL never carries your GMI API key, organization ID, or custom headers.
- The `PUT` timeout defaults to 5 minutes; pass `{ timeoutMs }` for very large files.
- `client.media.getUploadUrl(fileType)` returns the raw `{ upload_url, public_url }` if you want to upload yourself.

## Errors

All errors extend `GmiError`:

| Class | When |
| - | - |
| `GmiConfigError` | Invalid options, such as a missing API key or unsupported upload type |
| `GmiApiError` | Non-2xx response. Fields: `status`, `code`, `requestId`, `body`, `headers`, `retryAfterMs` |
| `GmiAuthError` | 401 or 403 (subclass of `GmiApiError`) |
| `GmiRateLimitError` | 429 (subclass of `GmiApiError`) |
| `GmiConnectionError` | Network failure with no HTTP response |
| `GmiTimeoutError` | A request attempt or a `wait` budget ran out. Field: `timeoutMs` |
| `GmiAbortError` | The caller's `AbortSignal` fired, or `stream.abort()` was called |
| `GmiStreamError` | Malformed SSE data or an in-band stream error |
| `GmiJobFailedError` | A media request ended `failed` or `cancelled`. Fields: `request`, `requestId`, `status` |

```ts
import { GmiApiError, GmiJobFailedError, GmiRateLimitError } from "gmicloud-sdk";

try {
  await client.video.generate({ model: "Veo3", prompt: "..." });
} catch (error) {
  if (error instanceof GmiJobFailedError) console.error(error.request.error);
  else if (error instanceof GmiRateLimitError) console.error("retry after", error.retryAfterMs);
  else if (error instanceof GmiApiError) console.error(error.status, error.body);
  else throw error;
}
```

## Retries and timeouts

- Retried: HTTP `408`, `429`, `500`, `502`, `503`, `504`, connection errors, and attempt timeouts. Other `4xx` errors are never retried, for any method.
- Backoff is exponential (500 ms, 1 s, 2 s, ... up to 8 s) with up to 25% jitter.
- `Retry-After` (seconds or HTTP-date) and `retry-after-ms` are honored. If the server asks for more than 60 seconds, the SDK throws instead of waiting; the hint is on `error.retryAfterMs`.
- `maxRetries` defaults to `2`. Set it per client or per call (`{ maxRetries: 0 }`).
- `timeoutMs` (default 60 s) applies to each attempt.
- An `AbortSignal` stops the in-flight request and any pending backoff sleep at once.

To avoid accidentally duplicating paid media jobs on a dropped connection or timeout, `media.requests.create` (and the create step inside `run` / `generate` / `speak`) defaults to `maxRetries: 0`, while polling `GET /requests/{id}` still retries automatically. Pass `{ maxRetries: 2 }` (or `requestOptions: { maxRetries: 2 }`) to opt into retrying media submissions.

## Runtime support

| Runtime | Status |
| - | - |
| Bun 1.x | Supported |
| Node.js 18+ | Supported (ESM and CommonJS) |
| Deno | Supported (`npm:gmicloud-sdk`) |
| Cloudflare Workers, Vercel Edge, other edge runtimes | Supported; pass `apiKey` explicitly |

## Development

```bash
bun install
bun run typecheck   # strict type check of src, tests, scripts, and examples
bun test            # unit tests with a mocked fetch; no network calls
bun run build       # dual ESM + CJS + .d.ts into dist/
GMI_API_KEY=... bun run smoke           # optional live checks (a few tokens)
GMI_API_KEY=... bun run smoke --media   # plus one short TTS request
```

Runnable examples are in [`examples/`](./examples): `chat-stream.ts`, `video-generation.ts`, and `tts-and-upload.ts`.

## License

[MIT](./LICENSE) © Anshu
