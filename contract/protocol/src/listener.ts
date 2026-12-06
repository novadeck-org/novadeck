import { z } from "zod"

import { openEnum } from "./open.js"

// A desktop app's listener (revision 42): the person lets other devices reach this computer,
// at an address they give, so phones, browsers and other machines come in through it as they do
// through a server (architecture/runner-service.md, "Step 2"). A server's listener is set where
// it runs (NOVADECK_PUBLIC_URL, HOST, PORT), not here.

/**
 * Where the person lets others in: the address they reach this computer at (`url`, https through
 * Tailscale or a proxy, or http on this computer only), and the port on 127.0.0.1 the listener
 * takes, which that proxy passes to.
 */
export const listenerSettings = z.strictObject({
  url: z.string().min(1).max(2048),
  port: z.number().int().min(1).max(65_535),
})

/**
 * How the listener stands: `off` (turned off, never set, or the person's Machines switch is off), `on`
 * (listening), or `failed` to listen (`failure` says why, as the port taken).
 */
export const listenerStates = ["off", "on", "failed"] as const

/**
 * A runner's listener as the person sees it: whether they may set it from here (`settable`,
 * only on a desktop app's runner, from that app), the address they last gave (`settings`, kept
 * while it's off; null for none), and how it stands.
 */
export const listener = z.strictObject({
  settable: z.boolean(),
  settings: listenerSettings.nullable(),
  state: openEnum(listenerStates, { since: 42, unknown: { fallback: "off" } }),
  failure: z.string().max(512).optional(),
})

export type ListenerSettings = z.infer<typeof listenerSettings>
export type Listener = z.infer<typeof listener>
export type ListenerState = (typeof listenerStates)[number]
