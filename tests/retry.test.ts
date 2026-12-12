import { describe, expect, test } from "bun:test";
import {
  GmiAbortError,
  GmiApiError,
  GmiAuthError,
  GmiConnectionError,
  GmiRateLimitError,
  GmiTimeoutError,
} from "../src/index.js";
import { parseRetryAfter, computeBackoff } from "../src/core/retry.js";
import { hangUntilAbort, json, makeClient, mockFetch } from "./helpers.js";

const ok = () => json({ object: "list", data: [] });
const params = { model: "m", messages: [{ role: "user" as const, content: "hi" }] };

describe("retries", () => {
  test("retries 429 and waits for Retry-After", async () => {
    const { fetch, calls } = mockFetch([
      () => json({ error: { message: "slow down" } }, { status: 429, headers: { "retry-after": "0.05" } }),
      ok,
    ]);
    const started = Date.now();
    await makeClient(fetch).models.list();
    expect(calls).toHaveLength(2);
    expect(Date.now() - started).toBeGreaterThanOrEqual(45);
  });

  test("retries 500/502/503/504/408 up to maxRetries, then throws the last error", async () => {
    for (const status of [408, 500, 502, 503, 504]) {
      const { fetch, calls } = mockFetch(() => json({ message: "boom" }, { status }));
      const error = await makeClient(fetch, { maxRetries: 2 })
        .models.list()
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(GmiApiError);
      expect((error as GmiApiError).status).toBe(status);
      expect(calls).toHaveLength(3);
    }
  });

  test("recovers after a transient 5xx on a POST", async () => {
    const { fetch, calls } = mockFetch([() => json({}, { status: 503 }), () => json({ id: "x", choices: [] })]);
    await makeClient(fetch).chat.completions.create(params);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.body).toBe(calls[0]!.body!);
  });

  test("does not retry 400, 401, 403, 404, or 422", async () => {
    for (const status of [400, 401, 403, 404, 422]) {
      const { fetch, calls } = mockFetch(() => json({ error: { message: "nope", code: "bad" } }, { status }));
      const error = await makeClient(fetch).chat.completions.create(params).catch((e: unknown) => e);
      expect(calls).toHaveLength(1);
      expect(error).toBeInstanceOf(GmiApiError);
      expect((error as GmiApiError).code).toBe("bad");
    }
  });

  test("maxRetries: 0 per request disables retries", async () => {
    const { fetch, calls } = mockFetch(() => json({}, { status: 503 }));
    await expect(makeClient(fetch).models.list({ maxRetries: 0 })).rejects.toBeInstanceOf(GmiApiError);
    expect(calls).toHaveLength(1);
  });

  test("retries network errors and wraps them in GmiConnectionError", async () => {
    const failing = mockFetch(() => {
      throw new TypeError("fetch failed");
    });
    await expect(makeClient(failing.fetch, { maxRetries: 1 }).models.list()).rejects.toBeInstanceOf(GmiConnectionError);
    expect(failing.calls).toHaveLength(2);

    const recovering = mockFetch([
      () => {
        throw new TypeError("ECONNRESET");
      },
      ok,
    ]);
    await makeClient(recovering.fetch).models.list();
    expect(recovering.calls).toHaveLength(2);
  });

  test("does not retry when Retry-After exceeds the 60s ceiling", async () => {
    const { fetch, calls } = mockFetch(() => json({}, { status: 429, headers: { "retry-after": "3600" } }));
    const error = await makeClient(fetch).models.list().catch((e: unknown) => e);
    expect(calls).toHaveLength(1);
    expect(error).toBeInstanceOf(GmiRateLimitError);
    expect((error as GmiRateLimitError).retryAfterMs).toBe(3_600_000);
  });
});

