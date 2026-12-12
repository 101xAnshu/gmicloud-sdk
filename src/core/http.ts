import {
  GmiAbortError,
  GmiApiError,
  GmiConnectionError,
  GmiError,
  GmiTimeoutError,
  sanitizeDiagnosticUrl,
} from "../errors.js";
import { sleep } from "./abort.js";
import { MAX_RETRY_AFTER_MS, RETRYABLE_STATUSES, computeBackoff, parseRetryAfter } from "./retry.js";

/** Per-call overrides accepted by every SDK method. */
export interface RequestOptions {
  /** Cancels the call. Aborting rejects with `GmiAbortError` and stops any pending retry. */
  signal?: AbortSignal;
  /**
   * Timeout for each HTTP attempt, in milliseconds. For streaming calls it covers the wait
   * for response headers; the stream body is bounded only by `signal`. `0` disables it.
   */
  timeoutMs?: number;
  /** Retries after the first attempt. `0` disables retries for this call. */
  maxRetries?: number;
  /** Extra headers. A value of `undefined` removes a header the SDK would otherwise send. */
  headers?: Record<string, string | undefined>;
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface HttpClientConfig {
  baseUrl: string;
  apiKey: string;
  organizationId: string | undefined;
  fetch: FetchLike;
  timeoutMs: number;
  maxRetries: number;
  retryInitialDelayMs: number;
  retryMaxDelayMs: number;
  defaultHeaders: Record<string, string>;
}

export type QueryValue = string | number | boolean | null | undefined;

export interface HttpRequest {
  method: "GET" | "POST" | "PUT" | "DELETE" | "PATCH";
  /** Path relative to `baseUrl`, or an absolute `http(s)://` URL. */
  path: string;
  query?: Record<string, QueryValue>;
  /** JSON-serialized request body. */
  body?: unknown;
  /** Raw request body, sent as-is. Takes precedence over `body`. */
  rawBody?: BodyInit;
  contentType?: string;
  /** Send `Authorization` / `X-Organization-ID` / default headers. Defaults to `true`. */
  authenticated?: boolean;
  /** Expect `text/event-stream` and return the live `Response`. */
  stream?: boolean;
  options?: RequestOptions;
}

/** A successful streaming response together with the controller that owns its connection. */
export interface StreamingResponse {
  response: Response;
  controller: AbortController;
  /** Detaches the caller's abort listener. Call once the stream is finished. */
  release(): void;
}

export class HttpClient {
  readonly config: HttpClientConfig;

  constructor(config: HttpClientConfig) {
    this.config = config;
  }

  async json<T>(request: HttpRequest): Promise<T> {
    return this.execute(request, async (response) => (await parseJsonBody(response, request)) as T);
  }

  async stream(request: HttpRequest): Promise<StreamingResponse> {
    return this.execute({ ...request, stream: true }, async (response, controller, release) => {
      if (!response.body) {
        release();
        throw new GmiError("The server returned an empty body for a streaming request.");
      }
      return { response, controller, release };
    });
  }

  async raw(request: HttpRequest): Promise<Response> {
    return this.execute(request, async (response) => {
      // Drain the body so connection reuse works and mid-transfer failures propagate.
      await response.arrayBuffer();
      return response;
    });
  }

  buildUrl(path: string, query?: Record<string, QueryValue>): string {
    const base = /^https?:\/\//i.test(path) ? path : `${this.config.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
    if (!query) return base;
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue;
      params.append(key, String(value));
    }
    const qs = params.toString();
    if (!qs) return base;
    return `${base}${base.includes("?") ? "&" : "?"}${qs}`;
  }

  private buildHeaders(request: HttpRequest): Headers {
    const headers = new Headers();
    const authenticated = request.authenticated !== false;
    if (authenticated) {
      for (const [key, value] of Object.entries(this.config.defaultHeaders)) headers.set(key, value);
      headers.set("Accept", request.stream ? "text/event-stream" : "application/json");
      headers.set("Authorization", `Bearer ${this.config.apiKey}`);
      if (this.config.organizationId) headers.set("X-Organization-ID", this.config.organizationId);
    }
    if (request.rawBody !== undefined) {
      if (request.contentType) headers.set("Content-Type", request.contentType);
    } else if (request.body !== undefined) {
      headers.set("Content-Type", "application/json");
    }
    for (const [key, value] of Object.entries(request.options?.headers ?? {})) {
      if (value === undefined) headers.delete(key);
      else headers.set(key, value);
    }
    return headers;
  }

