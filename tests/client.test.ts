import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  DEFAULT_BASE_URL,
  DEFAULT_MEDIA_BASE_URL,
  GmiClient,
  GmiConfigError,
  GmiError,
  VERSION,
  createGmiClient,
} from "../src/index.js";
import { json, makeClient, mockFetch } from "./helpers.js";

const ENV_KEYS = ["GMI_API_KEY", "GMICLOUD_API_KEY", "GMI_ORG_ID"] as const;
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("GmiClient configuration", () => {
  test("throws a clear GmiConfigError when no API key is available", () => {
    expect(() => new GmiClient()).toThrow(GmiConfigError);
    expect(() => new GmiClient({ apiKey: "   " })).toThrow(/Missing GMI API key/);
    try {
      new GmiClient();
    } catch (error) {
      expect(error).toBeInstanceOf(GmiError);
      expect((error as Error).message).toContain("GMI_API_KEY");
    }
  });

  test("falls back to GMI_API_KEY, then GMICLOUD_API_KEY", async () => {
    const { fetch, calls } = mockFetch(() => json({ object: "list", data: [] }));
    process.env.GMICLOUD_API_KEY = "secondary";
    await new GmiClient({ fetch }).models.list();
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer secondary");

    process.env.GMI_API_KEY = "primary";
    await new GmiClient({ fetch }).models.list();
    expect(calls[1]!.headers.get("authorization")).toBe("Bearer primary");

    await new GmiClient({ fetch, apiKey: "explicit" }).models.list();
    expect(calls[2]!.headers.get("authorization")).toBe("Bearer explicit");
  });

  test("uses the documented default base URLs", async () => {
    const { fetch, calls } = mockFetch([() => json({ object: "list", data: [] }), () => json({ model_ids: [] })]);
    const client = makeClient(fetch);
    expect(client.baseUrl).toBe(DEFAULT_BASE_URL);
    expect(client.mediaBaseUrl).toBe(DEFAULT_MEDIA_BASE_URL);
    await client.models.list();
    await client.media.models.list();
    expect(calls[0]!.url).toBe("https://api.gmi-serving.com/v1/models");
    expect(calls[1]!.url).toBe("https://console.gmicloud.ai/api/v1/ie/requestqueue/apikey/models");
  });

  test("accepts custom base URLs and strips trailing slashes", async () => {
    const { fetch, calls } = mockFetch([() => json({ object: "list", data: [] }), () => json({ model_ids: [] })]);
    const client = makeClient(fetch, { baseUrl: "https://llm.example.com/v9///", mediaBaseUrl: "https://media.example.com/q/" });
    await client.models.list();
    await client.media.models.list();
    expect(calls[0]!.url).toBe("https://llm.example.com/v9/models");
    expect(calls[1]!.url).toBe("https://media.example.com/q/models");
  });

  test("rejects relative base URLs and invalid numeric options", () => {
    const { fetch } = mockFetch(() => json({}));
    expect(() => makeClient(fetch, { baseUrl: "api.gmi-serving.com" })).toThrow(GmiConfigError);
    expect(() => makeClient(fetch, { maxRetries: -1 })).toThrow(GmiConfigError);
    expect(() => makeClient(fetch, { maxRetries: 1.5 })).toThrow(GmiConfigError);
    expect(() => makeClient(fetch, { timeoutMs: -5 })).toThrow(GmiConfigError);
  });

  test("sends X-Organization-ID from options or GMI_ORG_ID, and omits it otherwise", async () => {
    const { fetch, calls } = mockFetch(() => json({ object: "list", data: [] }));
    await makeClient(fetch).models.list();
    expect(calls[0]!.headers.has("x-organization-id")).toBe(false);

    await makeClient(fetch, { organizationId: "org-123" }).models.list();
    expect(calls[1]!.headers.get("x-organization-id")).toBe("org-123");

    process.env.GMI_ORG_ID = "org-env";
    const client = makeClient(fetch);
    expect(client.organizationId).toBe("org-env");
    await client.media.models.list();
    expect(calls[2]!.headers.get("x-organization-id")).toBe("org-env");
  });

  test("merges defaultHeaders and per-request headers, and lets callers remove one", async () => {
    const { fetch, calls } = mockFetch(() => json({ object: "list", data: [] }));
    const client = makeClient(fetch, { defaultHeaders: { "X-Trace": "a", "X-Team": "ml" } });
    await client.models.list({ headers: { "X-Trace": "b", "X-Team": undefined } });
    expect(calls[0]!.headers.get("x-trace")).toBe("b");
    expect(calls[0]!.headers.has("x-team")).toBe(false);
    expect(calls[0]!.headers.get("accept")).toBe("application/json");
  });

  test("does not expose the API key as a public property", () => {
    const { fetch } = mockFetch(() => json({}));
    const client = makeClient(fetch);
    expect(JSON.stringify(Object.entries(client))).not.toContain("test-key");
  });

  test("createGmiClient is an alias and VERSION matches package.json", async () => {
    const { fetch } = mockFetch(() => json({}));
    expect(createGmiClient({ apiKey: "k", fetch })).toBeInstanceOf(GmiClient);
    const pkg = (await import("../package.json")).default as { version: string };
    expect(VERSION).toBe(pkg.version);
  });
});
