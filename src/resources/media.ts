import { linkSignals, raceWithSignal, sleep } from "../core/abort.js";
import type { HttpClient, RequestOptions } from "../core/http.js";
import { GmiAbortError, GmiConfigError, GmiError, GmiJobFailedError, GmiTimeoutError } from "../errors.js";
import type {
  MediaModelDetail,
  MediaModelList,
  MediaPayload,
  MediaRequest,
  MediaRequestCreateParams,
  MediaRequestListParams,
  UploadData,
  UploadFileType,
  UploadResult,
  UploadUrlResponse,
} from "../types/media.js";
import { UPLOAD_CONTENT_TYPES, isFailureStatus, isSuccessStatus, normalizeUploadFileType } from "../utils.js";

export interface WaitOptions {
  /** Delay before the first re-poll, in milliseconds. Default `2000`. */
  pollIntervalMs?: number;
  /** Upper bound for the poll delay after backoff. Default `10_000`. */
  maxPollIntervalMs?: number;
  /** Multiplier applied to the delay after each poll. Default `1.5`; use `1` for a fixed interval. */
  backoffFactor?: number;
  /** Total polling budget in milliseconds. Default `300_000`. `0` or `Infinity` waits forever. */
  timeoutMs?: number;
  /** Stops polling and rejects with `GmiAbortError`. */
  signal?: AbortSignal;
  /** Called with every observed request state, including the initial one from `run`. */
  onUpdate?: (request: MediaRequest) => void | Promise<void>;
  /** Options applied to each underlying HTTP call (create and every poll). */
  requestOptions?: Omit<RequestOptions, "signal">;
}

const DEFAULT_POLL_INTERVAL_MS = 2_000;
const DEFAULT_MAX_POLL_INTERVAL_MS = 10_000;
const DEFAULT_BACKOFF_FACTOR = 1.5;
const DEFAULT_WAIT_TIMEOUT_MS = 300_000;
const DEFAULT_UPLOAD_TIMEOUT_MS = 300_000;

function withOptions(options: RequestOptions | undefined): { options?: RequestOptions } {
  return options ? { options } : {};
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new GmiConfigError(`\`${name}\` must be a non-empty string.`);
  return value;
}

export class MediaModels {
  readonly #http: HttpClient;

  constructor(http: HttpClient) {
    this.#http = http;
  }

  /** `GET /models`: IDs of every media model available to your key. */
  list(options?: RequestOptions): Promise<MediaModelList> {
    return this.#http.json<MediaModelList>({ method: "GET", path: "/models", ...withOptions(options) });
  }

  /** `GET /models/{model_id}`: description, parameter schema, and pricing for one model. */
  get(modelId: string, options?: RequestOptions): Promise<MediaModelDetail> {
    requireString(modelId, "modelId");
    return this.#http.json<MediaModelDetail>({
      method: "GET",
      path: `/models/${encodeURIComponent(modelId)}`,
      ...withOptions(options),
    });
  }
}

export class MediaRequests {
  readonly #http: HttpClient;

  constructor(http: HttpClient) {
    this.#http = http;
  }

