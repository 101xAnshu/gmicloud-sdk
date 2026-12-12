import { GmiAbortError } from "../errors.js";

export interface LinkedSignal {
  signal: AbortSignal;
  cleanup(): void;
}

/**
 * Combines several signals into one that aborts when any input aborts.
 * `AbortSignal.any` is not available on Node 18, so this is implemented by hand.
 */
export function linkSignals(...signals: Array<AbortSignal | undefined>): LinkedSignal {
  const controller = new AbortController();
  const active = signals.filter((s): s is AbortSignal => s !== undefined);
  const listeners: Array<() => void> = [];
  const cleanup = () => {
    for (const remove of listeners.splice(0)) remove();
  };
  for (const signal of active) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      cleanup();
      return { signal: controller.signal, cleanup };
    }
    const onAbort = () => {
      controller.abort(signal.reason);
      cleanup();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    listeners.push(() => signal.removeEventListener("abort", onAbort));
  }
  return { signal: controller.signal, cleanup };
}

/** Resolves after `ms`, or rejects with `GmiAbortError` as soon as `signal` aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new GmiAbortError(undefined, { cause: signal.reason }));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new GmiAbortError(undefined, { cause: signal?.reason }));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Races an async operation against an AbortSignal, cleaning up listeners when either settles. */
export function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new GmiAbortError(undefined, { cause: signal.reason }));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new GmiAbortError(undefined, { cause: signal.reason }));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}
