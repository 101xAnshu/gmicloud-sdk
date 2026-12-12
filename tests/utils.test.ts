import { describe, expect, test } from "bun:test";
import {
  extractMediaUrls,
  inferUploadFileType,
  isFailureStatus,
  isSuccessStatus,
  isTerminalStatus,
  normalizeUploadFileType,
} from "../src/index.js";

describe("extractMediaUrls", () => {
  test("handles null, undefined, and empty outcomes", () => {
    expect(extractMediaUrls(null)).toEqual([]);
    expect(extractMediaUrls(undefined)).toEqual([]);
    expect(extractMediaUrls({})).toEqual([]);
  });

  test("Veo-style outcome: video_url, thumbnail opt-in", () => {
    const outcome = {
      thumbnail_image_url: "https://s/thumb.jpg",
      video_url: "https://s/sample_0.mp4",
    };
    expect(extractMediaUrls(outcome)).toEqual(["https://s/sample_0.mp4"]);
    expect(extractMediaUrls(outcome, { includeThumbnail: true })).toEqual(["https://s/sample_0.mp4", "https://s/thumb.jpg"]);
  });

  test("TTS outcome: audio_url with usage and timestamp_info", () => {
    expect(
      extractMediaUrls({ audio_url: "https://s/a.mp3", usage: { characters: 12 }, timestamp_info: { words: [] } }),
    ).toEqual(["https://s/a.mp3"]);
  });

  test("media_urls and media arrays, deduplicated in stable order", () => {
    const outcome = {
      video_url: "https://s/1.mp4",
      media_urls: [{ id: "a", url: "https://s/1.mp4" }, { url: "https://s/2.png" }],
      media: [{ type: "image", url: "https://s/2.png" }, { type: "image", url: "https://s/3.png" }],
    };
    expect(extractMediaUrls(outcome)).toEqual(["https://s/1.mp4", "https://s/2.png", "https://s/3.png"]);
  });

  test("tolerates string entries, blank values, and junk", () => {
    const outcome = {
      video_url: "  ",
      media_urls: ["https://s/x.png", { url: 42 }, null] as never,
      media: "not-an-array" as never,
    };
    expect(extractMediaUrls(outcome)).toEqual(["https://s/x.png"]);
  });
});

describe("status helpers", () => {
  test("classify GMI statuses", () => {
    for (const s of ["success", "finished", "SUCCESS"]) expect(isSuccessStatus(s)).toBe(true);
    for (const s of ["failed", "cancelled"]) expect(isFailureStatus(s)).toBe(true);
    for (const s of ["queued", "dispatched", "processing"]) expect(isTerminalStatus(s)).toBe(false);
    expect(isTerminalStatus(undefined)).toBe(false);
  });
});

describe("upload file types", () => {
  test("normalize and infer", () => {
    expect(normalizeUploadFileType(".JPG")).toBe("jpg");
    expect(normalizeUploadFileType("gif")).toBeUndefined();
    expect(normalizeUploadFileType("constructor")).toBeUndefined();
    expect(inferUploadFileType("./clips/Intro.MP4")).toBe("mp4");
    expect(inferUploadFileType("voice.wav")).toBe("wav");
    expect(inferUploadFileType("README")).toBeUndefined();
  });
});
