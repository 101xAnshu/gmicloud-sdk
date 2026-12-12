import { HttpClient, type FetchLike } from "./core/http.js";
import { readEnv } from "./core/env.js";
import { GmiConfigError } from "./errors.js";
import { Chat } from "./resources/chat.js";
import { Media } from "./resources/media.js";
import { Audio, Image, Video } from "./resources/modalities.js";
import { Models } from "./resources/models.js";

export const DEFAULT_BASE_URL = "https://api.gmi-serving.com/v1";
export const DEFAULT_MEDIA_BASE_URL = "https://console.gmicloud.ai/api/v1/ie/requestqueue/apikey";
export const DEFAULT_TIMEOUT_MS = 60_000;
export const DEFAULT_MAX_RETRIES = 2;

export interface GmiClientOptions {
  /** Defaults to `GMI_API_KEY`, then `GMICLOUD_API_KEY`, from the environment. */
  apiKey?: string;
  /** Sent as `X-Organization-ID`. Defaults to `GMI_ORG_ID` from the environment. */
  organizationId?: string;
  /** Inference (LLM) API base URL. Default `https://api.gmi-serving.com/v1`. */
  baseUrl?: string;
  /** Request Queue (media) API base URL. Default `https://console.gmicloud.ai/api/v1/ie/requestqueue/apikey`. */
  mediaBaseUrl?: string;
  /** Per-attempt HTTP timeout in milliseconds. Default `60_000`. `0` disables it. */
  timeoutMs?: number;
  /** Retries for transient failures (408, 429, 5xx, network errors). Default `2`. */
  maxRetries?: number;
  /** First retry backoff delay in milliseconds before jitter. Default `500`. */
  retryInitialDelayMs?: number;
  /** Ceiling for the retry backoff delay in milliseconds. Default `8_000`. */
  retryMaxDelayMs?: number;
  /** Custom `fetch`. Defaults to `globalThis.fetch`. */
  fetch?: FetchLike;
  /** Headers added to every GMI request (never to pre-signed upload URLs). */
  defaultHeaders?: Record<string, string>;
}

export class GmiClient {
  /** LLM model catalog on the Inference API. */
  readonly models: Models;
  /** OpenAI-compatible chat completions, with streaming. */
  readonly chat: Chat;
  /** Request Queue media API: models, requests, polling, and uploads. */
  readonly media: Media;
  readonly video: Video;
  readonly image: Image;
  readonly audio: Audio;

  readonly baseUrl: string;
  readonly mediaBaseUrl: string;
  readonly organizationId: string | undefined;

  constructor(options: GmiClientOptions = {}) {
    const apiKey = options.apiKey?.trim() || readEnv("GMI_API_KEY") || readEnv("GMICLOUD_API_KEY");
    if (!apiKey) {
      throw new GmiConfigError(
        "Missing GMI API key. Pass `apiKey` to new GmiClient({ apiKey }) or set the GMI_API_KEY environment variable.",
      );
    }
    const organizationId = options.organizationId?.trim() || readEnv("GMI_ORG_ID") || undefined;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    if (!(timeoutMs >= 0)) throw new GmiConfigError("`timeoutMs` must be >= 0.");
    if (!Number.isInteger(maxRetries) || maxRetries < 0) throw new GmiConfigError("`maxRetries` must be a non-negative integer.");

    const fetchImpl = options.fetch ?? (typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : undefined);
    if (!fetchImpl) {
      throw new GmiConfigError("No global `fetch` found. Use Node 18+, Bun, Deno, or pass `fetch` in the client options.");
    }

    this.baseUrl = normalizeBaseUrl(options.baseUrl ?? DEFAULT_BASE_URL, "baseUrl");
    this.mediaBaseUrl = normalizeBaseUrl(options.mediaBaseUrl ?? DEFAULT_MEDIA_BASE_URL, "mediaBaseUrl");
    this.organizationId = organizationId;

    const shared = {
      apiKey,
      organizationId,
      fetch: fetchImpl as FetchLike,
      timeoutMs,
      maxRetries,
      retryInitialDelayMs: options.retryInitialDelayMs ?? 500,
      retryMaxDelayMs: options.retryMaxDelayMs ?? 8_000,
      defaultHeaders: { ...options.defaultHeaders },
    };
    const inference = new HttpClient({ ...shared, baseUrl: this.baseUrl });
    const mediaHttp = new HttpClient({ ...shared, baseUrl: this.mediaBaseUrl });

    this.models = new Models(inference);
    this.chat = new Chat(inference);
    this.media = new Media(mediaHttp);
    this.video = new Video(this.media.requests);
    this.image = new Image(this.media.requests);
    this.audio = new Audio(this.media.requests);
  }
}

/** Functional alias for `new GmiClient(options)`. */
export function createGmiClient(options?: GmiClientOptions): GmiClient {
  return new GmiClient(options);
}

function normalizeBaseUrl(value: string, name: string): string {
  const trimmed = value.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(trimmed)) throw new GmiConfigError(`\`${name}\` must be an absolute http(s) URL.`);
  return trimmed;
}
