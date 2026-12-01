import { novaService } from "./model.js"

// Nova's free model: Nova's model service on Novadeck's website (novadeck-website's src/nova) hands
// out tickets, a few a day to each person, each good for some hours and a number of model calls,
// and a ticket is the key Nova's provider takes (`model.ts`). The runner's Novas share one
// (`NovaTickets`), the tour's too, kept for as long as it is good.

/** Where the model service is: Novadeck's website, unless a test or a local run names another. */
export const serviceEndpoint = (env: NodeJS.ProcessEnv = process.env): string =>
  (env.NOVADECK_NOVA_ENDPOINT || "https://novadeck.dev/nova/v1").replace(/\/+$/, "")

// What a ticket looks like (novadeck-website's contract): opaque, short, and safe in a config.
const shape = /^[A-Za-z0-9_-]{1,200}$/

/** A ticket, with when it stops working where the service says (an ISO time). */
export type Ticket = { readonly ticket: string; readonly expiresAt?: string | undefined }

/**
 * What the service answered: a ticket, or its refusal, with its own plain sentence where it gave
 * one (a person's tickets for the day used, or the free model switched off: 429 and 503,
 * `{ "error": "..." }`); none where it didn't answer, or answered nonsense.
 */
export type TicketAnswer =
  | { readonly ok: true; readonly ticket: Ticket }
  | { readonly ok: false; readonly said?: string | undefined }

/**
 * What a ticket is asked for: a run of the tour, or Nova started in a terminal. The service sizes
 * a tour's for one run of its agents, and its stats count tours started and how far they got
 * from the tour's tickets, as nothing else of the tour reaches it.
 */
export type TicketKind = "tour" | "nova"

