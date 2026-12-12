import { GmiClient, type GmiClientOptions } from "../src/index.js";

export interface RecordedCall {
  url: string;
  method: string;
  headers: Headers;
  /** Request body when it was a string (JSON calls). */
  body: string | undefined;
  rawBody: unknown;
  signal: AbortSignal | undefined;
}

export type Handler = (call: RecordedCall, index: number) => Response | Promise<Response>;

/**
 * A fetch double. With an array of handlers, call N uses handler N (the last one repeats).
 */
export function mockFetch(handlers: Handler | Handler[]) {
  const calls: RecordedCall[] = [];
  const fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const call: RecordedCall = {
      url: input,
      method: init.method ?? "GET",
      headers: new Headers(init.headers),
      body: typeof init.body === "string" ? init.body : undefined,
      rawBody: init.body,
      signal: init.signal ?? undefined,
    };
    calls.push(call);
    if (init.signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
    const index = calls.length - 1;
    const handler = Array.isArray(handlers) ? handlers[Math.min(index, handlers.length - 1)]! : handlers;
    return handler(call, index);
  };
  return { fetch, calls };
}

export function json(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "content-type": "application/json", ...init.headers },
  });
}

/** A fetch handler that never resolves until the request's signal aborts. */
export function hangUntilAbort(call: RecordedCall): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const fail = () => reject(new DOMException("The operation was aborted.", "AbortError"));
    if (call.signal?.aborted) fail();
    call.signal?.addEventListener("abort", fail, { once: true });
  });
}

export interface SseStreamState {
  cancelled: boolean;
}

/**
 * A byte stream that emits each chunk on its own read. With `hold`, it never closes after the
 * last chunk, so tests can observe cancellation.
 */
export function byteStream(chunks: Array<string | Uint8Array>, options: { hold?: boolean } = {}) {
  const state: SseStreamState = { cancelled: false };
  const encoder = new TextEncoder();
  let index = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        const chunk = chunks[index++]!;
        controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
        return;
      }
      if (options.hold) return new Promise<void>(() => {});
      controller.close();
      return;
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { stream, state };
}

export function sseResponse(chunks: Array<string | Uint8Array>, options: { hold?: boolean } = {}) {
  const { stream, state } = byteStream(chunks, options);
  const response = new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
  return { response, state };
}

export function sseData(value: unknown): string {
  return `data: ${typeof value === "string" ? value : JSON.stringify(value)}\n\n`;
}

export function chunk(delta: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return {
    id: "chatcmpl-1",
    object: "chat.completion.chunk",
    created: 1_700_000_000,
    model: "deepseek-ai/DeepSeek-V3-0324",
    choices: [{ index: 0, delta, finish_reason: null }],
    ...extra,
  };
}

export function makeClient(fetch: ReturnType<typeof mockFetch>["fetch"], options: GmiClientOptions = {}) {
  return new GmiClient({ apiKey: "test-key", fetch, retryInitialDelayMs: 1, retryMaxDelayMs: 5, ...options });
}

export function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}