  private async execute<R>(
    request: HttpRequest,
    onSuccess: (response: Response, controller: AbortController, release: () => void) => Promise<R>,
  ): Promise<R> {
    const options = request.options ?? {};
    const maxRetries = options.maxRetries ?? this.config.maxRetries;
    const timeoutMs = options.timeoutMs ?? this.config.timeoutMs;
    const userSignal = options.signal;
    const url = this.buildUrl(request.path, request.query);
    const safeUrl = sanitizeDiagnosticUrl(url) ?? url;
    const headers = this.buildHeaders(request);
    const body = request.rawBody ?? (request.body !== undefined ? JSON.stringify(request.body) : undefined);

    if (!Number.isInteger(maxRetries) || maxRetries < 0) {
      throw new GmiError(`maxRetries must be a non-negative integer, got ${String(maxRetries)}`);
    }

    for (let attempt = 0; ; attempt++) {
      if (userSignal?.aborted) throw new GmiAbortError(undefined, { cause: userSignal.reason });

      const controller = new AbortController();
      let timedOut = false;
      const timer =
        timeoutMs > 0 && Number.isFinite(timeoutMs)
          ? setTimeout(() => {
              timedOut = true;
              controller.abort();
            }, timeoutMs)
          : undefined;
      const onUserAbort = () => controller.abort(userSignal?.reason);
      userSignal?.addEventListener("abort", onUserAbort, { once: true });
      const clearTimer = () => {
        if (timer !== undefined) clearTimeout(timer);
      };
      const release = () => {
        clearTimer();
        userSignal?.removeEventListener("abort", onUserAbort);
      };

      const canRetry = attempt < maxRetries;
      const transportError = (cause: unknown): GmiError => {
        if (userSignal?.aborted) return new GmiAbortError(undefined, { cause });
        if (timedOut) {
          return new GmiTimeoutError(`Request timed out after ${timeoutMs}ms: ${request.method} ${safeUrl}`, {
            cause,
            timeoutMs,
          });
        }
        if (cause instanceof GmiError) return cause;
        const reason = cause instanceof Error ? cause.message : String(cause);
        return new GmiConnectionError(`Connection error: ${request.method} ${safeUrl}: ${reason}`, { cause });
      };
      const retryableTransport = (error: GmiError) =>
        error instanceof GmiTimeoutError || error instanceof GmiConnectionError;

      let response: Response;
      try {
        response = await this.config.fetch(url, { method: request.method, headers, body, signal: controller.signal });
      } catch (cause) {
        release();
        const error = transportError(cause);
        if (canRetry && retryableTransport(error)) {
          await sleep(this.backoff(attempt), userSignal);
          continue;
        }
        throw error;
      }

      if (!response.ok) {
        let errorBody: unknown;
        try {
          errorBody = await readErrorBody(response);
        } catch (cause) {
          release();
          const error = transportError(cause);
          if (error instanceof GmiAbortError) throw error;
          errorBody = undefined;
        }
        release();
        const retryAfterMs = parseRetryAfter(response.headers);
        const error = GmiApiError.fromResponse({
          status: response.status,
          body: errorBody,
          headers: response.headers,
          retryAfterMs,
          method: request.method,
          url: safeUrl,
        });
        const retryAfterTooLong = retryAfterMs !== undefined && retryAfterMs > MAX_RETRY_AFTER_MS;
        if (canRetry && RETRYABLE_STATUSES.has(response.status) && !retryAfterTooLong) {
          await sleep(retryAfterMs ?? this.backoff(attempt), userSignal);
          continue;
        }
        throw error;
      }

      if (request.stream) {
        // The body outlives this function: keep the caller's abort wired to the connection.
        clearTimer();
        try {
          return await onSuccess(response, controller, release);
        } catch (error) {
          release();
          throw error;
        }
      }

      try {
        return await onSuccess(response, controller, release);
      } catch (cause) {
        const error = cause instanceof GmiError && !(cause instanceof GmiAbortError) ? cause : transportError(cause);
        if (canRetry && retryableTransport(error)) {
          release();
          await sleep(this.backoff(attempt), userSignal);
          continue;
        }
        throw error;
      } finally {
        release();
      }
    }
  }

  private backoff(attempt: number): number {
    return computeBackoff(attempt, {
      initialDelayMs: this.config.retryInitialDelayMs,
      maxDelayMs: this.config.retryMaxDelayMs,
    });
  }
}

async function readErrorBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function parseJsonBody(response: Response, request: HttpRequest): Promise<unknown> {
  const text = await response.text();
  if (!text.trim()) return undefined;
  try {
    return JSON.parse(text);
  } catch (cause) {
    const safePath = sanitizeDiagnosticUrl(request.path) ?? request.path;
    throw new GmiError(
      `Expected a JSON response from ${request.method} ${safePath} but could not parse it: ${text.slice(0, 200)}`,
      { cause },
    );
  }
}
