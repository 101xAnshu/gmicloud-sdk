import { describe, expect, test } from "bun:test";
import {
  ChatCompletionStream,
  GmiAbortError,
  GmiConfigError,
  GmiError,
  GmiStreamError,
  type ChatCompletion,
} from "../src/index.js";
import { bytesOf, chunk, json, makeClient, mockFetch, sseData, sseResponse } from "./helpers.js";

const MODEL = "deepseek-ai/DeepSeek-V3-0324";

const completion: ChatCompletion = {
  id: "chatcmpl-abc",
  object: "chat.completion",
  created: 1_700_000_000,
  model: MODEL,
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: "Hello!", reasoning_content: "The user greeted me." },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
};

describe("models.list", () => {
  test("GETs /models and returns the list", async () => {
    const { fetch, calls } = mockFetch(() =>
      json({ object: "list", data: [{ id: MODEL, object: "model", created: 1, owned_by: "deepseek" }] }),
    );
    const list = await makeClient(fetch).models.list();
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.url).toBe("https://api.gmi-serving.com/v1/models");
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer test-key");
    expect(list.data[0]!.id).toBe(MODEL);
  });
});

describe("chat.completions.create (non-streaming)", () => {
  test("POSTs JSON params and returns the completion with reasoning_content", async () => {
    const { fetch, calls } = mockFetch(() => json(completion));
    const result = await makeClient(fetch).chat.completions.create({
      model: MODEL,
      messages: [
        { role: "system", content: "Be brief." },
        {
          role: "user",
          content: [
            { type: "text", text: "Describe this" },
            { type: "image_url", image_url: { url: "https://example.com/cat.png" } },
          ],
        },
      ],
      max_tokens: 64,
      temperature: 0.2,
      top_k: 40,
      ignore_eos: false,
      context_length_exceeded_behavior: "truncate",
      response_format: { type: "json_object" },
      chat_template_kwargs: { enable_thinking: true },
    });
    const call = calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url).toBe("https://api.gmi-serving.com/v1/chat/completions");
    expect(call.headers.get("content-type")).toBe("application/json");
    const sent = JSON.parse(call.body!);
    expect(sent.model).toBe(MODEL);
    expect(sent.top_k).toBe(40);
    expect(sent.context_length_exceeded_behavior).toBe("truncate");
    expect(sent.chat_template_kwargs).toEqual({ enable_thinking: true });
    expect(sent.messages[1].content[1].image_url.url).toBe("https://example.com/cat.png");
    expect(result.choices[0]!.message.content).toBe("Hello!");
    expect(result.choices[0]!.message.reasoning_content).toBe("The user greeted me.");
    expect(result.usage?.total_tokens).toBe(7);
  });

  test("sends tools and returns tool_calls", async () => {
    const toolResponse: ChatCompletion = {
      ...completion,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: null,
            tool_calls: [{ id: "call_1", type: "function", function: { name: "get_weather", arguments: '{"city":"Paris"}' } }],
          },
          finish_reason: "tool_calls",
        },
      ],
    };
    const { fetch, calls } = mockFetch(() => json(toolResponse));
    const result = await makeClient(fetch).chat.completions.create({
      model: MODEL,
      messages: [{ role: "user", content: "Weather in Paris?" }],
      tools: [
        {
          type: "function",
          function: {
            name: "get_weather",
            description: "Current weather",
            parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
          },
        },
      ],
      tool_choice: "auto",
    });
    const sent = JSON.parse(calls[0]!.body!);
    expect(sent.tools[0].function.name).toBe("get_weather");
    expect(sent.tool_choice).toBe("auto");
    expect(result.choices[0]!.finish_reason).toBe("tool_calls");
    expect(JSON.parse(result.choices[0]!.message.tool_calls![0]!.function.arguments)).toEqual({ city: "Paris" });
  });

  test("validates required params before any network call", async () => {
    const { fetch, calls } = mockFetch(() => json(completion));
    const client = makeClient(fetch);
    await expect(client.chat.completions.create({ model: "", messages: [] })).rejects.toBeInstanceOf(GmiConfigError);
    await expect(
      client.chat.completions.create({ model: MODEL, messages: undefined as never }),
    ).rejects.toBeInstanceOf(GmiConfigError);
    expect(calls).toHaveLength(0);
  });
});

