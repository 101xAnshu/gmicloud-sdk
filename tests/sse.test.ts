import { describe, expect, test } from "bun:test";
import { GmiAbortError, iterateSSE, type ServerSentEvent } from "../src/index.js";
import { byteStream, bytesOf } from "./helpers.js";

async function collect(chunks: Array<string | Uint8Array>): Promise<ServerSentEvent[]> {
  const { stream } = byteStream(chunks);
  const events: ServerSentEvent[] = [];
  for await (const event of iterateSSE(stream)) events.push(event);
  return events;
}

describe("iterateSSE", () => {
  test("parses LF-delimited events", async () => {
    const events = await collect(["data: one\n\ndata: two\n\n"]);
    expect(events.map((e) => e.data)).toEqual(["one", "two"]);
  });

  test("parses CRLF and bare CR line endings", async () => {
    const events = await collect(["data: a\r\n\r\ndata: b\r\rdata: c\n\n"]);
    expect(events.map((e) => e.data)).toEqual(["a", "b", "c"]);
  });

  test("handles a CRLF pair split across chunks without producing an extra blank line", async () => {
    const events = await collect(["data: first\r", "\ndata: still-first\r\n", "\r", "\n", "data: second\n\n"]);
    expect(events.map((e) => e.data)).toEqual(["first\nstill-first", "second"]);
  });

  test("reassembles UTF-8 multi-byte characters split across chunks", async () => {
    const bytes = bytesOf('data: {"t":"héllo 世界 🚀"}\n\n');
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < bytes.length; i++) chunks.push(bytes.slice(i, i + 1));
    const events = await collect(chunks);
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0]!.data)).toEqual({ t: "héllo 世界 🚀" });
  });

  test("skips comments/keepalives and joins multi-line data", async () => {
    const events = await collect([": keepalive\n\n", ":ping\n", "event: message\nid: 7\ndata: line1\ndata:line2\n\n"]);
    expect(events).toEqual([{ event: "message", data: "line1\nline2", id: "7", retry: undefined }]);
  });

  test("dispatches a final event even without a trailing blank line", async () => {
    const events = await collect(["data: tail"]);
    expect(events.map((e) => e.data)).toEqual(["tail"]);
  });

  test("cancels the underlying stream when the consumer stops early", async () => {
    const { stream, state } = byteStream(["data: 1\n\n", "data: 2\n\n"], { hold: true });
    for await (const event of iterateSSE(stream)) {
      expect(event.data).toBe("1");
      break;
    }
    expect(state.cancelled).toBe(true);
  });

  test("rejects with GmiAbortError when the signal aborts during a pending read", async () => {
    const { stream, state } = byteStream(["data: 1\n\n"], { hold: true });
    const controller = new AbortController();
    const seen: string[] = [];
    const run = (async () => {
      for await (const event of iterateSSE(stream, controller.signal)) {
        seen.push(event.data);
        setTimeout(() => controller.abort(), 5);
      }
    })();
    await expect(run).rejects.toBeInstanceOf(GmiAbortError);
    expect(seen).toEqual(["1"]);
    expect(state.cancelled).toBe(true);
  });
});
