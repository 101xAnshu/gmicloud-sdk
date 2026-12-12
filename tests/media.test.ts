import { describe, expect, test } from "bun:test";
import {
  GmiAbortError,
  GmiApiError,
  GmiConfigError,
  GmiConnectionError,
  GmiError,
  GmiJobFailedError,
  GmiTimeoutError,
  type MediaRequest,
} from "../src/index.js";
import { json, makeClient, mockFetch } from "./helpers.js";

const BASE = "https://console.gmicloud.ai/api/v1/ie/requestqueue/apikey";
const fast = { pollIntervalMs: 1, maxPollIntervalMs: 2 };

function req(status: string, extra: Partial<MediaRequest> = {}): MediaRequest {
  return { request_id: "req-1", model: "seedance-2-0-260128", status, created_at: 1, ...extra };
}

describe("media.models", () => {
  test("list returns model_ids", async () => {
    const { fetch, calls } = mockFetch(() => json({ model_ids: ["Veo3", "inworld-tts-2"] }));
    const list = await makeClient(fetch).media.models.list();
    expect(calls[0]!.url).toBe(`${BASE}/models`);
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer test-key");
    expect(list.model_ids).toEqual(["Veo3", "inworld-tts-2"]);
  });

  test("get URL-encodes the model ID", async () => {
    const { fetch, calls } = mockFetch(() =>
      json({ model: "Kling/V2 1", org_id: "kling", parameters: [{ name: "prompt", type: "string", required: true }] }),
    );
    const detail = await makeClient(fetch).media.models.get("Kling/V2 1");
    expect(calls[0]!.url).toBe(`${BASE}/models/Kling%2FV2%201`);
    expect(detail.parameters?.[0]?.name).toBe("prompt");
  });
});

