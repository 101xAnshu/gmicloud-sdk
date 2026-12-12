import { GmiAbortError, GmiError, GmiStreamError } from "../errors.js";
import { iterateSSE } from "../core/sse.js";
import type {
  ChatCompletion,
  ChatCompletionChunk,
  ChatCompletionFinishReason,
  ChatCompletionMessage,
  ChatCompletionMessageToolCall,
  CompletionUsage,
} from "../types/chat.js";

interface ChoiceState {
  index: number;
  content: string | null;
  reasoning: string | null;
  refusal: string | null;
  finishReason: ChatCompletionFinishReason | null;
  toolCalls: Map<number, ChatCompletionMessageToolCall>;
}

/** Folds streamed `ChatCompletionChunk`s into a single `ChatCompletion`. */
export class ChatCompletionAccumulator {
  #id = "";
  #model = "";
  #created = 0;
  #systemFingerprint: string | null | undefined;
  #usage: CompletionUsage | null | undefined;
  #choices = new Map<number, ChoiceState>();

  add(chunk: ChatCompletionChunk): void {
    if (chunk.id && !this.#id) this.#id = chunk.id;
    if (chunk.model && !this.#model) this.#model = chunk.model;
    if (chunk.created && !this.#created) this.#created = chunk.created;
    if (chunk.system_fingerprint !== undefined) this.#systemFingerprint = chunk.system_fingerprint;
    if (chunk.usage) this.#usage = chunk.usage;

    for (const choice of chunk.choices ?? []) {
      const index = choice.index ?? 0;
      let state = this.#choices.get(index);
      if (!state) {
        state = { index, content: null, reasoning: null, refusal: null, finishReason: null, toolCalls: new Map() };
        this.#choices.set(index, state);
      }
      const delta = choice.delta ?? {};
      if (typeof delta.content === "string") state.content = (state.content ?? "") + delta.content;
      if (typeof delta.reasoning_content === "string") state.reasoning = (state.reasoning ?? "") + delta.reasoning_content;
      if (typeof delta.refusal === "string") state.refusal = (state.refusal ?? "") + delta.refusal;
      for (const call of delta.tool_calls ?? []) {
        const callIndex = call.index ?? state.toolCalls.size;
        let existing = state.toolCalls.get(callIndex);
        if (!existing) {
          existing = { id: "", type: "function", function: { name: "", arguments: "" } };
          state.toolCalls.set(callIndex, existing);
        }
        if (call.id) existing.id = call.id;
        if (call.function?.name) existing.function.name = call.function.name;
        if (call.function?.arguments) existing.function.arguments += call.function.arguments;
      }
      if (choice.finish_reason) state.finishReason = choice.finish_reason;
    }
  }

  get usage(): CompletionUsage | undefined {
    return this.#usage ?? undefined;
  }

  toCompletion(): ChatCompletion {
    const choices = [...this.#choices.values()]
      .sort((a, b) => a.index - b.index)
      .map((state) => {
        const message: ChatCompletionMessage = { role: "assistant", content: state.content };
        if (state.reasoning !== null) message.reasoning_content = state.reasoning;
        if (state.refusal !== null) message.refusal = state.refusal;
        if (state.toolCalls.size > 0) {
          message.tool_calls = [...state.toolCalls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call);
        }
        return { index: state.index, message, finish_reason: state.finishReason };
      });
    const completion: ChatCompletion = {
      id: this.#id,
      object: "chat.completion",
      created: this.#created,
      model: this.#model,
      choices,
    };
    if (this.#usage) completion.usage = this.#usage;
    if (this.#systemFingerprint !== undefined) completion.system_fingerprint = this.#systemFingerprint;
    return completion;
  }
}

/**
 * A live chat completion stream. Iterate it with `for await`, or call one of the `final*()`
 * helpers to consume it and get the assembled result. It can be iterated only once.
 *
 * Breaking out of `for await` early cancels the HTTP response body and frees the connection.
 */
export class ChatCompletionStream implements AsyncIterable<ChatCompletionChunk> {
  /** The underlying HTTP response (status and headers are available immediately). */
  readonly response: Response;
  /** Aborting this controller cancels the stream. */
  readonly controller: AbortController;

  #release: () => void;
  #accumulator = new ChatCompletionAccumulator();
  #started = false;
  #finished = false;
  #completed = false;

  constructor(response: Response, controller: AbortController, release: () => void = () => {}) {
    this.response = response;
    this.controller = controller;
    this.#release = release;
  }

  /** `true` once the server sent `[DONE]` or closed the stream normally. */
  get completed(): boolean {
    return this.#completed;
  }

  [Symbol.asyncIterator](): AsyncIterator<ChatCompletionChunk> {
    if (this.#started) {
      throw new GmiError("This ChatCompletionStream has already been consumed; a stream can be iterated only once.");
    }
    this.#started = true;
    return this.#iterate();
  }

  async *#iterate(): AsyncGenerator<ChatCompletionChunk, void, undefined> {
    const body = this.response.body;
    try {
      if (!body) throw new GmiStreamError("The streaming response has no body.");
      const assertNotAborted = () => {
        if (this.controller.signal.aborted) {
          throw new GmiAbortError("The chat completion stream was aborted.", { cause: this.controller.signal.reason });
        }
      };
      for await (const event of iterateSSE(body, this.controller.signal)) {
        assertNotAborted();
        const data = event.data;
        if (!data.trim()) continue;
        if (data.trim() === "[DONE]") {
          assertNotAborted();
          this.#completed = true;
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(data);
        } catch (cause) {
          throw new GmiStreamError(`Could not parse stream chunk as JSON: ${data.slice(0, 200)}`, { cause, body: data });
        }
        if (event.event === "error" || isErrorPayload(parsed)) {
          throw new GmiStreamError(`The server reported an error mid-stream: ${describeError(parsed)}`, { body: parsed });
        }
        if (!isPlainObject(parsed)) {
          throw new GmiStreamError("Stream chunk must be a JSON object.", { body: parsed });
        }
        if ("choices" in parsed && parsed.choices !== undefined && !Array.isArray(parsed.choices)) {
          throw new GmiStreamError("Stream chunk `choices` must be an array.", { body: parsed });
        }
        const chunk = parsed as ChatCompletionChunk;
        this.#accumulator.add(chunk);
        assertNotAborted();
        yield chunk;
        assertNotAborted();
      }
      assertNotAborted();
      this.#completed = true;
    } catch (error) {
      if (this.controller.signal.aborted && !(error instanceof GmiAbortError)) {
        throw new GmiAbortError("The chat completion stream was aborted.", { cause: error });
      }
      throw error;
    } finally {
      this.#finished = true;
      if (!this.#completed && !this.controller.signal.aborted) this.controller.abort();
      this.#release();
    }
  }

  /** Cancels the stream. A pending `for await` rejects with `GmiAbortError`. */
  abort(reason?: unknown): void {
    this.controller.abort(reason);
  }

  /**
   * Consumes the rest of the stream (if not iterated yet) and returns the assembled completion.
   * After an early `break`, it returns whatever was received before the break.
   */
  async finalCompletion(): Promise<ChatCompletion> {
    if (!this.#started) {
      for await (const _chunk of this) {
        // Drain; the accumulator records every chunk.
      }
    } else if (!this.#finished) {
      throw new GmiError("finalCompletion() was called while the stream is still being iterated.");
    }
    return this.#accumulator.toCompletion();
  }

  async finalMessage(): Promise<ChatCompletionMessage> {
    const completion = await this.finalCompletion();
    return completion.choices[0]?.message ?? { role: "assistant", content: null };
  }

  /** Concatenated `delta.content` of the first choice. */
  async finalText(): Promise<string> {
    return (await this.finalMessage()).content ?? "";
  }

  /** Concatenated `delta.reasoning_content` of the first choice. */
  async finalReasoning(): Promise<string> {
    return (await this.finalMessage()).reasoning_content ?? "";
  }

  async finalToolCalls(): Promise<ChatCompletionMessageToolCall[]> {
    return (await this.finalMessage()).tool_calls ?? [];
  }

  /** Token usage from the final chunk. Requires `stream_options: { include_usage: true }` on most servers. */
  async finalUsage(): Promise<CompletionUsage | undefined> {
    await this.finalCompletion();
    return this.#accumulator.usage;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isErrorPayload(value: unknown): boolean {
  return isPlainObject(value) && "error" in value && value.error != null;
}

function describeError(value: unknown): string {
  if (typeof value === "object" && value !== null && "error" in value) {
    const error = (value as { error: unknown }).error;
    if (typeof error === "string") return error;
    if (typeof error === "object" && error !== null && "message" in error) {
      return String((error as { message: unknown }).message);
    }
    return JSON.stringify(error);
  }
  return JSON.stringify(value);
}
