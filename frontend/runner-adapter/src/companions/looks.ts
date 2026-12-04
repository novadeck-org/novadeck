import { pageSights, type PageSights } from "@novadeck/core/items/page-sights"
import { isLoopback } from "@novadeck/core/machines"
import {
  companionLimits,
  lookLimits,
  maxLookPicture,
  maxPageTroubles,
  type PageLook,
  type PageLookAnswer,
} from "@novadeck/protocol"
import type { DesktopPageLook } from "@novadeck/protocol/bridge"

import { clip, troubleOf } from "./content"

// An agent's look at a page item, answered with a picture: the pane's own, if a pane shows the
// page live on screen, else the page loaded afresh by the app, out of sight.

/** The widest a look's picture is, in device pixels; the widths it then tries if it comes out too large. */
export const lookWidths = [1280, 960, 640] as const

/** How long a look has from its arrival until the runner gives up on it, less a margin. */
export const lookDeadlineMs = 18_000

export const noPictures =
  "Novadeck can't take pictures of pages here: only the desktop app loads them."

const sized = (value: number): number => Math.min(8192, Math.max(1, Math.round(value) || 1))

export type Looks = {
  /** Where the app loads a page afresh, out of sight, and pictures it; absent where it can't. */
  readonly fresh?:
    | ((request: {
        readonly url: string
        readonly layout: "desktop" | "phone"
        // When the runner stops waiting, in the clock's milliseconds: a look not begun by then is dropped.
        readonly before: number
      }) => Promise<DesktopPageLook>)
    | undefined
  readonly sights?: PageSights
  /**
   * The word of the machine the looking runner is on, where that isn't this computer: a page on
   * its own loopback is that machine's, which this computer can't load.
   */
  readonly servedOn?: () => string
}

/** Why a look at a page on another machine's own loopback is refused. */
export const loopbackElsewhere = (word: string): string =>
  `This page is on ${word}'s own localhost, which this computer can't open. Show it at an address this computer reaches.`

export const answerLook = async (
  look: PageLook,
  { fresh, sights = pageSights, servedOn }: Looks,
): Promise<PageLookAnswer> => {
  const { lookId, itemId } = look
  if (servedOn && isLoopback(look.url))
    return { lookId, reason: clip(loopbackElsewhere(servedOn()), lookLimits.reason) }
  // The runner waits only so long for an answer; one that comes later is no use to anyone.
  const before = Date.now() + lookDeadlineMs
  for (const sight of sights.of(itemId)) {
    for (const width of lookWidths) {
      // eslint-disable-next-line no-await-in-loop -- Each width is tried only if the last was too large.
      const seen = await sight(width, look.shown).catch(() => undefined)
      if (!seen) break
      if (seen.picture.length > maxLookPicture) continue
      return {
        lookId,
        picture: seen.picture,
        url: clip(seen.url, companionLimits.url),
        title: clip(seen.title, lookLimits.title),
        taken: "pane",
        size: { width: sized(seen.size.width), height: sized(seen.size.height) },
        troubles: [],
      }
    }
  }
  if (!fresh) return { lookId, reason: noPictures }
  try {
    const seen = await fresh({ url: look.url, layout: sights.layout(itemId), before })
    if ("reason" in seen) return { lookId, reason: clip(seen.reason, lookLimits.reason) }
    if (seen.picture.length > maxLookPicture)
      return { lookId, reason: "The picture of the page is too large." }
    return {
      lookId,
      picture: seen.picture,
      url: clip(seen.url, companionLimits.url),
      title: clip(seen.title, lookLimits.title),
      taken: "fresh",
      size: { width: sized(seen.size.width), height: sized(seen.size.height) },
      troubles: seen.troubles.slice(0, maxPageTroubles).map(troubleOf),
    }
  } catch {
    return { lookId, reason: "The page could not be pictured." }
  }
}