describe("media.requests", () => {
  test("create POSTs { model, payload }", async () => {
    const { fetch, calls } = mockFetch(() => json(req("queued")));
    const created = await makeClient(fetch).media.requests.create({
      model: "seedance-2-0-260128",
      payload: { prompt: "a cat", duration: 5 },
    });
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url).toBe(`${BASE}/requests`);
    expect(JSON.parse(calls[0]!.body!)).toEqual({ model: "seedance-2-0-260128", payload: { prompt: "a cat", duration: 5 } });
    expect(created.status).toBe("queued");
  });

  test("create validates input without a network call", async () => {
    const { fetch, calls } = mockFetch(() => json(req("queued")));
    const client = makeClient(fetch);
    await expect(async () => client.media.requests.create({ model: "", payload: {} })).toThrow(GmiConfigError);
    await expect(async () => client.media.requests.create({ model: "m", payload: null as never })).toThrow(GmiConfigError);
    expect(calls).toHaveLength(0);
  });

  test("get fetches by encoded ID and does not throw on failed status", async () => {
    const { fetch, calls } = mockFetch(() => json(req("failed", { error: "nsfw" })));
    const result = await makeClient(fetch).media.requests.get("req/1");
    expect(calls[0]!.url).toBe(`${BASE}/requests/req%2F1`);
    expect(result.status).toBe("failed");
  });

  test("list sends model_id and accepts array, {requests}, and {data} shapes", async () => {
    const items = [req("success"), req("queued", { request_id: "req-2" })];
    const { fetch, calls } = mockFetch([
      () => json(items),
      () => json({ requests: items }),
      () => json({ data: items }),
      () => json({ unexpected: true }),
    ]);
    const client = makeClient(fetch);
    expect(await client.media.requests.list({ model_id: "Veo3" })).toHaveLength(2);
    expect(calls[0]!.url).toBe(`${BASE}/requests?model_id=Veo3`);
    expect(await client.media.requests.list()).toHaveLength(2);
    expect(calls[1]!.url).toBe(`${BASE}/requests`);
    expect(await client.media.requests.list()).toHaveLength(2);
    await expect(client.media.requests.list()).rejects.toBeInstanceOf(GmiError);
  });

  test("wait polls queued -> processing -> success and reports every update", async () => {
    const outcome = { video_url: "https://storage.googleapis.com/v.mp4" };
    const { fetch, calls } = mockFetch([
      () => json(req("queued")),
      () => json(req("dispatched")),
      () => json(req("processing")),
      () => json(req("success", { outcome })),
    ]);
    const seen: string[] = [];
    const result = await makeClient(fetch).media.requests.wait("req-1", {
      ...fast,
      onUpdate: (r) => {
        seen.push(r.status);
      },
    });
    expect(result.outcome).toEqual(outcome);
    expect(seen).toEqual(["queued", "dispatched", "processing", "success"]);
    expect(calls.every((c) => c.method === "GET" && c.url === `${BASE}/requests/req-1`)).toBe(true);
  });

  test("wait treats `finished` as success", async () => {
    const { fetch } = mockFetch([() => json(req("processing")), () => json(req("finished"))]);
    expect((await makeClient(fetch).media.requests.wait("req-1", fast)).status).toBe("finished");
  });

  test("wait throws GmiJobFailedError on failed and cancelled", async () => {
    for (const status of ["failed", "cancelled"]) {
      const { fetch } = mockFetch([() => json(req("processing")), () => json(req(status, { error: { message: "GPU melted" } }))]);
      const error = (await makeClient(fetch)
        .media.requests.wait("req-1", fast)
        .catch((e: unknown) => e)) as GmiJobFailedError;
      expect(error).toBeInstanceOf(GmiJobFailedError);
      expect(error.status).toBe(status);
      expect(error.requestId).toBe("req-1");
      expect(error.request.status).toBe(status);
      if (status === "failed") expect(error.message).toContain("GPU melted");
    }
  });

  test("wait throws GmiTimeoutError when the job outlives timeoutMs", async () => {
    const { fetch } = mockFetch(() => json(req("processing")));
    const error = (await makeClient(fetch)
      .media.requests.wait("req-1", { pollIntervalMs: 5, timeoutMs: 40 })
      .catch((e: unknown) => e)) as GmiTimeoutError;
    expect(error).toBeInstanceOf(GmiTimeoutError);
    expect(error.timeoutMs).toBe(40);
    expect(error.message).toContain('last status: "processing"');
  });

  test("wait throws GmiAbortError when the signal aborts between polls", async () => {
    const { fetch, calls } = mockFetch(() => json(req("queued")));
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    await expect(
      makeClient(fetch).media.requests.wait("req-1", { pollIntervalMs: 10_000, signal: controller.signal }),
    ).rejects.toBeInstanceOf(GmiAbortError);
    expect(calls).toHaveLength(1);
  });

  test("wait backs off between polls up to maxPollIntervalMs", async () => {
    const stamps: number[] = [];
    const { fetch } = mockFetch((_call, index) => {
      stamps.push(Date.now());
      return json(req(index < 4 ? "processing" : "success"));
    });
    await makeClient(fetch).media.requests.wait("req-1", { pollIntervalMs: 10, backoffFactor: 2, maxPollIntervalMs: 25 });
    const gaps = stamps.slice(1).map((t, i) => t - stamps[i]!);
    expect(gaps[0]!).toBeGreaterThanOrEqual(8);
    expect(gaps[1]!).toBeGreaterThanOrEqual(18);
    expect(gaps[3]!).toBeLessThan(200);
  });

  test("run returns immediately for sync models like inworld-tts-2", async () => {
    const outcome = { audio_url: "https://storage.googleapis.com/a.mp3" };
    const { fetch, calls } = mockFetch(() => json(req("success", { model: "inworld-tts-2", outcome })));
    const result = await makeClient(fetch).media.requests.run({ model: "inworld-tts-2", payload: { text: "hi" } }, fast);
    expect(calls).toHaveLength(1);
    expect(result.outcome).toEqual(outcome);
  });

  test("run polls async models like seedance-2-0-260128", async () => {
    const { fetch, calls } = mockFetch([
      () => json(req("queued")),
      () => json(req("processing")),
      () => json(req("success", { outcome: { video_url: "https://x/v.mp4" } })),
    ]);
    const updates: string[] = [];
    const result = await makeClient(fetch).media.requests.run(
      { model: "seedance-2-0-260128", payload: { prompt: "waves" } },
      { ...fast, onUpdate: (r) => void updates.push(r.status) },
    );
    expect(calls.map((c) => c.method)).toEqual(["POST", "GET", "GET"]);
    expect(result.status).toBe("success");
    expect(updates).toEqual(["queued", "processing", "success"]);
  });

  test("run throws GmiJobFailedError when the create call is already failed", async () => {
    const { fetch, calls } = mockFetch(() => json(req("failed", { error: "bad prompt" })));
    await expect(
      makeClient(fetch).media.requests.run({ model: "m", payload: {} }, fast),
    ).rejects.toBeInstanceOf(GmiJobFailedError);
    expect(calls).toHaveLength(1);
  });

  test("run forwards requestOptions such as maxRetries to the create call", async () => {
    const { fetch, calls } = mockFetch(() => json({}, { status: 503 }));
    await expect(
      makeClient(fetch).media.requests.run({ model: "m", payload: {} }, { requestOptions: { maxRetries: 0 } }),
    ).rejects.toBeInstanceOf(GmiApiError);
    expect(calls).toHaveLength(1);
  });
});

