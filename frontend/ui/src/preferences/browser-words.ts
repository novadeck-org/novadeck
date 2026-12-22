import type { SignedInBrowser } from "@novadeck/core/page"

// What Preferences > Machines > Signed-in devices says of browsers: pure, so each line can be
// read beside its case.

const time = (ms: number): string =>
  new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })

const dayStart = (ms: number): number => {
  const day = new Date(ms)
  day.setHours(0, 0, 0, 0)
  return day.getTime()
}

// When it was last seen, as a person says it: today, yesterday, or the date (with its year, from
// another year).
const when = (ms: number, now: number): string => {
  const days = Math.round((dayStart(now) - dayStart(ms)) / 86_400_000)
  if (days <= 0) return `today, ${time(ms)}`
  if (days === 1) return `yesterday, ${time(ms)}`
  const year =
    new Date(ms).getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" as const }
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", ...year })
}

// Whether a browser is here now, or when it last was.
export const seenText = (
  browser: Pick<SignedInBrowser, "connected" | "lastSeenAt">,
  now: number,
): string => {
  if (browser.connected) return "Connected now"
  if (browser.lastSeenAt === null) return "Not seen yet"
  return `Last seen ${when(browser.lastSeenAt, now)}`
}

// Until when a sign-in code works.
export const untilText = (expiresAt: number): string => time(expiresAt)
