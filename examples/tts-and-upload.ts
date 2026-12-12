/**
 * Text-to-speech with Inworld, then upload a local file through the two-step Upload API.
 *
 *   GMI_API_KEY=... bun examples/tts-and-upload.ts ./reference.png
 */
import { readFile } from "node:fs/promises";
// In your project: import { GmiClient, inferUploadFileType } from "gmicloud-sdk";
import { GmiClient, inferUploadFileType } from "../src/index.js";

const client = new GmiClient();

// inworld-tts-2 is synchronous: POST /requests already returns the finished audio.
const speech = await client.audio.speak({
  model: "inworld-tts-2",
  text: "Hello from the GMI Cloud TypeScript SDK.",
  voice_id: "Dennis",
});
console.log("audio:", speech.url);

const path = process.argv[2];
if (path) {
  const fileType = inferUploadFileType(path);
  if (!fileType) throw new Error(`Unsupported file extension: ${path} (use jpeg, jpg, png, mp4, mp3, or wav)`);
  const bytes = await readFile(path); // a Buffer, which is a Uint8Array
  const upload = await client.media.upload(bytes, fileType);
  console.log("uploaded:", upload.publicUrl);
  // Use upload.publicUrl in a payload, e.g. Seedance `reference_images: [upload.publicUrl]`.
}