describe("media upload", () => {
  const presigned = "https://storage.googleapis.com/bucket/obj.png?X-Goog-Algorithm=GOOG4-RSA-SHA256&X-Goog-Signature=abc";
  const publicUrl = "https://storage.googleapis.com/bucket/obj.png";

  test("getUploadUrl POSTs file_type with auth", async () => {
    const { fetch, calls } = mockFetch(() => json({ upload_url: presigned, public_url: publicUrl }));
    const result = await makeClient(fetch, { organizationId: "org-1" }).media.getUploadUrl(".PNG");
    expect(calls[0]!.url).toBe(`${BASE}/upload-url`);
    expect(JSON.parse(calls[0]!.body!)).toEqual({ file_type: "png" });
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer test-key");
    expect(result.public_url).toBe(publicUrl);
  });

  test("upload runs the 2-step flow and never sends GMI credentials to the pre-signed URL", async () => {
    const { fetch, calls } = mockFetch([
      () => json({ upload_url: presigned, public_url: publicUrl }),
      () => new Response(null, { status: 200 }),
    ]);
    const bytes = new Uint8Array([137, 80, 78, 71]);
    const client = makeClient(fetch, { organizationId: "org-1", defaultHeaders: { "X-Custom": "1" } });
    const result = await client.media.upload(bytes, "png", { headers: { "X-Custom": "2" } });

    expect(calls).toHaveLength(2);
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer test-key");
    expect(calls[0]!.headers.get("x-organization-id")).toBe("org-1");

    const put = calls[1]!;
    expect(put.method).toBe("PUT");
    expect(put.url).toBe(presigned);
    expect(put.headers.has("authorization")).toBe(false);
    expect(put.headers.has("x-organization-id")).toBe(false);
    expect(put.headers.has("x-custom")).toBe(false);
    expect(put.headers.get("content-type")).toBe("image/png");
    expect(put.rawBody).toBe(bytes);
    expect(result).toEqual({ publicUrl, uploadUrl: presigned, fileType: "png", contentType: "image/png" });
  });

  test("maps every allowed file type to the right Content-Type", async () => {
    const expected = {
      jpeg: "image/jpeg",
      jpg: "image/jpeg",
      png: "image/png",
      mp4: "video/mp4",
      mp3: "audio/mpeg",
      wav: "audio/wav",
    } as const;
    for (const [fileType, contentType] of Object.entries(expected)) {
      const { fetch, calls } = mockFetch([
        () => json({ upload_url: presigned, public_url: publicUrl }),
        () => new Response(null, { status: 200 }),
      ]);
      const result = await makeClient(fetch).media.upload(new ArrayBuffer(4), fileType);
      expect(JSON.parse(calls[0]!.body!).file_type).toBe(fileType);
      expect(calls[1]!.headers.get("content-type")).toBe(contentType);
      expect(result.contentType).toBe(contentType);
    }
  });

  test("accepts Blob and Buffer bodies", async () => {
    const { fetch, calls } = mockFetch((_call, index) =>
      index % 2 === 0 ? json({ upload_url: presigned, public_url: publicUrl }) : new Response(null, { status: 200 }),
    );
    const client = makeClient(fetch);
    await client.media.upload(new Blob([new Uint8Array([1, 2])]), "mp3");
    await client.media.upload(Buffer.from("RIFF"), "wav");
    expect(calls[1]!.rawBody).toBeInstanceOf(Blob);
    expect(calls[3]!.rawBody).toBeInstanceOf(Uint8Array);
  });

  test("rejects unsupported file types and data before any request", async () => {
    const { fetch, calls } = mockFetch(() => json({}));
    const client = makeClient(fetch);
    await expect(client.media.upload(new Uint8Array(1), "gif")).rejects.toBeInstanceOf(GmiConfigError);
    await expect(client.media.upload("not bytes" as never, "png")).rejects.toBeInstanceOf(GmiConfigError);
    expect(calls).toHaveLength(0);
  });

  test("a non-OK PUT throws GmiApiError with the storage error body", async () => {
    const { fetch } = mockFetch([
      () => json({ upload_url: presigned, public_url: publicUrl }),
      () => new Response("<Error><Code>SignatureDoesNotMatch</Code></Error>", { status: 403 }),
    ]);
    const error = (await makeClient(fetch)
      .media.upload(new Uint8Array(1), "png")
      .catch((e: unknown) => e)) as GmiApiError;
    expect(error).toBeInstanceOf(GmiApiError);
    expect(error.status).toBe(403);
    expect(String(error.body)).toContain("SignatureDoesNotMatch");
  });

  test("a malformed /upload-url response is rejected", async () => {
    const { fetch } = mockFetch(() => json({ url: "nope" }));
    await expect(makeClient(fetch).media.upload(new Uint8Array(1), "png")).rejects.toThrow(/upload_url/);
  });

  test("does not leak presigned query parameters in API, timeout, or connection errors", async () => {
    const secretUrl = "https://storage.googleapis.com/bucket/a.png?X-Goog-Algorithm=GOOG4&X-Goog-Signature=TOPSECRET";
    const apiMock = mockFetch([
      () => json({ upload_url: secretUrl, public_url: publicUrl }),
      () => new Response("denied", { status: 403 }),
    ]);
    const apiErr = (await makeClient(apiMock.fetch, { maxRetries: 0 })
      .media.upload(new Uint8Array(1), "png")
      .catch((e: unknown) => e)) as GmiApiError;
    expect(apiErr).toBeInstanceOf(GmiApiError);
    expect(apiErr.url).toBe("https://storage.googleapis.com/bucket/a.png");
    expect(JSON.stringify(apiErr)).not.toContain("TOPSECRET");

    const connMock = mockFetch([
      () => json({ upload_url: secretUrl, public_url: publicUrl }),
      () => {
        throw new TypeError("socket closed");
      },
    ]);
    const connErr = (await makeClient(connMock.fetch, { maxRetries: 0 })
      .media.upload(new Uint8Array(1), "png")
      .catch((e: unknown) => e)) as GmiConnectionError;
    expect(connErr).toBeInstanceOf(GmiConnectionError);
    expect(connErr.message).toContain("https://storage.googleapis.com/bucket/a.png");
    expect(connErr.message).not.toContain("TOPSECRET");
  });

  test("propagates upload response body read failures instead of resolving success", async () => {
    const brokenBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new TypeError("stream dropped"));
      },
    });
    const { fetch } = mockFetch([
      () => json({ upload_url: presigned, public_url: publicUrl }),
      () => new Response(brokenBody, { status: 200 }),
    ]);
    await expect(makeClient(fetch, { maxRetries: 0 }).media.upload(new Uint8Array(1), "png")).rejects.toBeInstanceOf(
      GmiConnectionError,
    );
  });
});

