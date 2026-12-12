import type { MediaRequest, MediaRequestStatus } from "./types/media.js";

const GMI_ERROR_BRAND = Symbol.for("gmicloud-sdk.error.brand");

interface BrandedError {
  [GMI_ERROR_BRAND]?: readonly string[];
}

interface ErrorConstructorWithKind {
  errorKind?: string;
}

function collectErrorKinds(ctor: unknown): string[] {
  const kinds: string[] = [];
  let current: unknown = ctor;
  while (typeof current === "function") {
    const kind = (current as ErrorConstructorWithKind).errorKind;
    if (typeof kind === "string" && !kinds.includes(kind)) kinds.push(kind);
    current = Object.getPrototypeOf(current);
  }
  return kinds;
}

/** Strips userinfo, query parameters, and fragments from a URL before including it in errors. */
export function sanitizeDiagnosticUrl(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return rawUrl.split(/[?#]/, 1)[0];
  }
}

/** Cross-format type guard that works even when ESM and CommonJS copies are mixed. */
export function isGmiError(value: unknown): value is GmiError {
  return value instanceof GmiError;
}

/** Base class for every error thrown by the SDK. */
export class GmiError extends Error {
  static readonly errorKind: string = "GmiError";
  override name = "GmiError";

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    Object.setPrototypeOf(this, new.target.prototype);
    Object.defineProperty(this, GMI_ERROR_BRAND, {
      value: collectErrorKinds(new.target),
      enumerable: false,
      configurable: false,
      writable: false,
    });
  }

  static override [Symbol.hasInstance](this: ErrorConstructorWithKind, instance: unknown): boolean {
    if (Function.prototype[Symbol.hasInstance].call(this, instance)) return true;
    if (typeof instance !== "object" || instance === null) return false;
    const kinds = (instance as BrandedError)[GMI_ERROR_BRAND];
    return Array.isArray(kinds) && typeof this.errorKind === "string" && kinds.includes(this.errorKind);
  }
}

/** Invalid client or call configuration, such as a missing API key. */
export class GmiConfigError extends GmiError {
  static override readonly errorKind = "GmiConfigError";
  override name = "GmiConfigError";
}

/** The request never produced an HTTP response (DNS, TCP, TLS, or a dropped connection). */
export class GmiConnectionError extends GmiError {
  static override readonly errorKind = "GmiConnectionError";
  override name = "GmiConnectionError";
}

/** A request or a polling loop exceeded its time budget. */
export class GmiTimeoutError extends GmiError {
  static override readonly errorKind = "GmiTimeoutError";
  override name = "GmiTimeoutError";
  readonly timeoutMs: number | undefined;

  constructor(message: string, options?: { cause?: unknown; timeoutMs?: number }) {
    super(message, options);
    this.timeoutMs = options?.timeoutMs;
  }
}

/** The caller's `AbortSignal` fired (or `stream.abort()` was called). */
export class GmiAbortError extends GmiError {
  static override readonly errorKind = "GmiAbortError";
  override name = "GmiAbortError";

  constructor(message = "The request was aborted.", options?: { cause?: unknown }) {
    super(message, options);
  }
}

/** A streaming response contained malformed data or an in-band error event. */
export class GmiStreamError extends GmiError {
  static override readonly errorKind = "GmiStreamError";
  override name = "GmiStreamError";
  readonly body: unknown;

  constructor(message: string, options?: { cause?: unknown; body?: unknown }) {
    super(message, options);
    this.body = options?.body;
  }
}

export interface GmiApiErrorInit {
  status: number;
  message?: string;
  body?: unknown;
  headers?: Headers;
  code?: string;
  requestId?: string;
  retryAfterMs?: number;
  method?: string;
  url?: string;
}

