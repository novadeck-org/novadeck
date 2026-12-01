import { describe, expect, it } from "vitest"

import {
  freeModelOpen,
  NovaTickets,
  requestTicket,
  serviceEndpoint,
  ticketSpent,
  unreachable,
} from "./ticket.js"

const reply = (status: number, body: unknown) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status })

// A service whose `/allowance` answers as `allowance` says (by default a 404, as a service from
// before the route did), and whose other routes go to `request`.
const withAllowance = (
  request: typeof fetch,
  allowance: () => Promise<Response> = async () => reply(404, {}),
) =>
  ((url: string, init: RequestInit) =>
    url.endsWith("/allowance") ? allowance() : request(url, init)) as unknown as typeof fetch

// Asks for tickets are listed in `asked`; checks of a kept one aren't.
const answering = (
  status: number,
  body: unknown,
  asked: string[] = [],
  allowance?: () => Promise<Response>,
): typeof fetch =>
  withAllowance(
    ((url: string) => {
      asked.push(url)
      return Promise.resolve(reply(status, body))
    }) as unknown as typeof fetch,
    allowance,
  )

describe("a ticket for Novadeck's model service", () => {
  it("is read from the service's answer", async () => {
    await expect(
      requestTicket("http://x/nova/v1", answering(200, { ticket: "abc_DEF-1", expiresAt: "t" })),
    ).resolves.toEqual({ ok: true, ticket: { ticket: "abc_DEF-1", expiresAt: "t" } })
  })

  it("passes on the service's own sentence for a refusal, and none for nonsense", async () => {
    await expect(
      requestTicket("http://x", answering(429, { error: "No free runs today." })),
    ).resolves.toEqual({ ok: false, said: "No free runs today." })
    await expect(
      requestTicket("http://x", answering(200, { ticket: "bad ticket!" })),
    ).resolves.toEqual({ ok: false })
    const down = (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch
    await expect(requestTicket("http://x", down)).resolves.toEqual({ ok: false })
  })

  it("is asked of the website unless the environment names another service", () => {
    expect(serviceEndpoint({})).toBe("https://novadeck.dev/nova/v1")
    expect(serviceEndpoint({ NOVADECK_NOVA_ENDPOINT: "http://127.0.0.1:9/nova/v1/" })).toBe(
      "http://127.0.0.1:9/nova/v1",
    )
  })
})

describe("the ticket the runner's Novas share", () => {
  const ends = "2026-11-26T12:00:00.000Z"
  const before = (minutes: number) => Date.parse(ends) - minutes * 60_000

  it("is asked for once, then kept for the Novas after it until near its end", async () => {
    const asked: string[] = []
    let now = before(120)
    const tickets = new NovaTickets({
      endpoint: "http://x/nova/v1",
      request: answering(200, { ticket: "T1", expiresAt: ends }, asked),
      now: () => now,
    })
    const env = { NOVADECK_NOVA_BASE_URL: "http://x/nova/v1", NOVADECK_NOVA_KEY: "T1" }
    await expect(tickets.service()).resolves.toEqual({ ok: true, env })
    now = before(20)
    await expect(tickets.service()).resolves.toEqual({ ok: true, env })
    expect(asked).toHaveLength(1)
    // Within its last quarter hour a new one is asked for, so a session has time on it.
    now = before(10)
    await tickets.service()
    expect(asked).toHaveLength(2)
  })

  it("is replaced by a tour's where a tour asks, which the Novas after it share", async () => {
    let nth = 0
    const kinds: unknown[] = []
    const request = ((_: string, init: RequestInit) => {
      kinds.push(JSON.parse(String(init.body)))
      return Promise.resolve(
        new Response(JSON.stringify({ ticket: `T${(nth += 1)}`, expiresAt: ends })),
      )
    }) as unknown as typeof fetch
    const tickets = new NovaTickets({
      endpoint: "http://x",
      request: withAllowance(request),
      now: () => before(120),
    })
    const key = async (tour?: boolean) => {
      const given = await tickets.service(tour === undefined ? {} : { tour })
      return given.ok ? given.env.NOVADECK_NOVA_KEY : undefined
    }
    expect(await key()).toBe("T1")
    expect(await key(true)).toBe("T2")
    expect(await key()).toBe("T2")
    expect(kinds).toEqual([{ kind: "nova" }, { kind: "tour" }])
  })

  it("keeps the tour's ticket where a Nova's asked before it lands after it", async () => {
    const answers: ((ticket: string) => void)[] = []
    const request = (() =>
      new Promise<Response>((settle) => {
        answers.push((ticket) => settle(new Response(JSON.stringify({ ticket, expiresAt: ends }))))
      })) as unknown as typeof fetch
    const tickets = new NovaTickets({
      endpoint: "http://x",
      request: withAllowance(request),
      now: () => before(120),
    })
    const nova = tickets.service()
    const tour = tickets.service({ tour: true })
    answers[1]!("tour1")
    await tour
    answers[0]!("nova1")
    await nova
    const after = await tickets.service()
    expect(after.ok && after.env.NOVADECK_NOVA_KEY).toBe("tour1")
  })

  it("has a Nova starting while a tour's is asked for wait for it, spending no other", async () => {
    const asked: string[] = []
    const tickets = new NovaTickets({
      endpoint: "http://x",
      request: answering(200, { ticket: "T1", expiresAt: ends }, asked),
      now: () => before(120),
    })
    const [tour, nova] = await Promise.all([tickets.service({ tour: true }), tickets.service()])
    expect(asked).toHaveLength(1)
    expect(nova.ok && nova.env.NOVADECK_NOVA_KEY).toBe("T1")
    expect(tour.ok && tour.env.NOVADECK_NOVA_KEY).toBe("T1")
  })

  it("never hands a tour the Nova ticket still being asked for", async () => {
    let nth = 0
    const request = ((_: string, init: RequestInit) =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            ticket: `${(JSON.parse(String(init.body)) as { kind: string }).kind}${(nth += 1)}`,
            expiresAt: ends,
          }),
        ),
      )) as unknown as typeof fetch
    const tickets = new NovaTickets({
      endpoint: "http://x",
      request: withAllowance(request),
      now: () => before(120),
    })
    const [nova, tour] = await Promise.all([tickets.service(), tickets.service({ tour: true })])
    expect(nova.ok && nova.env.NOVADECK_NOVA_KEY).toBe("nova1")
    expect(tour.ok && tour.env.NOVADECK_NOVA_KEY).toBe("tour2")
  })

  it("shares one request between Novas starting at once", async () => {
    const asked: string[] = []
    const tickets = new NovaTickets({
      endpoint: "http://x",
      request: answering(200, { ticket: "T1" }, asked),
    })
    await Promise.all([tickets.service(), tickets.service(), tickets.service()])
    expect(asked).toHaveLength(1)
  })

  it("keeps no refusal: says why, and the next start asks again", async () => {
    const asked: string[] = []
    const tickets = new NovaTickets({
      endpoint: "http://x",
      request: answering(429, { error: "You've used today's free runs." }, asked),
    })
    await expect(tickets.service()).resolves.toEqual({
      ok: false,
      reason: "You've used today's free runs.",
    })
    const down = new NovaTickets({
      endpoint: "http://x",
      request: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch,
    })
    await expect(down.service()).resolves.toEqual({ ok: false, reason: unreachable })
    await tickets.service()
    expect(asked).toHaveLength(2)
  })

  it("is dropped once the service says it is spent, and a new one asked for", async () => {
    const asked: string[] = []
    let nth = 0
    let spent = false
    const tickets = new NovaTickets({
      endpoint: "http://x",
      request: withAllowance(
        ((url: string) => {
          asked.push(url)
          return Promise.resolve(reply(200, { ticket: `T${(nth += 1)}`, expiresAt: ends }))
        }) as unknown as typeof fetch,
        async () => reply(200, { pool: "nova", left: spent ? 0 : 0.6, spent, ticketEnds: ends }),
      ),
      now: () => before(120),
    })
    const key = async () => {
      const given = await tickets.service()
      return given.ok ? given.env.NOVADECK_NOVA_KEY : undefined
    }
    expect(await key()).toBe("T1")
    expect(await key()).toBe("T1")
    spent = true
    expect(await key()).toBe("T2")
    expect(asked).toEqual(["http://x/tickets", "http://x/tickets"])
  })

  it("is dropped once the service no longer knows it", async () => {
    let nth = 0
    const tickets = new NovaTickets({
      endpoint: "http://x",
      request: withAllowance(
        (() =>
          Promise.resolve(
            reply(200, { ticket: `T${(nth += 1)}`, expiresAt: ends }),
          )) as unknown as typeof fetch,
        async () => reply(401, { error: { message: "unknown" } }),
      ),
      now: () => before(120),
    })
    await tickets.service()
    const after = await tickets.service()
    expect(after.ok && after.env.NOVADECK_NOVA_KEY).toBe("T2")
  })

  it("is kept where the check fails or says nothing usable", async () => {
    for (const allowance of [
      () => Promise.reject(new Error("offline")),
      async () => reply(503, { error: { message: "off" } }),
      async () => reply(200, "not json"),
      async () => reply(200, { spent: "yes" }),
    ]) {
      const asked: string[] = []
      const tickets = new NovaTickets({
        endpoint: "http://x",
        request: answering(200, { ticket: "T1", expiresAt: ends }, asked, allowance),
        now: () => before(120),
      })
      // oxlint-disable-next-line no-await-in-loop
      await tickets.service()
      // oxlint-disable-next-line no-await-in-loop
      const after = await tickets.service()
      expect(after.ok && after.env.NOVADECK_NOVA_KEY).toBe("T1")
      expect(asked).toHaveLength(1)
    }
  })

  it("asks for one new ticket when Novas starting at once find it spent", async () => {
    const asked: string[] = []
    const tickets = new NovaTickets({
      endpoint: "http://x",
      request: answering(200, { ticket: "T1", expiresAt: ends }, asked, async () =>
        reply(200, { spent: true }),
      ),
      now: () => before(120),
    })
    await tickets.service()
    await Promise.all([tickets.service(), tickets.service(), tickets.service()])
    expect(asked).toHaveLength(2)
  })
})