describe("timeouts and cancellation", () => {
  test("throws GmiTimeoutError when a request exceeds timeoutMs", async () => {
    const { fetch, calls } = mockFetch(hangUntilAbort);
    const error = await makeClient(fetch, { timeoutMs: 30, maxRetries: 0 }).models.list().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GmiTimeoutError);
    expect((error as GmiTimeoutError).timeoutMs).toBe(30);
    expect(calls).toHaveLength(1);
  });

  test("retries timeouts and honors a per-request timeout override", async () => {
    const { fetch, calls } = mockFetch([hangUntilAbort, ok]);
    await makeClient(fetch, { timeoutMs: 60_000 }).models.list({ timeoutMs: 20 });
    expect(calls).toHaveLength(2);
  });

  test("an AbortSignal cancels an in-flight request without retrying", async () => {
    const { fetch, calls } = mockFetch(hangUntilAbort);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 15);
    await expect(makeClient(fetch).models.list({ signal: controller.signal })).rejects.toBeInstanceOf(GmiAbortError);
    expect(calls).toHaveLength(1);
  });

  test("an AbortSignal interrupts the backoff sleep between retries", async () => {
    const { fetch, calls } = mockFetch(() => json({}, { status: 503, headers: { "retry-after": "30" } }));
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    const started = Date.now();
    await expect(makeClient(fetch).models.list({ signal: controller.signal })).rejects.toBeInstanceOf(GmiAbortError);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(calls).toHaveLength(1);
  });

  test("an already-aborted signal fails fast with no request", async () => {
    const { fetch, calls } = mockFetch(ok);
    await expect(makeClient(fetch).models.list({ signal: AbortSignal.abort() })).rejects.toBeInstanceOf(GmiAbortError);
    expect(calls).toHaveLength(0);
  });
});

describe("error mapping", () => {
  test("401/403 become GmiAuthError, 429 GmiRateLimitError, with parsed fields", async () => {
    const { fetch } = mockFetch([
      () => json({ error: { message: "invalid key", code: "unauthorized" } }, { status: 401, headers: { "x-request-id": "req-1" } }),
      () => json({ detail: "forbidden org" }, { status: 403 }),
      () => json({ message: "rate limited" }, { status: 429, headers: { "retry-after": "1000" } }),
    ]);
    const client = makeClient(fetch, { maxRetries: 0 });
    const e401 = (await client.models.list().catch((e: unknown) => e)) as GmiAuthError;
    expect(e401).toBeInstanceOf(GmiAuthError);
    expect(e401.status).toBe(401);
    expect(e401.code).toBe("unauthorized");
    expect(e401.requestId).toBe("req-1");
    expect(e401.message).toContain("invalid key");
    expect(e401.headers.get("x-request-id")).toBe("req-1");
    expect(e401.body).toEqual({ error: { message: "invalid key", code: "unauthorized" } });

    const e403 = (await client.models.list().catch((e: unknown) => e)) as GmiAuthError;
    expect(e403).toBeInstanceOf(GmiAuthError);
    expect(e403.message).toContain("forbidden org");

    const e429 = (await client.models.list().catch((e: unknown) => e)) as GmiRateLimitError;
    expect(e429).toBeInstanceOf(GmiRateLimitError);
    expect(e429.retryAfterMs).toBe(1_000_000);
  });

  test("keeps plain-text error bodies", async () => {
    const { fetch } = mockFetch(() => new Response("upstream exploded", { status: 400 }));
    const error = (await makeClient(fetch).models.list().catch((e: unknown) => e)) as GmiApiError;
    expect(error.body).toBe("upstream exploded");
    expect(error.message).toBe("GMI API error 400: upstream exploded");
  });
});

describe("retry helpers", () => {
  test("parseRetryAfter handles seconds, HTTP-dates, retry-after-ms, and junk", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(parseRetryAfter(new Headers({ "retry-after": "2" }), now)).toBe(2000);
    expect(parseRetryAfter(new Headers({ "retry-after": "Thu, 01 Jan 2026 00:00:05 GMT" }), now)).toBe(5000);
    expect(parseRetryAfter(new Headers({ "retry-after": "Wed, 31 Dec 2025 00:00:00 GMT" }), now)).toBe(0);
    expect(parseRetryAfter(new Headers({ "retry-after-ms": "250", "retry-after": "9" }), now)).toBe(250);
    expect(parseRetryAfter(new Headers({ "retry-after": "soon" }), now)).toBeUndefined();
    expect(parseRetryAfter(new Headers(), now)).toBeUndefined();
  });

  test("computeBackoff grows exponentially, is capped, and jitters downward by at most 25%", () => {
    const config = { initialDelayMs: 500, maxDelayMs: 8000 };
    expect(computeBackoff(0, config, () => 0)).toBe(500);
    expect(computeBackoff(2, config, () => 0)).toBe(2000);
    expect(computeBackoff(10, config, () => 0)).toBe(8000);
    expect(computeBackoff(1, config, () => 1)).toBe(750);
  });
});