describe("chat.completions streaming", () => {
  test("create({ stream: true }) yields typed chunks and stops at [DONE]", async () => {
    const { response } = sseResponse([
      sseData(chunk({ role: "assistant", content: "" })),
      sseData(chunk({ content: "Hel" })),
      sseData(chunk({ content: "lo" })),
      sseData("[DONE]"),
      sseData(chunk({ content: "IGNORED AFTER DONE" })),
    ]);
    const { fetch, calls } = mockFetch(() => response);
    const stream = await makeClient(fetch).chat.completions.create({
      model: MODEL,
      messages: [{ role: "user", content: "hi" }],
      stream: true,
    });
    expect(stream).toBeInstanceOf(ChatCompletionStream);
    expect(calls[0]!.headers.get("accept")).toBe("text/event-stream");
    expect(JSON.parse(calls[0]!.body!).stream).toBe(true);
    const parts: string[] = [];
    for await (const c of stream) parts.push(c.choices[0]?.delta.content ?? "");
    expect(parts.join("")).toBe("Hello");
    expect(stream.completed).toBe(true);
  });

  test("handles frames split mid-line and mid-UTF-8, CRLF endings, and keepalive comments", async () => {
    const full =
      ": keepalive\r\n\r\n" +
      `data: ${JSON.stringify(chunk({ content: "Grüße " }))}\r\n\r\n` +
      `data: ${JSON.stringify(chunk({ content: "世界 🚀" }))}\n\n` +
      "data: [DONE]\n\n";
    const bytes = bytesOf(full);
    const pieces: Uint8Array[] = [];
    for (let i = 0; i < bytes.length; i += 7) pieces.push(bytes.slice(i, i + 7));
    const { response } = sseResponse(pieces);
    const { fetch } = mockFetch(() => response);
    const stream = await makeClient(fetch).chat.completions.stream({ model: MODEL, messages: [{ role: "user", content: "hi" }] });
    expect(await stream.finalText()).toBe("Grüße 世界 🚀");
  });

  test("finalCompletion() assembles content, reasoning, tool calls, finish_reason, and usage", async () => {
    const { response } = sseResponse([
      sseData(chunk({ role: "assistant", reasoning_content: "Think" })),
      sseData(chunk({ reasoning_content: "ing." })),
      sseData(chunk({ tool_calls: [{ index: 0, id: "call_9", type: "function", function: { name: "lookup", arguments: '{"q":' } }] })),
      sseData(chunk({ tool_calls: [{ index: 0, function: { arguments: '"gmi"}' } }] })),
      sseData(chunk({ content: "Done." })),
      sseData({ ...chunk({}), choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }),
      sseData({ ...chunk({}), choices: [], usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 } }),
      sseData("[DONE]"),
    ]);
    const { fetch } = mockFetch(() => response);
    const stream = await makeClient(fetch).chat.completions.stream({
      model: MODEL,
      messages: [{ role: "user", content: "hi" }],
      stream_options: { include_usage: true },
    });
    const final = await stream.finalCompletion();
    expect(final.id).toBe("chatcmpl-1");
    expect(final.object).toBe("chat.completion");
    expect(final.choices[0]!.message.content).toBe("Done.");
    expect(final.choices[0]!.message.reasoning_content).toBe("Thinking.");
    expect(final.choices[0]!.finish_reason).toBe("tool_calls");
    expect(final.choices[0]!.message.tool_calls).toEqual([
      { id: "call_9", type: "function", function: { name: "lookup", arguments: '{"q":"gmi"}' } },
    ]);
    expect(final.usage?.total_tokens).toBe(7);
    expect(await stream.finalUsage()).toEqual({ prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 });
    expect(await stream.finalReasoning()).toBe("Thinking.");
    expect((await stream.finalToolCalls())[0]!.function.name).toBe("lookup");
  });

  test("helpers still work after the caller iterated the whole stream", async () => {
    const { response } = sseResponse([sseData(chunk({ content: "ab" })), sseData(chunk({ content: "c" })), sseData("[DONE]")]);
    const { fetch } = mockFetch(() => response);
    const stream = await makeClient(fetch).chat.completions.stream({ model: MODEL, messages: [{ role: "user", content: "x" }] });
    for await (const _ of stream) {
      // consume
    }
    expect(await stream.finalText()).toBe("abc");
  });

  test("breaking out of for-await cancels the body and aborts the connection", async () => {
    const { response, state } = sseResponse([sseData(chunk({ content: "first" })), sseData(chunk({ content: "second" }))], {
      hold: true,
    });
    const { fetch, calls } = mockFetch(() => response);
    const stream = await makeClient(fetch).chat.completions.stream({ model: MODEL, messages: [{ role: "user", content: "x" }] });
    for await (const c of stream) {
      expect(c.choices[0]!.delta.content).toBe("first");
      break;
    }
    expect(state.cancelled).toBe(true);
    expect(calls[0]!.signal!.aborted).toBe(true);
    expect(stream.completed).toBe(false);
    expect(await stream.finalText()).toBe("first");
  });

  test("a stream can only be iterated once", async () => {
    const { response } = sseResponse([sseData("[DONE]")]);
    const { fetch } = mockFetch(() => response);
    const stream = await makeClient(fetch).chat.completions.stream({ model: MODEL, messages: [{ role: "user", content: "x" }] });
    await stream.finalCompletion();
    expect(() => stream[Symbol.asyncIterator]()).toThrow(GmiError);
  });

  test("stream.abort() mid-iteration rejects with GmiAbortError", async () => {
    const { response, state } = sseResponse([sseData(chunk({ content: "a" }))], { hold: true });
    const { fetch } = mockFetch(() => response);
    const stream = await makeClient(fetch).chat.completions.stream({ model: MODEL, messages: [{ role: "user", content: "x" }] });
    const run = (async () => {
      for await (const _ of stream) setTimeout(() => stream.abort(), 5);
    })();
    await expect(run).rejects.toBeInstanceOf(GmiAbortError);
    expect(state.cancelled).toBe(true);
  });

  test("the caller's AbortSignal cancels an in-flight stream", async () => {
    const { response } = sseResponse([sseData(chunk({ content: "a" }))], { hold: true });
    const { fetch } = mockFetch(() => response);
    const controller = new AbortController();
    const stream = await makeClient(fetch).chat.completions.stream(
      { model: MODEL, messages: [{ role: "user", content: "x" }] },
      { signal: controller.signal },
    );
    setTimeout(() => controller.abort(), 10);
    await expect(stream.finalText()).rejects.toBeInstanceOf(GmiAbortError);
  });

  test("surfaces in-band error payloads (even with choices) and non-object chunks as GmiStreamError", async () => {
    const errorStream = sseResponse([sseData(chunk({ content: "a" })), sseData({ error: { message: "model overloaded" } })]);
    const errorWithChoices = sseResponse([sseData({ error: "bad", choices: [] })]);
    const nullChunk = sseResponse(["data: null\n\n"]);
    const badStream = sseResponse(["data: {not json\n\n"]);
    const { fetch } = mockFetch([
      () => errorStream.response,
      () => errorWithChoices.response,
      () => nullChunk.response,
      () => badStream.response,
    ]);
    const client = makeClient(fetch);
    const params = { model: MODEL, messages: [{ role: "user" as const, content: "x" }] };
    await expect((await client.chat.completions.stream(params)).finalText()).rejects.toThrow(/model overloaded/);
    await expect((await client.chat.completions.stream(params)).finalText()).rejects.toBeInstanceOf(GmiStreamError);
    await expect((await client.chat.completions.stream(params)).finalText()).rejects.toBeInstanceOf(GmiStreamError);
    await expect((await client.chat.completions.stream(params)).finalText()).rejects.toBeInstanceOf(GmiStreamError);
  });

  test("aborting during the first buffered chunk rejects with GmiAbortError and leaves completed=false", async () => {
    const combined = `${sseData(chunk({ content: "a" }))}${sseData(chunk({ content: "b" }))}data: [DONE]\n\n`;
    const { response } = sseResponse([combined]);
    const { fetch } = mockFetch(() => response);
    const stream = await makeClient(fetch).chat.completions.stream({
      model: MODEL,
      messages: [{ role: "user", content: "x" }],
    });
    const seen: string[] = [];
    const run = (async () => {
      for await (const c of stream) {
        seen.push(c.choices[0]?.delta.content ?? "");
        stream.abort();
      }
    })();
    await expect(run).rejects.toBeInstanceOf(GmiAbortError);
    expect(seen).toEqual(["a"]);
    expect(stream.completed).toBe(false);
  });

  test("stream() enforces required model and messages at compile time", () => {
    const { fetch } = mockFetch(() => sseResponse(["data: [DONE]\n\n"]).response);
    const client = makeClient(fetch);
    const checkTypes = () => {
      // @ts-expect-error model and messages are required
      void client.chat.completions.stream({});
      // @ts-expect-error messages is required
      void client.chat.completions.stream({ model: MODEL });
      // @ts-expect-error model is required
      void client.chat.completions.stream({ messages: [{ role: "user", content: "hi" }] });
    };
    expect(typeof checkTypes).toBe("function");
  });
});