  /**
   * `POST /requests`. Sync models (some TTS and image models) may already return
   * `status: "success"` with an `outcome`; async models return `queued` / `dispatched`.
   * Defaults to `maxRetries: 0` to prevent duplicate paid media jobs unless explicitly overridden.
   */
  create<P extends MediaPayload = MediaPayload>(
    input: MediaRequestCreateParams<P>,
    options?: RequestOptions,
  ): Promise<MediaRequest<P>> {
    requireString(input?.model, "model");
    if (!input.payload || typeof input.payload !== "object") throw new GmiConfigError("`payload` must be an object.");
    const createOptions: RequestOptions = {
      ...options,
      maxRetries: options?.maxRetries ?? 0,
    };
    return this.#http.json<MediaRequest<P>>({
      method: "POST",
      path: "/requests",
      body: { model: input.model, payload: input.payload },
      options: createOptions,
    });
  }

  /** `GET /requests/{request_id}`. Returns the current state without throwing on failure statuses. */
  get(requestId: string, options?: RequestOptions): Promise<MediaRequest> {
    requireString(requestId, "requestId");
    return this.#http.json<MediaRequest>({
      method: "GET",
      path: `/requests/${encodeURIComponent(requestId)}`,
      ...withOptions(options),
    });
  }

  /** `GET /requests`, optionally filtered by `model_id`. */
  async list(params: MediaRequestListParams = {}, options?: RequestOptions): Promise<MediaRequest[]> {
    const body = await this.#http.json<unknown>({
      method: "GET",
      path: "/requests",
      query: params,
      ...withOptions(options),
    });
    return normalizeRequestList(body);
  }

  /**
   * Polls `GET /requests/{id}` until the request is terminal. Resolves with the successful
   * request; rejects with `GmiJobFailedError` on `failed` / `cancelled`, `GmiTimeoutError`
   * when `timeoutMs` elapses, and `GmiAbortError` when `signal` aborts.
   */
  wait(requestId: string, options: WaitOptions = {}): Promise<MediaRequest> {
    requireString(requestId, "requestId");
    return this.#poll(requestId, options, false);
  }

  /**
   * Submits a request and waits for its result. Returns immediately if the create call is
   * already terminal; otherwise polls like `wait`. `timeoutMs` bounds the polling phase.
   */
  async run<P extends MediaPayload = MediaPayload>(
    input: MediaRequestCreateParams<P>,
    options: WaitOptions = {},
  ): Promise<MediaRequest> {
    const created = await this.create(input, {
      ...options.requestOptions,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (options.onUpdate) {
      await raceWithSignal(Promise.resolve(options.onUpdate(created)), options.signal);
    }
    if (options.signal?.aborted) throw new GmiAbortError(undefined, { cause: options.signal.reason });
    if (isSuccessStatus(created.status)) return created;
    if (isFailureStatus(created.status)) throw new GmiJobFailedError(created);
    if (typeof created.request_id !== "string" || !created.request_id) {
      throw new GmiError(`POST /requests returned no request_id (status "${String(created.status)}").`);
    }
    return this.#poll(created.request_id, options, true);
  }

  async #poll(requestId: string, options: WaitOptions, delayFirst: boolean): Promise<MediaRequest> {
    const initialDelay = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const factor = options.backoffFactor ?? DEFAULT_BACKOFF_FACTOR;
    const maxDelay = Math.max(initialDelay, options.maxPollIntervalMs ?? DEFAULT_MAX_POLL_INTERVAL_MS);
    const timeoutMs = options.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
    if (!(initialDelay >= 0)) throw new GmiConfigError("`pollIntervalMs` must be >= 0.");
    if (!(factor >= 1)) throw new GmiConfigError("`backoffFactor` must be >= 1.");
    if (!(timeoutMs >= 0)) throw new GmiConfigError("`timeoutMs` must be >= 0.");

    const deadline = new AbortController();
    let timedOut = false;
    const timer =
      timeoutMs > 0 && Number.isFinite(timeoutMs)
        ? setTimeout(() => {
            timedOut = true;
            deadline.abort();
          }, timeoutMs)
        : undefined;
    const linked = linkSignals(options.signal, deadline.signal);
    let last: MediaRequest | undefined;
    let delay = initialDelay;

    try {
      if (delayFirst) {
        await sleep(delay, linked.signal);
        delay = Math.min(delay * factor, maxDelay);
      }
      while (true) {
        last = await this.get(requestId, { ...options.requestOptions, signal: linked.signal });
        if (options.onUpdate) {
          await raceWithSignal(Promise.resolve(options.onUpdate(last)), linked.signal);
        }
        if (linked.signal.aborted) {
          throw new GmiAbortError(undefined, { cause: linked.signal.reason });
        }
        if (isSuccessStatus(last.status)) return last;
        if (isFailureStatus(last.status)) throw new GmiJobFailedError(last);
        await sleep(delay, linked.signal);
        delay = Math.min(delay * factor, maxDelay);
      }
    } catch (error) {
      if (timedOut && !options.signal?.aborted && !(error instanceof GmiJobFailedError)) {
        throw new GmiTimeoutError(
          `Timed out after ${timeoutMs}ms waiting for media request ${requestId}` +
            (last ? ` (last status: "${String(last.status)}")` : ""),
          { cause: error, timeoutMs },
        );
      }
      throw error;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      linked.cleanup();
    }
  }
}

