/**
 * Generate a video with Seedance, logging status changes while polling.
 * Press Ctrl+C to stop waiting (the job keeps running server-side).
 *
 *   GMI_API_KEY=... bun examples/video-generation.ts
 */
// In your project: import { GmiClient, GmiJobFailedError, ... } from "gmicloud-sdk";
import { GmiAbortError, GmiClient, GmiJobFailedError, GmiTimeoutError, type SeedanceVideoPayload } from "../src/index.js";

const client = new GmiClient();
const controller = new AbortController();
process.on("SIGINT", () => controller.abort());

// Check the model's accepted parameters first:
//   const detail = await client.media.models.get("seedance-2-0-260128");
//   console.log(detail.parameters);

try {
  let lastStatus = "";
  const result = await client.video.generate<SeedanceVideoPayload>(
    {
      model: "seedance-2-0-260128",
      prompt: "A lighthouse on a cliff during a storm, waves crashing, cinematic drone shot",
    },
    {
      pollIntervalMs: 3_000,
      maxPollIntervalMs: 15_000,
      timeoutMs: 15 * 60_000,
      signal: controller.signal,
      onUpdate: (request) => {
        if (request.status !== lastStatus) console.log(`[${request.request_id}] ${request.status}`);
        lastStatus = request.status;
      },
    },
  );
  console.log("video:", result.url);
  console.log("all artifacts:", result.urls);
} catch (error) {
  if (error instanceof GmiJobFailedError) console.error("generation failed:", error.request.error ?? error.status);
  else if (error instanceof GmiTimeoutError) console.error("still running; poll later with client.media.requests.get(id)");
  else if (error instanceof GmiAbortError) console.error("stopped waiting");
  else throw error;
  process.exitCode = 1;
}