describe("whether a ticket is spent", () => {
  it("is asked of the service's allowance with the ticket", async () => {
    const seen: [string, RequestInit][] = []
    const request = ((url: string, init: RequestInit) => {
      seen.push([url, init])
      return Promise.resolve(reply(200, { spent: false }))
    }) as unknown as typeof fetch
    await expect(ticketSpent("http://x/nova/v1", "T1", request)).resolves.toBe(false)
    expect(seen[0]?.[0]).toBe("http://x/nova/v1/allowance")
    expect(seen[0]?.[1].headers).toEqual({ authorization: "Bearer T1" })
  })
})

describe("whether Nova's free model is there to offer", () => {
  const status = (answer: () => Promise<Response>, seen: string[] = []) =>
    ((url: string) => {
      seen.push(url)
      return answer()
    }) as unknown as typeof fetch

  it("is the service's own word, asked of its status", async () => {
    const seen: string[] = []
    const open = status(async () => reply(200, { available: true }), seen)
    await expect(freeModelOpen("http://x/nova/v1", open)).resolves.toBe(true)
    expect(seen).toEqual(["http://x/nova/v1/status"])
    const spent = status(async () => reply(200, { available: false }))
    await expect(freeModelOpen("http://x/nova/v1", spent)).resolves.toBe(false)
  })

  it("isn't, where the service can't be reached, as no Nova would reach it either", async () => {
    const down = status(() => Promise.reject(new TypeError("fetch failed")))
    await expect(freeModelOpen("http://x/nova/v1", down)).resolves.toBe(false)
  })

  it("is, where the service is only slow, as the offer comes once", async () => {
    const slow = status(() =>
      Promise.reject(new DOMException("The operation timed out.", "TimeoutError")),
    )
    await expect(freeModelOpen("http://x/nova/v1", slow)).resolves.toBe(true)
  })

  it("is, where the service answers without saying: an older one, a failure, nonsense", async () => {
    for (const answer of [reply(404, {}), reply(503, {}), reply(200, "<html>"), reply(200, {})]) {
      // oxlint-disable-next-line no-await-in-loop
      await expect(
        freeModelOpen(
          "http://x/nova/v1",
          status(async () => answer),
        ),
      ).resolves.toBe(true)
    }
  })

  it("is asked through the runner's shared tickets, at their endpoint", async () => {
    const seen: string[] = []
    const tickets = new NovaTickets({
      endpoint: "http://y/nova/v1",
      request: status(async () => reply(200, { available: false }), seen),
    })
    await expect(tickets.open()).resolves.toBe(false)
    expect(seen).toEqual(["http://y/nova/v1/status"])
  })
})
