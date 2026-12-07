import type { Door, SignedInBrowser } from "@novadeck/core/page"

// What Preferences > Machines > Browsers says of browsers and doors: pure, so each line can be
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

// Why no machine can let a browser in, from each machine's door and its name. A desktop app that
// doesn't let other devices in isn't named: with only those, the way in is to let them in, or a
// server.
export const closedText = (
  doors: Readonly<Record<string, Door>>,
  wordOf: (id: string) => string,
): string => {
  const shut = Object.entries(doors).flatMap(([id, door]) =>
    "reason" in door && door.reason !== "desktop"
      ? [{ word: wordOf(id), reason: door.reason }]
      : [],
  )
  if (Object.keys(doors).length === 0) return "Checking which servers can let a browser in."
  if (shut.length === 0)
    return "A browser comes in through a machine with a public address. Let other devices reach this computer above, or link a server with NOVADECK_PUBLIC_URL set."
  if (shut.every(({ reason }) => reason === "no-address"))
    return shut.length === 1
      ? `${shut[0]!.word} has no public address. Set NOVADECK_PUBLIC_URL there.`
      : "None of your servers has a public address. Set NOVADECK_PUBLIC_URL on one."
  return shut
    .map(({ word, reason }) => {
      switch (reason) {
        case "no-address":
          return `${word} has no public address.`
        case "no-page":
          return `${word} has no web UI to serve. Update Novadeck there.`
        case "off":
          return `Machines is off on ${word}.`
        case "unreachable":
          return `Can't reach ${word} now.`
      }
    })
    .join(" ")
}