/** The server answered with a non-2xx HTTP status. */
export class GmiApiError extends GmiError {
  static override readonly errorKind: string = "GmiApiError";
  override name = "GmiApiError";
  readonly status: number;
  readonly code: string | undefined;
  readonly requestId: string | undefined;
  readonly body: unknown;
  readonly headers: Headers;
  readonly retryAfterMs: number | undefined;
  readonly method: string | undefined;
  readonly url: string | undefined;

  constructor(init: GmiApiErrorInit) {
    const detail = init.message ?? extractErrorMessage(init.body);
    super(`GMI API error ${init.status}${detail ? `: ${detail}` : ""}`);
    this.status = init.status;
    this.body = init.body;
    this.headers = init.headers ?? new Headers();
    this.code = init.code ?? extractErrorCode(init.body);
    this.requestId = init.requestId ?? extractRequestId(this.headers);
    this.retryAfterMs = init.retryAfterMs;
    this.method = init.method;
    this.url = sanitizeDiagnosticUrl(init.url);
  }

  /** Builds the most specific error subclass for an HTTP status. */
  static fromResponse(init: GmiApiErrorInit): GmiApiError {
    if (init.status === 401 || init.status === 403) return new GmiAuthError(init);
    if (init.status === 429) return new GmiRateLimitError(init);
    return new GmiApiError(init);
  }
}

/** 401 Unauthorized or 403 Forbidden. Check the API key and `X-Organization-ID`. */
export class GmiAuthError extends GmiApiError {
  static override readonly errorKind = "GmiAuthError";
  override name = "GmiAuthError";
}

/** 429 Too Many Requests. `retryAfterMs` carries the server's `Retry-After` hint when present. */
export class GmiRateLimitError extends GmiApiError {
  static override readonly errorKind = "GmiRateLimitError";
  override name = "GmiRateLimitError";
}

/** A media request reached a terminal failure status (`failed` or `cancelled`). */
export class GmiJobFailedError extends GmiError {
  static override readonly errorKind = "GmiJobFailedError";
  override name = "GmiJobFailedError";
  readonly request: MediaRequest;
  readonly requestId: string;
  readonly status: MediaRequestStatus;

  constructor(request: MediaRequest) {
    const detail = extractErrorMessage(request.error);
    super(
      `Media request ${request.request_id} for model ${request.model} ended with status "${request.status}"${
        detail ? `: ${detail}` : ""
      }`,
    );
    this.request = request;
    this.requestId = request.request_id;
    this.status = request.status;
  }
}

const MAX_MESSAGE_LENGTH = 500;

function truncate(value: string): string {
  const trimmed = value.trim();
  return trimmed.length > MAX_MESSAGE_LENGTH ? `${trimmed.slice(0, MAX_MESSAGE_LENGTH)}…` : trimmed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Pulls a human-readable message out of the error body shapes GMI and OpenAI-compatible servers return. */
export function extractErrorMessage(body: unknown): string | undefined {
  if (body == null) return undefined;
  if (typeof body === "string") return body.trim() ? truncate(body) : undefined;
  if (!isRecord(body)) return truncate(String(body));
  const error = body.error;
  if (typeof error === "string" && error.trim()) return truncate(error);
  if (isRecord(error) && typeof error.message === "string") return truncate(error.message);
  for (const key of ["message", "detail", "msg", "error_message", "reason"]) {
    const value = body[key];
    if (typeof value === "string" && value.trim()) return truncate(value);
  }
  if (Array.isArray(body.detail)) return truncate(JSON.stringify(body.detail));
  return undefined;
}

function extractErrorCode(body: unknown): string | undefined {
  if (!isRecord(body)) return undefined;
  const candidates = [isRecord(body.error) ? body.error.code : undefined, body.code, isRecord(body.error) ? body.error.type : undefined];
  for (const value of candidates) {
    if (typeof value === "string" && value) return value;
    if (typeof value === "number") return String(value);
  }
  return undefined;
}

function extractRequestId(headers: Headers): string | undefined {
  return headers.get("x-request-id") ?? headers.get("x-gmi-request-id") ?? headers.get("request-id") ?? undefined;
}