describe("media retry safety and polling deadline enforcement", () => {
  test("POST /requests defaults to 0 retries to prevent duplicate paid jobs, while allowing opt-in", async () => {
    const failing = mockFetch(() => {
      throw new TypeError("connection reset");
    });
    await expect(
      makeClient(failing.fetch, { maxRetries: 2 }).media.requests.create({ model: "Veo3", payload: { prompt: "hi" } }),
    ).rejects.toBeInstanceOf(GmiConnectionError);
    expect(failing.calls).toHaveLength(1);

    const optIn = mockFetch([
      () => {
        throw new TypeError("connection reset");
      },
      () => json(req("queued")),
    ]);
    const created = await makeClient(optIn.fetch, { maxRetries: 0 }).media.requests.create(
      { model: "Veo3", payload: { prompt: "hi" } },
      { maxRetries: 1 },
    );
    expect(created.status).toBe("queued");
    expect(optIn.calls).toHaveLength(2);
  });

  test("run keeps POST /requests non-retried by default while polling GET still retries", async () => {
    const { fetch, calls } = mockFetch([
      () => json(req("queued")),
      () => json({}, { status: 503 }),
      () => json(req("success", { outcome: { video_url: "https://example.com/v.mp4" } })),
    ]);
    const done = await makeClient(fetch, { maxRetries: 2 }).media.requests.run(
      { model: "Veo3", payload: { prompt: "hi" } },
      { ...fast },
    );
    expect(done.status).toBe("success");
    expect(calls.map((c) => c.method)).toEqual(["POST", "GET", "GET"]);
  });

  test("wait enforces timeoutMs even during a slow async onUpdate callback", async () => {
    const { fetch } = mockFetch(() => json(req("success", { outcome: { video_url: "https://example.com/v.mp4" } })));
    await expect(
      makeClient(fetch).media.requests.wait("req-1", {
        ...fast,
        timeoutMs: 15,
        onUpdate: () => new Promise((resolve) => setTimeout(resolve, 80)),
      }),
    ).rejects.toBeInstanceOf(GmiTimeoutError);
  });
});
