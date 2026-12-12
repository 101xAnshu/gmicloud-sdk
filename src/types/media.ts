/* Types for the GMI Request Queue (Studio) media API. */

/**
 * Lifecycle status of a media request. `success` / `finished` are terminal successes,
 * `failed` / `cancelled` are terminal failures, everything else is still in flight.
 */
export type MediaRequestStatus =
  | "queued"
  | "dispatched"
  | "processing"
  | "success"
  | "finished"
  | "failed"
  | "cancelled"
  | (string & {});

export type MediaPayload = Record<string, unknown>;

export interface MediaOutcome {
  media_urls?: Array<{ id?: string; url: string; [key: string]: unknown }>;
  thumbnail_image_url?: string;
  video_url?: string;
  audio_url?: string;
  image_url?: string;
  media?: Array<{ type?: string; url: string; [key: string]: unknown }>;
  usage?: Record<string, unknown>;
  timestamp_info?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface MediaRequest<P extends MediaPayload = MediaPayload> {
  request_id: string;
  model: string;
  status: MediaRequestStatus;
  org_id?: string;
  is_public?: boolean;
  payload?: P;
  outcome?: MediaOutcome | null;
  error?: unknown;
  /** Unix seconds. */
  created_at?: number;
  /** Unix seconds. */
  updated_at?: number;
  /** Unix seconds. */
  queued_at?: number;
  [key: string]: unknown;
}

export interface MediaRequestCreateParams<P extends MediaPayload = MediaPayload> {
  model: string;
  payload: P;
}

export interface MediaRequestListParams {
  model_id?: string;
  [key: string]: string | number | boolean | undefined;
}

export interface MediaModelList {
  model_ids: string[];
}

export interface MediaModelParameter {
  name: string;
  display_name?: string;
  description?: string;
  type?: string;
  required?: boolean;
  default?: unknown;
  [key: string]: unknown;
}

export interface MediaModelDetail {
  model: string;
  org_id?: string;
  brief_description?: string;
  detailed_description?: string;
  model_type?: string;
  modalities?: Record<string, unknown>;
  parameters?: MediaModelParameter[];
  price_info?: unknown;
  [key: string]: unknown;
}

export type UploadFileType = "jpeg" | "jpg" | "png" | "mp4" | "mp3" | "wav";

export interface UploadUrlResponse {
  /** Pre-signed URL to `PUT` the bytes to. Valid for about 15 minutes. */
  upload_url: string;
  /** Stable public URL to reference in later media requests. */
  public_url: string;
}

export interface UploadResult {
  publicUrl: string;
  uploadUrl: string;
  fileType: UploadFileType;
  contentType: string;
}

/** Raw bytes accepted by `media.upload`. Node's `Buffer` works because it extends `Uint8Array`. */
export type UploadData = Uint8Array | ArrayBuffer | Blob;
