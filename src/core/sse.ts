import { GmiAbortError } from "../errors.js";

/** One dispatched Server-Sent Event. */
export interface ServerSentEvent {
  event: string | undefined;
  data: string;
  id: string | undefined;
  retry: number | undefined;
}

/**
 * Parses a `text/event-stream` body per the WHATWG EventSource rules.
 *
 * Handles UTF-8 sequences split across network chunks, `\n`, `\r\n`, and bare `\r` line
 * endings (including a `\r\n` pair split across chunks), comment/keepalive lines, and
 * multi-line `data:` fields. When the consumer stops early, the underlying reader is cancelled
 * so the connection is released.
 */
export async function* iterateSSE(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<ServerSentEvent, void, undefined> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let dataLines: string[] = [];
  let eventType: string | undefined;
  let lastEventId: string | undefined;
  let retry: number | undefined;
  let hasFields = false;
  let finished = false;

  const checkAborted = () => {
    if (signal?.aborted) throw new GmiAbortError(undefined, { cause: signal.reason });
  };

  const onAbort = () => {
    reader.cancel(signal?.reason).catch(() => undefined);
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const dispatch = (): ServerSentEvent | undefined => {
    if (!hasFields) return undefined;
    const event: ServerSentEvent = { event: eventType, data: dataLines.join("\n"), id: lastEventId, retry };
    dataLines = [];
    eventType = undefined;
    retry = undefined;
    hasFields = false;
    return event;
  };

  const processLine = (line: string): ServerSentEvent | undefined => {
    if (line === "") return dispatch();
    if (line.startsWith(":")) return undefined;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    switch (field) {
      case "data":
        dataLines.push(value);
        hasFields = true;
        break;
      case "event":
        eventType = value;
        hasFields = true;
        break;
      case "id":
        if (!value.includes("\0")) lastEventId = value;
        break;
      case "retry":
        if (/^\d+$/.test(value)) retry = Number(value);
        break;
      default:
        break;
    }
    return undefined;
  };

  function* drain(final: boolean): Generator<ServerSentEvent> {
    let start = 0;
    for (let i = 0; i < buffer.length; i++) {
      const char = buffer[i];
      if (char !== "\n" && char !== "\r") continue;
      // A trailing CR may be the first half of a CRLF pair that arrives in the next chunk.
      if (char === "\r" && i === buffer.length - 1 && !final) break;
      const line = buffer.slice(start, i);
      if (char === "\r" && buffer[i + 1] === "\n") i++;
      start = i + 1;
      const event = processLine(line);
      if (event) yield event;
    }
    buffer = buffer.slice(start);
  }

  try {
    while (true) {
      checkAborted();
      const { done, value } = await reader.read();
      checkAborted();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (const event of drain(false)) {
        checkAborted();
        yield event;
        checkAborted();
      }
    }
    checkAborted();
    buffer += decoder.decode();
    for (const event of drain(true)) {
      checkAborted();
      yield event;
      checkAborted();
    }
    if (buffer) {
      const event = processLine(buffer);
      buffer = "";
      if (event) {
        checkAborted();
        yield event;
        checkAborted();
      }
    }
    // Be lenient with servers that close without a trailing blank line.
    const pending = dispatch();
    if (pending) {
      checkAborted();
      yield pending;
      checkAborted();
    }
    checkAborted();
    finished = true;
  } catch (error) {
    if (signal?.aborted && !(error instanceof GmiAbortError)) {
      throw new GmiAbortError(undefined, { cause: error });
    }
    throw error;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (!finished) await reader.cancel().catch(() => undefined);
    try {
      reader.releaseLock();
    } catch {
      // Already released.
    }
  }
}
