import { z } from "zod"

import { id } from "./fields.js"
import { handle, maxUploadPartLength } from "./terminals.js"

const stopKey = z.string().min(1).max(64)

export const computerState = z.strictObject({
  available: z.boolean(),
  stopKey: stopKey.optional(),
  holder: z.strictObject({ terminalId: id, handle }).nullable(),
})

export const screenshotLongest = z.union([z.literal(1024), z.literal(1280), z.literal(1536)])
export type ScreenshotLongest = z.infer<typeof screenshotLongest>

const pixel = z.int().min(0).max(1535)
const position = { x: pixel, y: pixel }
const steps = z.int().min(-100).max(100)
export const computerAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("screenshot") }),
  z.strictObject({
    action: z.literal("click"),
    ...position,
    button: z.enum(["left", "middle", "right"]).optional(),
    count: z.int().min(1).max(3).optional(),
  }),
  z.strictObject({ action: z.literal("move"), ...position }),
  z.strictObject({ action: z.literal("drag"), ...position, toX: pixel, toY: pixel }),
  z.strictObject({
    action: z.literal("scroll"),
    ...position,
    down: steps.optional(),
    right: steps.optional(),
  }),
  z.strictObject({ action: z.literal("type"), text: z.string().min(1).max(8192) }),
  z.strictObject({ action: z.literal("key"), keys: z.string().min(1).max(128) }),
  z.strictObject({ action: z.literal("wait"), ms: z.int().min(0).max(3000) }),
])

// A lease belongs to one holder. A null lease stops an idle helper.
// The deadline travels with each action so queued work can't outlive the caller.
export const computerRequest = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("open"), lease: id }),
  z.strictObject({
    type: z.literal("act"),
    lease: id,
    requestId: id,
    action: computerAction,
    screenshotLongest: screenshotLongest.optional(),
    deadline: z.int().positive(),
  }),
  z.strictObject({ type: z.literal("stop"), lease: id.nullable(), keepHelper: z.boolean() }),
])

// Also selects just these fields from a native helper reply.
const measurement = z.number().nonnegative()
export const computerDiagnostics = z.object({
  inputMs: measurement.optional(),
  captureMs: measurement.optional(),
  stabilizeMs: measurement.optional(),
  encodeMs: measurement.optional(),
  totalMs: measurement.optional(),
  pointer: z
    .strictObject({
      frames: z.int().positive(),
      displacement: measurement,
      minIntervalMs: measurement,
      maxIntervalMs: measurement,
      meanIntervalMs: measurement,
      endpointReached: z.boolean(),
    })
    .optional(),
})

// A picture can be larger than one wire message. Parts arrive in order, then done.
export const computerReply = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("ready"), lease: id }),
  z.strictObject({ type: z.literal("shortcut"), lease: id, stopKey }),
  z.strictObject({
    type: z.literal("part"),
    requestId: id,
    data: z
      .string()
      .min(1)
      .max(maxUploadPartLength)
      .regex(/^[A-Za-z0-9+/]+=*$/),
  }),
  z.strictObject({
    type: z.literal("done"),
    requestId: id,
    ...computerDiagnostics.shape,
    mime: z.enum(["image/png", "image/jpeg"]).optional(),
    screen: z
      .strictObject({
        width: z.int().min(1).max(1536),
        height: z.int().min(1).max(1536),
        still: z.boolean(),
      })
      .optional(),
    error: z.string().min(1).max(1024).optional(),
  }),
  z.strictObject({
    type: z.literal("stopped"),
    lease: id,
    revoked: z.boolean(),
    reusable: z.literal(true).optional(),
    reason: z.string().min(1).max(1024),
  }),
])

export type ComputerState = z.infer<typeof computerState>
export type ComputerAction = z.infer<typeof computerAction>
export type ComputerDiagnostics = z.infer<typeof computerDiagnostics>
export type ComputerRequest = z.infer<typeof computerRequest>
export type ComputerReply = z.infer<typeof computerReply>
