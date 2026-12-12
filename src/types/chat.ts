/* OpenAI-compatible chat completion types for the GMI Inference API. */

export interface ChatCompletionContentPartText {
  type: "text";
  text: string;
}

export interface ChatCompletionContentPartImage {
  type: "image_url";
  image_url: {
    /** An `https://` URL or a `data:image/...;base64,` URI. */
    url: string;
    detail?: "auto" | "low" | "high";
  };
}

export interface ChatCompletionContentPartInputAudio {
  type: "input_audio";
  input_audio: {
    /** Base64-encoded audio bytes. */
    data: string;
    format: "wav" | "mp3" | (string & {});
  };
}

export interface ChatCompletionContentPartVideo {
  type: "video_url";
  video_url: { url: string };
}

export type ChatCompletionContentPart =
  | ChatCompletionContentPartText
  | ChatCompletionContentPartImage
  | ChatCompletionContentPartInputAudio
  | ChatCompletionContentPartVideo;

export interface ChatCompletionSystemMessageParam {
  role: "system";
  content: string | ChatCompletionContentPartText[];
  name?: string;
}

export interface ChatCompletionDeveloperMessageParam {
  role: "developer";
  content: string | ChatCompletionContentPartText[];
  name?: string;
}

export interface ChatCompletionUserMessageParam {
  role: "user";
  content: string | ChatCompletionContentPart[];
  name?: string;
}

export interface ChatCompletionAssistantMessageParam {
  role: "assistant";
  content?: string | ChatCompletionContentPartText[] | null;
  name?: string;
  tool_calls?: ChatCompletionMessageToolCall[];
  /** Some reasoning models accept prior reasoning back in multi-turn conversations. */
  reasoning_content?: string | null;
}

export interface ChatCompletionToolMessageParam {
  role: "tool";
  content: string | ChatCompletionContentPartText[];
  tool_call_id: string;
}

export type ChatCompletionMessageParam =
  | ChatCompletionSystemMessageParam
  | ChatCompletionDeveloperMessageParam
  | ChatCompletionUserMessageParam
  | ChatCompletionAssistantMessageParam
  | ChatCompletionToolMessageParam;

/** A JSON Schema object. Kept open so any draft or vendor extension can be expressed. */
export type JsonSchema = { [key: string]: unknown };

export interface FunctionDefinition {
  name: string;
  description?: string;
  parameters?: JsonSchema;
  strict?: boolean | null;
}

export interface ChatCompletionTool {
  type: "function";
  function: FunctionDefinition;
}

export type ChatCompletionToolChoiceOption =
  | "none"
  | "auto"
  | "required"
  | { type: "function"; function: { name: string } };

export type ResponseFormat =
  | { type: "text" }
  | { type: "json_object" }
  | {
      type: "json_schema";
      json_schema: {
        name: string;
        description?: string;
        schema?: JsonSchema;
        strict?: boolean | null;
      };
    };

export interface ChatCompletionStreamOptions {
  /** Ask the server to send a final chunk carrying token `usage`. */
  include_usage?: boolean;
  [key: string]: unknown;
}

export interface ChatCompletionCreateParamsBase {
  model: string;
  messages: ChatCompletionMessageParam[];
  tools?: ChatCompletionTool[];
  tool_choice?: ChatCompletionToolChoiceOption;
  parallel_tool_calls?: boolean;
  max_tokens?: number;
  max_completion_tokens?: number;
  temperature?: number;
  top_p?: number;
  top_k?: number;
  min_p?: number;
  ignore_eos?: boolean;
  stop?: string | string[] | null;
  n?: number;
  response_format?: ResponseFormat;
  stream?: boolean | null;
  stream_options?: ChatCompletionStreamOptions | null;
  /** GMI-specific: what to do when the prompt exceeds the model's context window. */
  context_length_exceeded_behavior?: "truncate" | "error";
  presence_penalty?: number;
  frequency_penalty?: number;
  repetition_penalty?: number;
  seed?: number;
  logprobs?: boolean;
  top_logprobs?: number;
  user?: string;
  /** Model-specific fields (for example `chat_template_kwargs`) are passed through unchanged. */
  [key: string]: unknown;
}

export interface ChatCompletionCreateParamsNonStreaming extends ChatCompletionCreateParamsBase {
  stream?: false | null;
}

export interface ChatCompletionCreateParamsStreaming extends ChatCompletionCreateParamsBase {
  stream: true;
}

export interface ChatCompletionStreamParams extends ChatCompletionCreateParamsBase {
  stream?: true;
}

export type ChatCompletionCreateParams = ChatCompletionCreateParamsNonStreaming | ChatCompletionCreateParamsStreaming;

export interface ChatCompletionMessageToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    /** JSON-encoded arguments as produced by the model. May be invalid JSON. */
    arguments: string;
  };
}

export interface ChatCompletionMessage {
  role: "assistant";
  content: string | null;
  /** Chain-of-thought text from reasoning models (DeepSeek R1, Qwen3 thinking, etc.). */
  reasoning_content?: string | null;
  tool_calls?: ChatCompletionMessageToolCall[];
  refusal?: string | null;
}

export type ChatCompletionFinishReason =
  | "stop"
  | "length"
  | "tool_calls"
  | "content_filter"
  | "function_call"
  | (string & {});

export interface ChatCompletionChoice {
  index: number;
  message: ChatCompletionMessage;
  finish_reason: ChatCompletionFinishReason | null;
  logprobs?: unknown;
}

export interface CompletionUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  prompt_tokens_details?: { cached_tokens?: number; [key: string]: unknown } | null;
  completion_tokens_details?: { reasoning_tokens?: number; [key: string]: unknown } | null;
  [key: string]: unknown;
}

export interface ChatCompletion {
  id: string;
  object: "chat.completion" | (string & {});
  created: number;
  model: string;
  choices: ChatCompletionChoice[];
  usage?: CompletionUsage | null;
  system_fingerprint?: string | null;
  [key: string]: unknown;
}

export interface ChatCompletionChunkToolCallDelta {
  index: number;
  id?: string;
  type?: "function";
  function?: { name?: string; arguments?: string };
}

export interface ChatCompletionChunkDelta {
  role?: "assistant" | (string & {});
  content?: string | null;
  reasoning_content?: string | null;
  tool_calls?: ChatCompletionChunkToolCallDelta[];
  refusal?: string | null;
}

export interface ChatCompletionChunkChoice {
  index: number;
  delta: ChatCompletionChunkDelta;
  finish_reason: ChatCompletionFinishReason | null;
  logprobs?: unknown;
}

export interface ChatCompletionChunk {
  id: string;
  object: "chat.completion.chunk" | (string & {});
  created: number;
  model: string;
  choices: ChatCompletionChunkChoice[];
  /** Present on the final chunk when `stream_options.include_usage` is set. */
  usage?: CompletionUsage | null;
  system_fingerprint?: string | null;
  [key: string]: unknown;
}
