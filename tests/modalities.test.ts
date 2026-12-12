import { describe, expect, test } from "bun:test";
import { GmiJobFailedError, type SeedanceVideoPayload, type VeoVideoPayload } from "../src/index.js";
import { json, makeClient, mockFetch } from "./helpers.js";

const fast = { pollIntervalMs: 1 };

describe("modality helpers", () => {
  test("video.generate flattens the payload, polls, and returns URLs", async () => {
    const { fetch, calls } = mockFetch([
      () => json({ request_id: "v1", model: "seedance-2-0-260128", status: "queued" }),
      () =>
        json({
          request_id: "v1",
          model: "seedance-2-0-260128",
          status: "success",
          outcome: { video_url: "https://s/v.mp4", thumbnail_image_url: "https://s/t.jpg" },
        }),
    ]);
    const result = await makeClient(fetch).video.generate<SeedanceVideoPayload>(
      {
        model: "seedance-2-0-260128",
        prompt: "a lighthouse in a storm",
        reference_images: ["https://s/ref.png"],
        custom_flag: true,
      },
      fast,
    );
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      model: "seedance-2-0-260128",
      payload: { prompt: "a lighthouse in a storm", reference_images: ["https://s/ref.png"], custom_flag: true },
    });
    expect(result.requestId).toBe("v1");
    expect(result.status).toBe("success");
    expect(result.urls).toEqual(["https://s/v.mp4"]);
    expect(result.url).toBe("https://s/v.mp4");
  });

  test("video.generate supports Veo's camelCase fields and arbitrary model IDs", async () => {
    const { fetch, calls } = mockFetch(() => json({ request_id: "v2", model: "Veo3", status: "success", outcome: {} }));
    const client = makeClient(fetch);
    await client.video.generate<VeoVideoPayload>({ model: "Veo3", prompt: "eagle", durationSeconds: "8", aspectRatio: "16:9" }, fast);
    await client.video.generate({ model: "some-future-wan-model", prompt: "x" }, fast);
    expect(JSON.parse(calls[0]!.body!).payload).toEqual({ prompt: "eagle", durationSeconds: "8", aspectRatio: "16:9" });
    expect(JSON.parse(calls[1]!.body!).model).toBe("some-future-wan-model");
  });

  test("image.generate returns media_urls", async () => {
    const { fetch, calls } = mockFetch(() =>
      json({
        request_id: "i1",
        model: "gemini-3.1-flash-image",
        status: "success",
        outcome: { media_urls: [{ id: "0", url: "https://s/i.png" }] },
      }),
    );
    const result = await makeClient(fetch).image.generate({ model: "gemini-3.1-flash-image", prompt: "a fox" }, fast);
    expect(calls).toHaveLength(1);
    expect(result.urls).toEqual(["https://s/i.png"]);
  });

  test("audio.speak resolves immediately for sync TTS models", async () => {
    const { fetch, calls } = mockFetch(() =>
      json({ request_id: "a1", model: "inworld-tts-2", status: "success", outcome: { audio_url: "https://s/a.mp3" } }),
    );
    const result = await makeClient(fetch).audio.speak({ model: "inworld-tts-2", text: "Hello there", voice_id: "Ashley" }, fast);
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]!.body!)).toEqual({ model: "inworld-tts-2", payload: { text: "Hello there", voice_id: "Ashley" } });
    expect(result.url).toBe("https://s/a.mp3");
  });

  test("helpers propagate GmiJobFailedError", async () => {
    const { fetch } = mockFetch(() => json({ request_id: "a2", model: "inworld-tts-2", status: "failed", error: "bad voice" }));
    await expect(makeClient(fetch).audio.speak({ model: "inworld-tts-2", text: "x" }, fast)).rejects.toBeInstanceOf(
      GmiJobFailedError,
    );
  });
});
