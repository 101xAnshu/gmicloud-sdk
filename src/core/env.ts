interface RuntimeGlobals {
  process?: { env?: Record<string, string | undefined> };
  Deno?: { env?: { get?(key: string): string | undefined } };
}

/**
 * Reads an environment variable without assuming Node.js. Works in Node, Bun, and Deno
 * (with or without `--allow-env`), and returns `undefined` in browsers and edge runtimes.
 */
export function readEnv(name: string): string | undefined {
  const runtime = globalThis as RuntimeGlobals;
  try {
    const value = runtime.process?.env?.[name];
    if (typeof value === "string" && value.trim()) return value.trim();
  } catch {
    // Some sandboxes expose a `process.env` proxy that throws on access.
  }
  try {
    const value = runtime.Deno?.env?.get?.(name);
    if (typeof value === "string" && value.trim()) return value.trim();
  } catch {
    // Deno throws PermissionDenied without --allow-env.
  }
  return undefined;
}
