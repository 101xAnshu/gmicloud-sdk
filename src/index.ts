export { GmiClient, createGmiClient, DEFAULT_BASE_URL, DEFAULT_MEDIA_BASE_URL, DEFAULT_MAX_RETRIES, DEFAULT_TIMEOUT_MS } from "./client.js";
export type { GmiClientOptions } from "./client.js";

export {
  GmiError,
  GmiConfigError,
  GmiConnectionError,
  GmiTimeoutError,
  GmiAbortError,
  GmiStreamError,
  GmiApiError,
  GmiAuthError,
  GmiRateLimitError,
  GmiJobFailedError,
  isGmiError,
} from "./errors.js";
export type { GmiApiErrorInit } from "./errors.js";

export type { RequestOptions, FetchLike } from "./core/http.js";
export { iterateSSE } from "./core/sse.js";
export type { ServerSentEvent } from "./core/sse.js";

export { Chat, ChatCompletions } from "./resources/chat.js";
export { ChatCompletionStream, ChatCompletionAccumulator } from "./resources/chat-stream.js";
export { Models } from "./resources/models.js";
export { Media, MediaModels, MediaRequests } from "./resources/media.js";
export type { WaitOptions, UploadOptions } from "./resources/media.js";
export { Video, Image, Audio } from "./resources/modalities.js";
export type {
  KnownVideoModel,
  KnownImageModel,
  KnownSpeechModel,
  VideoGenerationPayload,
  SeedanceVideoPayload,
  KlingVideoPayload,
  KlingImageInput,
  KlingElementInput,
  VeoVideoPayload,
  WanVideoPayload,
  ImageGenerationPayload,
  GeminiImagePayload,
  SpeechPayload,
  InworldSpeechPayload,
  MiniMaxSpeechPayload,
  ModalityInput,
  MediaGenerationResult,
} from "./resources/modalities.js";

export {
  extractMediaUrls,
  isSuccessStatus,
  isFailureStatus,
  isTerminalStatus,
  inferUploadFileType,
  normalizeUploadFileType,
  UPLOAD_CONTENT_TYPES,
} from "./utils.js";
export type { ExtractMediaUrlsOptions } from "./utils.js";

export type * from "./types/chat.js";
export type * from "./types/models.js";
export type * from "./types/media.js";

export const VERSION = "0.1.0";
