import type { HttpClient, RequestOptions } from "../core/http.js";
import { GmiConfigError } from "../errors.js";
import type {
  ChatCompletion,
  ChatCompletionCreateParams,
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionCreateParamsStreaming,
  ChatCompletionStreamParams,
} from "../types/chat.js";
import { ChatCompletionStream } from "./chat-stream.js";

export class ChatCompletions {
  readonly #http: HttpClient;

  constructor(http: HttpClient) {
    this.#http = http;
  }

  /**
   * `POST /chat/completions`. Resolves to a `ChatCompletionStream` when `stream: true`,
   * otherwise to a `ChatCompletion`.
   */
  create(params: ChatCompletionCreateParamsStreaming, options?: RequestOptions): Promise<ChatCompletionStream>;
  create(params: ChatCompletionCreateParamsNonStreaming, options?: RequestOptions): Promise<ChatCompletion>;
  create(params: ChatCompletionCreateParams, options?: RequestOptions): Promise<ChatCompletion | ChatCompletionStream>;
  async create(params: ChatCompletionCreateParams, options?: RequestOptions): Promise<ChatCompletion | ChatCompletionStream> {
    validateParams(params);
    if (params.stream === true) {
      const { response, controller, release } = await this.#http.stream({
        method: "POST",
        path: "/chat/completions",
        body: params,
        ...(options ? { options } : {}),
      });
      return new ChatCompletionStream(response, controller, release);
    }
    return this.#http.json<ChatCompletion>({
      method: "POST",
      path: "/chat/completions",
      body: params,
      ...(options ? { options } : {}),
    });
  }

  /** Same as `create({ ...params, stream: true })`. */
  stream(params: ChatCompletionStreamParams, options?: RequestOptions): Promise<ChatCompletionStream> {
    return this.create({ ...params, stream: true }, options);
  }
}

export class Chat {
  readonly completions: ChatCompletions;

  constructor(http: HttpClient) {
    this.completions = new ChatCompletions(http);
  }
}

function validateParams(params: ChatCompletionCreateParams): void {
  if (!params || typeof params !== "object") throw new GmiConfigError("chat.completions.create requires a params object.");
  if (typeof params.model !== "string" || !params.model) throw new GmiConfigError("`model` is required.");
  if (!Array.isArray(params.messages)) throw new GmiConfigError("`messages` must be an array.");
}