/** Asks `<endpoint>/tickets` for a ticket of that kind. Never throws. */
export const requestTicket = async (
  endpoint: string,
  request: typeof fetch = fetch,
  kind: TicketKind = "nova",
): Promise<TicketAnswer> => {
  let response: Response
  try {
    response = await request(`${endpoint}/tickets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind }),
      signal: AbortSignal.timeout(10_000),
    })
  } catch {
    return { ok: false }
  }
  const body: unknown = await response.json().catch(() => undefined)
  const field = (name: string): unknown =>
    typeof body === "object" && body !== null ? (body as Record<string, unknown>)[name] : undefined
  if (response.ok) {
    const ticket = field("ticket")
    const expires = field("expiresAt")
    return typeof ticket === "string" && shape.test(ticket)
      ? { ok: true, ticket: { ticket, ...(typeof expires === "string" && { expiresAt: expires }) } }
      : { ok: false }
  }
  const said = field("error")
  return {
    ok: false,
    ...(typeof said === "string" &&
      said.trim() !== "" &&
      said.length <= 500 && { said: said.trim() }),
  }
}

/**
 * Whether the service says the ticket is spent (`GET <endpoint>/allowance`): `true` once it has
 * expired or can't pay for a call to the heaviest model, or the service no longer knows it (401);
 * `false` while it's good; `undefined` where the service said nothing usable (an older one
 * without the route, a failure, no answer in time), and the ticket is kept as before. Never throws.
 */
export const ticketSpent = async (
  endpoint: string,
  ticket: string,
  request: typeof fetch = fetch,
): Promise<boolean | undefined> => {
  let response: Response
  try {
    response = await request(`${endpoint}/allowance`, {
      headers: { authorization: `Bearer ${ticket}` },
      signal: AbortSignal.timeout(3_000),
    })
  } catch {
    return undefined
  }
  if (response.status === 401) return true
  if (!response.ok) return undefined
  const body: unknown = await response.json().catch(() => undefined)
  const spent =
    typeof body === "object" && body !== null ? (body as Record<string, unknown>).spent : undefined
  return typeof spent === "boolean" ? spent : undefined
}

/**
 * Whether Nova's free model is there to offer (`GET <endpoint>/status`): the service's own
 * `available`, false once the money Novadeck set aside for it is spent or it's switched off. A
 * service that can't be reached (no connection) is no model to offer either, as nothing Nova runs
 * would reach it; one that is only slow, or answers without saying (an older one without the
 * route, a failure), is taken as there, as it was before it could say: the offer comes once, and
 * a slow moment shouldn't take it away. Never throws.
 */
export const freeModelOpen = async (
  endpoint: string,
  request: typeof fetch = fetch,
): Promise<boolean> => {
  let response: Response
  try {
    response = await request(`${endpoint}/status`, { signal: AbortSignal.timeout(4_000) })
  } catch (error) {
    return error instanceof Error && error.name === "TimeoutError"
  }
  if (!response.ok) return true
  const body: unknown = await response.json().catch(() => undefined)
  const available =
    typeof body === "object" && body !== null
      ? (body as Record<string, unknown>).available
      : undefined
  return typeof available === "boolean" ? available : true
}

/** The variables a terminal of Nova's is given the service in, for `ticket`. */
export const serviceEnv = (endpoint: string, ticket: string): Readonly<Record<string, string>> => ({
  [novaService.baseUrl]: endpoint,
  [novaService.key]: ticket,
})

// How long before a ticket's end it stops being handed out, so a session started on it has time;
// and how long one the service gave no end for is kept (its tickets last 3 hours).
const marginMs = 15 * 60_000
const keptMs = 2 * 60 * 60_000

/** What a Nova gets: the service's variables, or why it has none. */
export type NovaService =
  | { readonly ok: true; readonly env: Readonly<Record<string, string>> }
  | { readonly ok: false; readonly reason: string }

/** What a Nova started without Nova's free model is told, before the service's reason. */
export const noFreeModel = "Nova starts without Novadeck's free model:"

/** Why a Nova has no free model where the service said nothing of its own. */
export const unreachable = "Novadeck's model service didn't answer. Check your connection."

/**
 * The ticket a runner's Novas share, the tour's too: asked for at the first one, and kept for
 * those after it until it is near its end, so starting Nova again spends none of the day's
 * tickets. Asks made at once share one request. A refusal isn't kept: the next start asks again.
 * The model's 402 reaches only the agent, so before a kept ticket goes to a new Nova the service
 * is asked whether it is spent (`ticketSpent`); a spent one is dropped and a new one asked for.
 * A tour run asks for a new one of its own (`tour`) whatever is kept, which every Nova then shares.
 */
export class NovaTickets {
  private kept:
    | { readonly ticket: string; readonly until: number; readonly asked: number }
    | undefined
  private readonly asking = new Map<TicketKind, Promise<NovaService>>()
  // How many requests were made so far: a ticket is kept only from a request made after the one
  // kept, so a Nova's answer that lands late never replaces the tour's asked after it.
  private requests = 0

  constructor(
    private readonly options: {
      readonly endpoint?: string
      readonly request?: typeof fetch
      readonly now?: () => number
    } = {},
  ) {}

  /** Whether Nova's free model is there to offer now (`freeModelOpen`). */
  open(): Promise<boolean> {
    return freeModelOpen(this.options.endpoint ?? serviceEndpoint(), this.options.request)
  }

  /**
   * The service's variables for a Nova starting now, with the ticket kept or a new one; `tour`
   * asks for a new tour's ticket whatever is kept, which replaces it once given. Asks of one kind
   * at once share one request; a Nova starting while a tour's is asked for waits for that ticket,
   * which it would share anyway, rather than spend another of the day's; a tour's never shares a
   * Nova's.
   */
  async service(options: { readonly tour?: boolean } = {}): Promise<NovaService> {
    const now = (this.options.now ?? Date.now)()
    const endpoint = this.options.endpoint ?? serviceEndpoint()
    const kind: TicketKind = options.tour ? "tour" : "nova"
    const kept = this.kept
    if (kind === "nova" && kept && kept.until > now) {
      if ((await ticketSpent(endpoint, kept.ticket, this.options.request)) !== true)
        return { ok: true, env: serviceEnv(endpoint, kept.ticket) }
      // Spent: dropped, unless a newer one (a tour's) took its place meanwhile, which is then
      // checked in turn.
      if (this.kept === kept) this.kept = undefined
      return this.service(options)
    }
    const asked = this.asking.get(kind) ?? (kind === "nova" ? this.asking.get("tour") : undefined)
    if (asked) return asked
    this.requests += 1
    const nth = this.requests
    const asking = (async (): Promise<NovaService> => {
      const answer = await requestTicket(endpoint, this.options.request, kind)
      if (!answer.ok) return { ok: false, reason: answer.said ?? unreachable }
      const ends = Date.parse(answer.ticket.expiresAt ?? "")
      if (!this.kept || this.kept.asked < nth)
        this.kept = {
          ticket: answer.ticket.ticket,
          until: Number.isFinite(ends) ? ends - marginMs : now + keptMs,
          asked: nth,
        }
      return { ok: true, env: serviceEnv(endpoint, answer.ticket.ticket) }
    })().finally(() => {
      this.asking.delete(kind)
    })
    this.asking.set(kind, asking)
    return asking
  }
}
