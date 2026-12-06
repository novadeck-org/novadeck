import { z } from "zod"

/**
 * A transcript key as the app hands it to its runner (`host.transcriptKey`): the standard
 * base64 of 32 bytes, padded.
 */
export const hostTranscriptKey = z.string().regex(/^[A-Za-z0-9+/]{43}=$/)

/** What the app's launch check says of a runner (`host.launch`). */
export const hostLaunch = z.strictObject({
  /**
   * Whether any agent Novadeck supports is installed here, as the runner's look at the
   * person's login environment found; null until that look has said.
   */
  agentsFound: z.boolean().nullable(),
  /** Whether an agent has run in one of its terminals, other than the tour's: kept, or seen since it started. */
  agentRan: z.boolean(),
})

export type HostLaunch = z.infer<typeof hostLaunch>
