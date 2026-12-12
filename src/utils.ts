import type { MediaOutcome, MediaRequestStatus, UploadFileType } from "./types/media.js";

export interface ExtractMediaUrlsOptions {
  /** Include `thumbnail_image_url`. Defaults to `false`. */
  includeThumbnail?: boolean;
}

/**
 * Collects every artifact URL from a media request `outcome`, in a stable order and without
 * duplicates: `video_url`, `audio_url`, `image_url`, `media_urls[].url`, `media[].url`,
 * then (optionally) `thumbnail_image_url`. Returns `[]` for `null` / `undefined`.
 */
export function extractMediaUrls(
  outcome: MediaOutcome | null | undefined,
  options: ExtractMediaUrlsOptions = {},
): string[] {
  if (!outcome || typeof outcome !== "object") return [];
  const seen = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === "string" && value.trim()) seen.add(value.trim());
  };
  const addList = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (typeof item === "string") add(item);
      else if (item && typeof item === "object") add((item as { url?: unknown }).url);
    }
  };

  add(outcome.video_url);
  add(outcome.audio_url);
  add(outcome.image_url);
  addList(outcome.media_urls);
  addList(outcome.media);
  if (options.includeThumbnail) add(outcome.thumbnail_image_url);
  return [...seen];
}

const SUCCESS_STATUSES = new Set(["success", "finished", "succeeded", "completed"]);
const FAILURE_STATUSES = new Set(["failed", "cancelled", "canceled", "error"]);

export function isSuccessStatus(status: MediaRequestStatus | undefined): boolean {
  return typeof status === "string" && SUCCESS_STATUSES.has(status.toLowerCase());
}

export function isFailureStatus(status: MediaRequestStatus | undefined): boolean {
  return typeof status === "string" && FAILURE_STATUSES.has(status.toLowerCase());
}

export function isTerminalStatus(status: MediaRequestStatus | undefined): boolean {
  return isSuccessStatus(status) || isFailureStatus(status);
}

export const UPLOAD_CONTENT_TYPES: Readonly<Record<UploadFileType, string>> = Object.freeze({
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  mp4: "video/mp4",
  mp3: "audio/mpeg",
  wav: "audio/wav",
});

/** Normalizes `".PNG"`, `"png"`, etc. Returns `undefined` for types the Upload API rejects. */
export function normalizeUploadFileType(value: string): UploadFileType | undefined {
  const normalized = value.trim().toLowerCase().replace(/^\./, "");
  return Object.prototype.hasOwnProperty.call(UPLOAD_CONTENT_TYPES, normalized)
    ? (normalized as UploadFileType)
    : undefined;
}

/** Infers the upload file type from a filename or path such as `"./clip.MP4"`. */
export function inferUploadFileType(filename: string): UploadFileType | undefined {
  const match = /\.([a-z0-9]+)$/i.exec(filename.trim());
  return match?.[1] ? normalizeUploadFileType(match[1]) : undefined;
}
