import type { MediaOutcome, MediaPayload, MediaRequest, MediaRequestStatus } from "../types/media.js";
import { extractMediaUrls } from "../utils.js";
import type { MediaRequests, WaitOptions } from "./media.js";

/*
 * Payload fields differ per model and change over time. The interfaces below type the
 * fields shown in GMI's docs and keep an index signature so any other field passes through
 * verbatim. `client.media.models.get(modelId)` returns the authoritative parameter list.
 */

export type KnownVideoModel =
  | "seedance-2-0-260128"
  | "Veo3"
  | "Veo3-Fast"
  | "Kling-Text2Video-V2.1-Master"
  | "Kling-Image2Video-V2.1-Master"
  | "Luma-Ray2";

export type KnownImageModel = "gemini-3.1-flash-image" | "gemini-3-pro-image";

export type KnownSpeechModel = "inworld-tts-2" | "inworld-tts-1.5-max";

/** Fields most video models accept. Exact names vary by model family (see the family types). */
export interface VideoGenerationPayload {
  prompt?: string;
  negative_prompt?: string;
  seed?: number | null;
  duration?: number | string;
  resolution?: string;
  aspect_ratio?: string;
  [key: string]: unknown;
}

/** ByteDance Seedance. Reference media can come from `client.media.upload`. */
export interface SeedanceVideoPayload extends VideoGenerationPayload {
  first_frame?: string;
  last_frame?: string;
  reference_images?: string[];
  reference_videos?: string[];
  reference_audios?: string[];
  ratio?: string;
  generate_audio?: boolean;
  watermark?: boolean;
  web_search?: boolean;
}

export interface KlingImageInput {
  image_url: string;
  type?: "first_frame" | "end_frame" | (string & {});
  [key: string]: unknown;
}

export interface KlingElementInput {
  frontal_image?: string;
  refer_images?: unknown[];
  refer_videos?: unknown[];
  [key: string]: unknown;
}

/** Kling video models. */
export interface KlingVideoPayload extends VideoGenerationPayload {
  image_list?: KlingImageInput[];
  video_list?: Array<{ video_url: string; [key: string]: unknown }>;
  element_list?: KlingElementInput[];
}

/** Google Veo 3. Note the camelCase field names this model uses. */
export interface VeoVideoPayload extends VideoGenerationPayload {
  prompt: string;
  durationSeconds?: string | number;
  aspectRatio?: string;
  negativePrompt?: string;
  personGeneration?: "allow_adult" | "dont_allow" | (string & {});
}

/** Alibaba WAN 2.x. */
export interface WanVideoPayload extends VideoGenerationPayload {}

export interface ImageGenerationPayload {
  prompt?: string;
  [key: string]: unknown;
}

/** Google Gemini image models (`gemini-3.1-flash-image`, `gemini-3-pro-image`). */
export interface GeminiImagePayload extends ImageGenerationPayload {
  prompt?: string;
  image?: string | string[];
  image_size?: "512" | "1K" | "2K" | "4K" | (string & {});
  aspect_ratio?: "1:1" | "3:2" | "2:3" | "3:4" | "4:3" | "4:5" | "5:4" | "9:16" | "16:9" | "21:9" | (string & {});
  image_output_format?: "png" | "jpeg" | (string & {});
  contents?: unknown[];
}

export interface SpeechPayload {
  text?: string;
  [key: string]: unknown;
}

/** Inworld TTS (`inworld-tts-2`, `inworld-tts-1.5-max`). */
export interface InworldSpeechPayload extends SpeechPayload {
  text: string;
  voice_id?: string;
  audio_encoding?: "MP3" | "WAV" | "OGG_OPUS" | "FLAC" | "ALAW" | "MULAW" | (string & {});
  sample_rate_hertz?: number;
  speaking_rate?: number;
  temperature?: number;
  timestamp_type?: "WORD" | "CHARACTER" | "NONE" | (string & {});
}

/** MiniMax TTS models. */
export interface MiniMaxSpeechPayload extends SpeechPayload {}

/** Model ID plus payload fields, flattened: everything except `model` becomes the payload. */
export type ModalityInput<M extends string, P extends object> = { model: M | (string & {}) } & P;

export interface MediaGenerationResult {
  request: MediaRequest;
  requestId: string;
  status: MediaRequestStatus;
  outcome: MediaOutcome | null;
  /** Every artifact URL in `outcome`, deduplicated (thumbnails excluded). */
  urls: string[];
  /** The first artifact URL, if any. */
  url: string | undefined;
}

function toResult(request: MediaRequest): MediaGenerationResult {
  const outcome = request.outcome ?? null;
  const urls = extractMediaUrls(outcome);
  return { request, requestId: request.request_id, status: request.status, outcome, urls, url: urls[0] };
}

function split<P extends object>(input: { model: string } & P): { model: string; payload: MediaPayload } {
  const { model, ...payload } = input;
  return { model, payload: payload as MediaPayload };
}

abstract class ModalityResource {
  protected readonly requests: MediaRequests;

  constructor(requests: MediaRequests) {
    this.requests = requests;
  }

  protected async runFlat(input: { model: string } & object, options?: WaitOptions): Promise<MediaGenerationResult> {
    const request = await this.requests.run(split(input), options);
    return toResult(request);
  }
}

export class Video extends ModalityResource {
  /**
   * Submits a video job and waits for it to finish.
   *
   * @example
   * await client.video.generate<SeedanceVideoPayload>({ model: "seedance-2-0-260128", prompt: "..." });
   */
  generate<P extends object = VideoGenerationPayload>(
    input: ModalityInput<KnownVideoModel, P>,
    options?: WaitOptions,
  ): Promise<MediaGenerationResult> {
    return this.runFlat(input, options);
  }
}

export class Image extends ModalityResource {
  generate<P extends object = ImageGenerationPayload>(
    input: ModalityInput<KnownImageModel, P>,
    options?: WaitOptions,
  ): Promise<MediaGenerationResult> {
    return this.runFlat(input, options);
  }
}

export class Audio extends ModalityResource {
  /** Text-to-speech. Many TTS models are synchronous, so this often resolves without polling. */
  speak<P extends object = SpeechPayload>(
    input: ModalityInput<KnownSpeechModel, P>,
    options?: WaitOptions,
  ): Promise<MediaGenerationResult> {
    return this.runFlat(input, options);
  }
}
