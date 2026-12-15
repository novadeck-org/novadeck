import type { TranscriptDecoder } from "@novadeck/harness-core/harness"
import { transcripts as pi } from "@novadeck/harness-pi/transcripts"

/**
 * Scaffold: decode Pi-shaped session JSONL until Grok Build transcript probes land (`decode.ts`
 * hooks are separate). Replace `items` / `images` with a Cursor-native reader when fixtures exist.
 */
export const transcripts: TranscriptDecoder = {
  locate: async () => undefined,
  items: pi.items,
  images: pi.images,
}