export interface UploadOptions extends RequestOptions {}

export class Media {
  readonly models: MediaModels;
  readonly requests: MediaRequests;
  readonly #http: HttpClient;

  constructor(http: HttpClient) {
    this.#http = http;
    this.models = new MediaModels(http);
    this.requests = new MediaRequests(http);
  }

  /** `POST /upload-url`: returns a pre-signed `upload_url` and the matching `public_url`. */
  async getUploadUrl(fileType: UploadFileType | (string & {}), options?: RequestOptions): Promise<UploadUrlResponse> {
    const normalized = resolveFileType(fileType);
    const response = await this.#http.json<UploadUrlResponse>({
      method: "POST",
      path: "/upload-url",
      body: { file_type: normalized },
      ...withOptions(options),
    });
    if (!response || typeof response.upload_url !== "string" || typeof response.public_url !== "string") {
      throw new GmiError("POST /upload-url did not return `upload_url` and `public_url`.");
    }
    return response;
  }

  /**
   * Uploads bytes through the two-step Upload API and returns the stable `publicUrl` to use
   * in media payloads. The pre-signed `PUT` is sent without GMI credentials. Its timeout
   * defaults to 5 minutes unless `options.timeoutMs` is set.
   */
  async upload(data: UploadData, fileType: UploadFileType | (string & {}), options?: UploadOptions): Promise<UploadResult> {
    if (!(data instanceof Uint8Array || data instanceof ArrayBuffer || isBlob(data))) {
      throw new GmiConfigError("`data` must be a Uint8Array, Buffer, ArrayBuffer, or Blob.");
    }
    const normalized = resolveFileType(fileType);
    const contentType = UPLOAD_CONTENT_TYPES[normalized];
    const { upload_url, public_url } = await this.getUploadUrl(normalized, options);

    await this.#http.raw({
      method: "PUT",
      path: upload_url,
      rawBody: data as BodyInit,
      contentType,
      authenticated: false,
      options: {
        ...options,
        timeoutMs: options?.timeoutMs ?? Math.max(this.#http.config.timeoutMs, DEFAULT_UPLOAD_TIMEOUT_MS),
        // Per-call headers are meant for GMI; never forward them to the storage host.
        headers: {},
      },
    });

    return { publicUrl: public_url, uploadUrl: upload_url, fileType: normalized, contentType };
  }
}

function isBlob(value: unknown): value is Blob {
  return typeof Blob !== "undefined" && value instanceof Blob;
}

function resolveFileType(fileType: string): UploadFileType {
  const normalized = typeof fileType === "string" ? normalizeUploadFileType(fileType) : undefined;
  if (!normalized) {
    throw new GmiConfigError(
      `Unsupported upload file type "${String(fileType)}". Allowed: ${Object.keys(UPLOAD_CONTENT_TYPES).join(", ")}.`,
    );
  }
  return normalized;
}

function normalizeRequestList(body: unknown): MediaRequest[] {
  if (Array.isArray(body)) return body as MediaRequest[];
  if (body && typeof body === "object") {
    for (const key of ["requests", "data", "items", "results"]) {
      const value = (body as Record<string, unknown>)[key];
      if (Array.isArray(value)) return value as MediaRequest[];
    }
  }
  throw new GmiError(
    "Unexpected response shape from GET /requests: expected an array or an object with a requests/data/items/results array.",
  );
}
