import type { Conversations } from "@novadeck/core/conversation"
import type { InboxEntry } from "@novadeck/core/inbox"
import { itemIdOf, type Item } from "@novadeck/core/items"
import type { AgentMessage, MessageParty } from "@novadeck/core/messages"
import type { Backend, BackendSink, TerminalKey } from "@novadeck/core/port"
import type { WorkspaceSeed } from "@novadeck/core/seed"
import { createStore } from "@novadeck/core/store"
import type { CanvasLayout, TerminalMetadata, Workspace } from "@novadeck/core/types"

import type { DemoChat } from "../agents/chat"
import type { DemoTranscript } from "../agents/transcripts"
import type { DemoTurns } from "../agents/turns"
import { isDemoFiles } from "../files"
import { demoHandle } from "../handles"
import { isDemoInbox } from "../inbox"
import { createDemoMessages } from "../messages"
import { lessMotion } from "../motion"
import { demoTerminalId, terminalSlot, type ChatAgent } from "../samples"
import { resultBlock } from "../screen/agent"
import type { Block } from "../screen/screen"
import { span, wrap } from "../screen/vt"
import {
  fileLines,
  pdfContent,
  ready,
  svg,
  videoContent,
  type SampleArtifact,
} from "../showcase/artifacts"
import { sample, text as fileText } from "../showcase/changes"
import { clip, clipSize } from "../showcase/clip"
import { createShowcase } from "../showcase/simulation"
import { launchTeamPlans } from "../work-plans"
import { isDemoWorks, type DemoWorks } from "../works"
import { terminalOf, terminalsOf } from "../workspace"
import {
  agentTerminal,
  answerMessage,
  declined,
  deskIntroOf,
  deskKey,
  deskMessages,
  deskSession,
  deskTranscripts,
  type Job,
  project,
  session,
  slot,
  working,
} from "./desk"
import { invoiceBytes } from "./launch-invoice"

// The launch demo: the launch walkthrough video's tour of the app, captured from
// `?demo=launch`. A small software team's deck: project northwind, a web storefront, has eight
// agents on the Canvas (eleven once its lead's team lands), mixing Claude Code, Codex,
// Antigravity, OpenCode and Pi, all at work, a few with a line of output that moves; a second
// project, northwind-docs, works beside it. The video's beats are cues the debug panel's
// "Launch" group fires (see `LaunchCues`), so a capture plan can time each to a frame: a
// spread of states, three asks that fill the Inbox, a lead that opens three teammates, a
// teammate's question to the person and the message it then sends its lead, a teammate's
// done, a page and then the changes (or a screenshot of three takes on a button) shown in the
// pane, and every agent finishing; and, for the website's /vs pages, a review one agent asks of
// another by message, and a plan shown in the pane. It shows
// nothing the app doesn't do: no cue draws over the app, it only has the agents act.
// A message one agent sends another lands in the receiver's Agent Chat as the doorbell's delivery,
// and shows in the sender's as its `send` call; the terminal views stay as they were, as no demo
// agent's screen draws the doorbell's line.

const shop = "northwind"
const docs = "northwind-docs"
const home = `/home/dev/projects/${shop}`

const slugOf = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "-")

// The agents of northwind, by terminal number. The ones the cues act on:
export const launch = {
  // Asks to run its end-to-end tests.
  permission: 4,
  // Asks, in Codex's words, to run its search tests.
  command: 2,
  // Fails its turn.
  failing: 5,
  // Writes up a plan to approve.
  plan: 7,
  // Finishes alone, with a report, for the spread of states.
  finishes: 8,
  // Asks to approve its implementation plan, in Antigravity's words: the deck's one Antigravity
  // window, so the same agent as the one that finishes alone (the cues don't exclude each other:
  // whichever comes first, the other finds it asking or done).
  agyPlan: 8,
  // Asks a question and marks its own pick.
  question: 1,
  // Shows a page, then its changes or a screenshot of three takes on a button, in the pane.
  shows: 9,
  // Opens the teammates, numbered after it.
  lead: 10,
  // The teammate that finishes first, reporting done.
  reports: 11,
  // The teammate that asks the person what only its lead knows.
  asking: 13,
  // Asks another agent, by message, to review its change; the reviewer answers.
  reviews: 1,
  reviewer: 2,
  // Writes a table mid-turn, and works on: the one window in full view in the Grid's first
  // frame, so the same agent as the one that asks a question (it still can, after).
  table: 1,
} as const

const jobs: readonly Job[] = [
  {
    name: "Cart drawer",
    agent: "claude",
    ask: "Add a cart drawer that opens from the header.",
    plan: "Wiring the drawer to the cart store, then checking it on a phone.",
    command: "pnpm build",
    progress: "Built 14 of 96 routes",
    done: "The cart drawer opens from the header and keeps its items.",
    // What it did first, so its Inbox sheet (the question) shows its steps above the ask.
    before: [
      {
        tool: "Write",
        input: {
          file_path: `${home}/src/components/CartDrawer.tsx`,
          content: `export const CartDrawer = ({ open }: { open: boolean }) => (\n  <aside data-open={open}>{/* items */}</aside>\n)`,
        },
        arg: "src/components/CartDrawer.tsx",
        title: "Wrote",
        result: `File created successfully at: ${home}/src/components/CartDrawer.tsx`,
      },
      {
        tool: "Edit",
        input: {
          file_path: `${home}/src/components/Header.tsx`,
          old_string: `<nav>{links}</nav>`,
          new_string: `<nav>{links}</nav>\n<CartButton onClick={openDrawer} />`,
        },
        arg: "src/components/Header.tsx",
        title: "Edited",
        result: `The file ${home}/src/components/Header.tsx has been updated successfully.`,
      },
      {
        tool: "Bash",
        input: { command: "pnpm typecheck" },
        arg: "pnpm typecheck",
        title: "Ran",
        result: "Done in 2.8s",
      },
    ],
  },
  {
    name: "Search index",
    agent: "codex",
    ask: "Index the product catalog for search.",
    plan: "Reading how products are stored.",
    command: "pnpm test --filter search",
    progress: "",
    done: "Search finds products by name and tag, and the filter tests pass.",
    ran: " Test Files  3 passed (3)\n      Tests  27 passed (27)\n   Duration  1.86s",
  },
  {
    name: "Product pages",
    agent: "agy",
    ask: "Make the product pages load their images lazily.",
    plan: "Measuring the pages before and after.",
    command: "pnpm lighthouse --product",
    progress: "Scored 3 of 8 pages",
    done: "Product images load as they scroll into view.",
  },
  {
    name: "Checkout tests",
    agent: "claude",
    ask: "Cover the checkout with end-to-end tests.",
    plan: "The first flow is written. Running it next.",
    command: "pnpm test:e2e --filter checkout",
    progress: "",
    done: "The checkout has end-to-end tests, and they pass.",
    // What it did first, so its Inbox sheet shows its steps above the ask.
    before: [
      {
        tool: "Write",
        input: {
          file_path: `${home}/e2e/checkout.spec.ts`,
          content: `test("pays for a cart", async ({ page }) => {\n  await page.goto("/cart")\n  await page.getByRole("button", { name: "Checkout" }).click()\n  await expect(page).toHaveURL(/orders/)\n})`,
        },
        arg: "e2e/checkout.spec.ts",
        title: "Wrote",
        result: `File created successfully at: ${home}/e2e/checkout.spec.ts`,
      },
      {
        tool: "Edit",
        input: {
          file_path: `${home}/playwright.config.ts`,
          old_string: `testDir: "tests"`,
          new_string: `testDir: "e2e"`,
        },
        arg: "playwright.config.ts",
        title: "Edited",
        result: `The file ${home}/playwright.config.ts has been updated successfully.`,
      },
      {
        tool: "Bash",
        input: { command: "pnpm typecheck" },
        arg: "pnpm typecheck",
        title: "Ran",
        result: "Done in 3.2s",
      },
    ],
  },
  {
    name: "Stripe webhooks",
    // The deck's one Pi window: the cue that fails a turn shows an error no harness words.
    agent: "pi",
    ask: "Handle Stripe's payment webhooks.",
    plan: "Verifying the signature before reading the event.",
    command: "pnpm test --filter webhooks",
    progress: "Passed 11 of 64 webhook tests",
    done: "Payment webhooks are verified and recorded.",
  },
  {
    name: "Image pipeline",
    agent: "agy",
    ask: "Resize the product images at build time.",
    plan: "Generating three sizes of each image.",
    command: "pnpm images:build",
    progress: "Resized 120 of 340 images",
    done: "Every product image is built in three sizes.",
  },
  {
    name: "Order emails",
    agent: "claude",
    ask: "Send the customer an email when an order ships.",
    plan: "Reading how orders change state.",
    command: "pnpm test --filter emails",
    progress: "",
    done: "A shipped order sends its email, and the tests pass.",
    // What it did first, so its Inbox sheet (the plan) shows its steps above the ask.
    before: [
      {
        tool: "Bash",
        input: { command: "pnpm test --filter orders" },
        arg: "pnpm test --filter orders",
        title: "Ran",
        result: "12 passed in 1.9s",
      },
      {
        tool: "Bash",
        input: { command: "git log --oneline -5 -- src/lib/orders.ts" },
        arg: "git log --oneline -5 -- src/lib/orders.ts",
        title: "Ran",
        result: "5 commits",
      },
      {
        tool: "Write",
        input: {
          file_path: `${home}/docs/plans/order-emails.md`,
          content:
            "# Order emails\n\n1. Add a shipped-order email template\n2. Queue it when an order is marked shipped\n3. Test it with a sandbox order",
        },
        arg: "docs/plans/order-emails.md",
        title: "Wrote",
        result: `File created successfully at: ${home}/docs/plans/order-emails.md`,
      },
    ],
  },
  {
    name: "Inventory sync",
    // The deck's one Antigravity window, now the idle Antigravity agents are off it.
    agent: "agy",
    ask: "Sync stock counts from the warehouse feed.",
    plan: "Writing the job that reads the feed.",
    command: "pnpm test --filter inventory",
    progress: "",
    done: "Stock counts follow the warehouse feed, and the tests pass.",
  },
  {
    name: "Order status page",
    // The deck's one OpenCode window: the show cues are the same tool in every harness.
    agent: "opencode",
    ask: "Build the order status page.",
    plan: "Previewing the page on the dev server.",
    command: "pnpm dev",
    progress: "Ready on http://localhost:3000",
    done: "The order status page shows where an order is, step by step.",
  },
  {
    name: "Orders API",
    agent: "claude",
    ask: "Set up the API the storefront reads its orders, prices and stock from.",
    plan: "Splitting it into three endpoints, one teammate for each.",
    command: "pnpm api:dev",
    progress: "Listening on :8787",
    done: "The three endpoints answer, and the storefront reads from them.",
  },
]

// The three teammates the lead opens, numbered after its nine fellows: they ask, plan and run
// like the jobs, and are led by the lead.
const teammates: readonly Job[] = [
  {
    name: "Pricing endpoint",
    agent: "codex",
    ask: "Serve prices from the API.",
    plan: "Reading the price list into a route.",
    command: "pnpm test --filter pricing-api",
    progress: "Passed 3 of 40 pricing tests",
    done: "The pricing endpoint answers.",
  },
  {
    name: "Stock endpoint",
    agent: "agy",
    ask: "Serve stock levels from the API.",
    plan: "Writing the route for stock.",
    command: "pnpm test --filter stock-api",
    progress: "Ran 2 of 6 checks",
    done: "The stock endpoint answers.",
  },
  {
    name: "Cart endpoint",
    agent: "claude",
    ask: "Keep the cart in the API.",
    plan: "Writing the route that saves a cart.",
    command: "pnpm test --filter cart-api",
    progress: "Passed 4 of 36 cart tests",
    done: "The cart endpoint saves and returns a cart.",
  },
]

// What the other project's agents are at.
const elsewhere: readonly (readonly [string, ChatAgent])[] = [
  ["API reference", "claude"],
  ["Changelog", "codex"],
  ["Getting started", "agy"],
]

const allJobs: readonly Job[] = [...jobs, ...teammates]

const keyOf = (number: number, projectId = shop): TerminalKey => deskKey(projectId, number)

// Two of northwind's agents, which no cue acts on, sit this video out (Product pages and Image
// pipeline, both Antigravity's): the deck shows the other eight, and the numbers stay, so the
// teammates keep theirs (11 to 13) and every cue its agent. Search index stays, as the review cue's
// reviewer (the website's /vs pages ask it for one); Inventory sync, which finishes alone, took an
// Antigravity place, so the deck still shows all three harnesses.
const benched: ReadonlySet<number> = new Set([3, 6])
const onDeck = (number: number): boolean => !benched.has(number)

// The Canvas: windows on a grid three across, each a little off the line as windows end up when
// moved by hand, and big, so the deck fills the frame. Six fill the first two rows; the lead (the
// tenth) and the reviewer take the fourth, and the third row is left empty. The Canvas puts a new
// window in the free place showing most, nearest the middle of the deck it fits (the app fits it
// on open, so only rows with a window show), so the lead's three teammates land in that empty row,
// in a line just above the lead, and the deck keeps its size when they do. Each window's column,
// row and little offset, by its terminal's number.
const cells: Readonly<Record<number, readonly [number, number, number, number]>> = {
  1: [0, 0, 0, 10],
  4: [1, 0, 20, -12],
  5: [2, 0, -10, 16],
  7: [0, 1, -16, 4],
  8: [1, 1, 8, 16],
  9: [2, 1, 0, -8],
  2: [0, 3, -10, -6],
  10: [1, 3, 0, 0],
}
const windowSize = { width: 660, height: 280 }
// The space between windows' corners in the deck's saved layout, which Canvas, arranging
// its windows itself, no longer reads.
const columnPitch = 730
const rowPitch = 380
const place = (number: number) => {
  const [column, row, dx, dy] = cells[number]!
  return {
    position: { x: column * columnPitch + dx, y: row * rowPitch + dy },
    ...windowSize,
  }
}
const deskLayout = (): CanvasLayout => ({
  geometry: Object.fromEntries(
    jobs.flatMap((_, index) =>
      onDeck(index + 1)
        ? [
            [
              demoTerminalId({ projectId: shop, workspaceSessionId: session }, index + 1),
              place(index + 1),
            ] as const,
          ]
        : [],
    ),
  ),
})

// The storefront's project first, which the demo's transcripts and screens belong to.
const launchSeed = (now: number): WorkspaceSeed => ({
  projects: [
    {
      ...project(shop),
      sessions: [
        deskSession(
          now,
          jobs.flatMap((job, index) =>
            onDeck(index + 1) ? [agentTerminal(shop, index + 1, job.name, job.agent, working)] : [],
          ),
          deskLayout(),
        ),
      ],
    },
    {
      ...project(docs),
      sessions: [
        deskSession(
          now,
          elsewhere.map(([name, agent], index) =>
            agentTerminal(docs, index + 1, name, agent, working),
          ),
          undefined,
          now - 20 * 60_000,
        ),
      ],
    },
  ],
})

// What each conversation holds so far. Five agents also hold what they'll ask when the cues
// come: the checkout tests and the search index (in Codex's words) a permission, the order
// emails a plan and the inventory sync (in Antigravity's words) its implementation plan, the
// cart drawer a question with its own pick.
export const launchTranscripts = (now: number): Readonly<Record<string, DemoTranscript>> =>
  briefed(
    deskTranscripts(
      now,
      allJobs,
      home,
      {
        permissions: [launch.permission, launch.command],
        plans: [
          {
            number: launch.plan,
            subject: "Order emails plan",
            steps:
              "1. Add a shipped-order email template\n2. Queue it when an order is marked shipped\n3. Test it with a sandbox order",
          },
          // Antigravity's dialog holds neither: its plan is the artifact shown beside the window.
          { number: launch.agyPlan, subject: "1 artifact to review", steps: "" },
        ],
        question: {
          number: launch.question,
          id: "cart",
          header: "Cart",
          question: "Where should the cart be kept between visits?",
          options: [
            {
              id: "account",
              label: "In the customer's account (Recommended)",
              description: "Follows them across devices, with a cookie for guests.",
            },
            {
              id: "browser",
              label: "In the browser only",
              description: "Simple, but a new device starts with an empty cart.",
            },
            {
              id: "session",
              label: "In the server session",
              description: "No storage in the browser, but it expires with the session.",
            },
          ],
        },
      },
      promptOf,
    ),
  )

// A teammate's agent starts on Novadeck's doorbell notice, which it answers by reading the brief
// its lead sent it: the person never typed its task.
const nonces = ["Q7mT2c", "R4kW9x", "H2nB6p"]
const nonceOf = (number: number): string => nonces[number - jobs.length - 1]!
const noticeOf = (number: number): string =>
  `<novadeck-doorbell from='' ring='${nonceOf(number)}'/>`
const promptOf = (number: number, job: Job): string =>
  number > jobs.length ? noticeOf(number) : job.ask

// The teammates' conversations open on that ring, as the runner records it: the line is the
// doorbell's, and its lead's brief is the message it brought, which the chat draws as the lead's.
const briefed = (
  all: Readonly<Record<string, DemoTranscript>>,
): Readonly<Record<string, DemoTranscript>> =>
  Object.fromEntries(
    Object.entries(all).map(([id, transcript]) => {
      const number = Number(id)
      const [ring, ...rest] = transcript.items
      if (number <= jobs.length || !ring) return [id, transcript]
      const at = ring.at ?? 0
      const handle = demoHandle(number)
      const brief: AgentMessage = {
        id: `ring-${nonceOf(number)}-0`,
        hop: 1,
        from: {
          kind: "agent",
          terminalId: keyOf(launch.lead).terminalId,
          handle: demoHandle(launch.lead),
          agent: jobs[launch.lead - 1]!.agent,
        },
        to: {
          kind: "agent",
          terminalId: keyOf(number).terminalId,
          handle,
          agent: allJobs[number - 1]!.agent,
        },
        text: allJobs[number - 1]!.ask,
        sentAt: at - 3000,
        state: "delivered",
        held: null,
        deliveredAt: at,
      }
      return [
        id,
        {
          ...transcript,
          items: [{ ...ring, ring: { nonce: nonceOf(number), replies: false } }, ...rest],
          delivered: [brief],
        },
      ]
    }),
  )

// The agents at work print more as the video goes on, as a build or a test run does: every
// `pulseMs` each one still at work (not asking, not finished) takes one more step, for as many
// as `pulseMax`, and its screen shows it. A pulse is the lines an agent's command has printed at
// a step: its first line is drawn in place (a count that climbs), the rest after it (a log that
// grows). Antigravity's window shows no command, so its agent has none.
const pulseMs = 1500
const pulseMax = 200
type Pulse = (step: number) => readonly string[]
const counting =
  (verb: string, unit: string, from: number, of: number, by: number): Pulse =>
  (step) => [`${verb} ${Math.min(from + by * step, of)} of ${of} ${unit}`]
const logging =
  (first: string, line: (at: number) => string): Pulse =>
  (step) => [first, ...Array.from({ length: step }, (_, at) => line(at))]
const routes = ["/orders", "/prices", "/stock", "/orders/1042", "/cart"]
const pulses: Readonly<Record<number, Pulse>> = {
  [launch.question]: counting("Built", "routes", 14, 96, 2),
  [launch.failing]: counting("Passed", "webhook tests", 11, 64, 3),
  [launch.shows]: logging("Ready on http://localhost:3000", (at) =>
    at % 4 === 3
      ? `✓ Compiled /orders/[id] in ${240 + ((at * 37) % 180)}ms`
      : `GET /orders/${1040 + ((at * 3) % 9)} 200 in ${12 + ((at * 17) % 40)}ms`,
  ),
  [launch.lead]: logging(
    "Listening on :8787",
    (at) => `GET ${routes[at % routes.length]} 200 in ${6 + ((at * 11) % 24)}ms`,
  ),
  [launch.reports]: counting("Passed", "pricing tests", 3, 40, 2),
  [launch.asking]: counting("Passed", "cart tests", 4, 36, 2),
}
// A line of a log, under the result's first.
const logBlock =
  (text: string): Block =>
  (width) =>
    wrap([span(text, "muted")], width, { first: [span("    ", "muted")], rest: [span("    ")] })

// The page the order-status agent shows in the pane: its dev server's, as a snapshot. A
// page half built: the layout and the timeline are in, the tracking map is still a placeholder.
const paper = "#f7f8fa"
const ink = "#111827"
const muted = "#6b7280"
const rule = "#e5e7eb"
const accent = "#2563eb"
const sans = 'font-family="Helvetica, Arial, sans-serif"'
const mono = 'font-family="Menlo, Consolas, monospace"'
// The page 800 by 584, the shape of the pane beside its window in the 1280x720 window the
// launch video is captured in, so the pane is filled there (elsewhere it scrolls or leaves a band).
const page = (body: string): string => svg(1600, 1168, body, 584)
const step = (x: number, label: string, at: string, reached: boolean, current: boolean): string =>
  `<circle cx="${x}" cy="232" r="9" fill="${reached ? accent : "#ffffff"}" stroke="${reached ? accent : "#cbd5e1"}" stroke-width="2"/>` +
  (current
    ? `<circle cx="${x}" cy="232" r="15" fill="none" stroke="${accent}" opacity=".35"/>`
    : "") +
  `<text x="${x}" y="266" ${sans} font-size="13" font-weight="700" fill="${reached ? ink : muted}" text-anchor="middle">${label}</text>` +
  `<text x="${x}" y="284" ${sans} font-size="11" fill="${muted}" text-anchor="middle">${at}</text>`
const line = (name: string, quantity: string, price: string, y: number): string =>
  `<text x="56" y="${y}" ${sans} font-size="14" fill="${ink}">${name}</text>` +
  `<text x="360" y="${y}" ${sans} font-size="14" fill="${muted}" text-anchor="end">${quantity}</text>` +
  `<text x="440" y="${y}" ${sans} font-size="14" font-weight="700" fill="${ink}" text-anchor="end">${price}</text>` +
  `<line x1="56" y1="${y + 14}" x2="440" y2="${y + 14}" stroke="${rule}"/>`
const previewArtifact = (): SampleArtifact => ({
  item: {
    id: "northwind-order-preview",
    kind: "page",
    name: "localhost:3000",
    // A page's detail is its address, as the runner writes it.
    detail: "http://localhost:3000/orders/1042",
    path: null,
    url: "http://localhost:3000/orders/1042",
    lines: null,
    secret: false,
  },
  content: ready({
    kind: "page",
    url: "http://localhost:3000/orders/1042",
    shown: 1,
    live: false,
    snapshot: page(
      `<rect width="800" height="584" fill="${paper}"/>` +
        `<rect width="800" height="60" fill="#ffffff"/>` +
        `<line x1="0" y1="60" x2="800" y2="60" stroke="${rule}"/>` +
        `<rect x="56" y="20" width="20" height="20" rx="5" fill="${accent}"/>` +
        `<text x="86" y="37" ${sans} font-size="19" font-weight="700" fill="${ink}">Northwind</text>` +
        `<text x="520" y="35" ${sans} font-size="13" fill="${muted}">Shop</text>` +
        `<text x="572" y="35" ${sans} font-size="13" fill="${muted}">Orders</text>` +
        `<text x="640" y="35" ${sans} font-size="13" fill="${muted}">Account</text>` +
        `<text x="56" y="108" ${sans} font-size="11" font-weight="700" letter-spacing="2" fill="${accent}">ORDER 1042</text>` +
        `<text x="56" y="148" ${sans} font-size="30" font-weight="700" fill="${ink}">Your order is on its way</text>` +
        `<text x="56" y="174" ${sans} font-size="13" fill="${muted}">Placed Tuesday, shipped Thursday. Arrives by Monday.</text>` +
        `<line x1="110" y1="232" x2="690" y2="232" stroke="#cbd5e1" stroke-width="2"/>` +
        `<line x1="110" y1="232" x2="430" y2="232" stroke="${accent}" stroke-width="2"/>` +
        step(110, "Placed", "Tue 9:41", true, false) +
        step(270, "Packed", "Wed 14:05", true, false) +
        step(430, "Shipped", "Thu 8:12", true, true) +
        step(690, "Delivered", "Mon", false, false) +
        `<text x="56" y="340" ${sans} font-size="11" font-weight="700" letter-spacing="2" fill="${accent}">IN THIS ORDER</text>` +
        line("Canvas tote, natural", "×1", "$38.00", 372) +
        line("Enamel mug, 350 ml", "×2", "$32.00", 408) +
        line("Notebook, dotted", "×3", "$27.00", 444) +
        `<text x="56" y="486" ${sans} font-size="14" font-weight="700" fill="${ink}">Total</text>` +
        `<text x="440" y="486" ${sans} font-size="14" font-weight="700" fill="${ink}" text-anchor="end">$97.00</text>` +
        // The tracking map, not in yet: the layout's placeholder.
        `<rect x="490" y="340" width="254" height="150" rx="10" fill="#eef1f6" stroke="#cbd5e1" stroke-dasharray="6 5"/>` +
        `<line x1="490" y1="340" x2="744" y2="490" stroke="#dde3ec"/>` +
        `<line x1="744" y1="340" x2="490" y2="490" stroke="#dde3ec"/>` +
        `<rect x="552" y="403" width="130" height="24" rx="4" fill="${paper}"/>` +
        `<text x="617" y="419" ${mono} font-size="11" fill="${muted}" text-anchor="middle">tracking-map.tsx</text>`,
    ),
  }),
})

// Then the agent's three takes on the page's Track package button, which the page still lacks,
// as a screenshot of them side by side for the person to pick from.
const button = (x: number, label: string, take: string, note: string, face: string): string =>
  `<rect x="${x}" y="112" width="232" height="262" rx="12" fill="#ffffff" stroke="${rule}"/>` +
  `<text x="${x + 22}" y="146" ${sans} font-size="11" font-weight="700" letter-spacing="2" fill="${accent}">${label}</text>` +
  `<text x="${x + 22}" y="170" ${sans} font-size="15" font-weight="700" fill="${ink}">${take}</text>` +
  face +
  `<text x="${x + 116}" y="340" ${sans} font-size="12" fill="${muted}" text-anchor="middle">${note}</text>`
const variantsArtifact = (): SampleArtifact => ({
  item: {
    id: "northwind-track-button",
    kind: "image",
    name: "track-button.png",
    detail: "1600 × 900 PNG",
    path: `${home}/screenshots/track-button.png`,
    url: null,
    lines: null,
    secret: false,
  },
  content: ready({
    kind: "image",
    src: svg(
      1600,
      900,
      `<rect width="800" height="450" fill="${paper}"/>` +
        `<text x="40" y="58" ${sans} font-size="11" font-weight="700" letter-spacing="2" fill="${accent}">ORDER 1042 · TRACK PACKAGE</text>` +
        `<text x="40" y="88" ${sans} font-size="22" font-weight="700" fill="${ink}">Three takes on the button</text>` +
        button(
          40,
          "A",
          "Solid",
          "The page's one strong action",
          `<rect x="66" y="222" width="180" height="46" rx="8" fill="${accent}"/>` +
            `<text x="156" y="251" ${sans} font-size="15" font-weight="700" fill="#ffffff" text-anchor="middle">Track package</text>`,
        ) +
        button(
          284,
          "B",
          "Outline",
          "Quieter beside the timeline",
          `<rect x="310" y="222" width="180" height="46" rx="8" fill="#ffffff" stroke="${accent}" stroke-width="2"/>` +
            `<text x="400" y="251" ${sans} font-size="15" font-weight="700" fill="${accent}" text-anchor="middle">Track package</text>`,
        ) +
        button(
          528,
          "C",
          "With the carrier",
          "Says who has it and when",
          `<rect x="554" y="214" width="180" height="62" rx="8" fill="${accent}"/>` +
            `<text x="644" y="240" ${sans} font-size="15" font-weight="700" fill="#ffffff" text-anchor="middle">Track package</text>` +
            `<text x="644" y="260" ${sans} font-size="11" fill="#dbeafe" text-anchor="middle">UPS · arrives Monday</text>`,
        ),
    ),
  }),
})

// What the same agent has changed in the project to get there, shown as the pane shows an
// agent's whole change: the working tree against HEAD, file by file.
const changesRoot = home
const changesArtifact = (): SampleArtifact => {
  const made = sample("northwind-order-changes", "Changes · northwind", {
    root: changesRoot,
    base: "main",
    start: {
      "src/lib/orders.ts": fileText(
        'import { db } from "./db"',
        'import type { Order } from "./types"',
        "",
        "// Orders, as the storefront reads them.",
        "export const listOrders = async (customer: string) => {",
        "  return db.orders.where({ customer })",
        "}",
        "",
        "export const countOrders = async (customer: string) => {",
        "  return (await listOrders(customer)).length",
        "}",
        "",
        "export const getOrder = async (id: string) => {",
        "  const order = await db.orders.find(id)",
        "  return order",
        "}",
        "",
        "export const cancelOrder = async (id: string) => {",
        "  return db.orders.update(id, { cancelled: true })",
        "}",
        "",
        "export const reopenOrder = async (id: string) => {",
        "  return db.orders.update(id, { cancelled: false })",
        "}",
        "",
        "export const lastOrder = async (customer: string) => {",
        "  return (await listOrders(customer)).at(-1)",
        "}",
        "",
        "const placed = (order: Order) => order.placedAt",
        "",
        "export const placedAt = (order: Order) => placed(order)",
      ),
    },
    steps: [
      {
        id: "uncommitted",
        subject: "",
        time: null,
        set: {
          "src/app/orders/[id]/page.tsx": fileText(
            'import { OrderTimeline } from "@/components/OrderTimeline"',
            'import { getOrder } from "@/lib/orders"',
            "",
            "export default async function OrderPage({ params }: { params: { id: string } }) {",
            "  const order = await getOrder(params.id)",
            "  return <OrderTimeline steps={order.steps} />",
            "}",
          ),
          "src/components/OrderTimeline.tsx": fileText(
            "export const OrderTimeline = ({ steps }: { steps: Step[] }) => (",
            '  <ol className="timeline">',
            "    {steps.map((step) => (",
            "      <li key={step.name} data-reached={step.at !== null}>{step.name}</li>",
            "    ))}",
            "  </ol>",
            ")",
          ),
          "src/lib/orders.ts": fileText(
            'import { db } from "./db"',
            'import type { Order } from "./types"',
            "",
            "// Orders, as the storefront reads them.",
            "export const listOrders = async (customer: string) => {",
            "  return db.orders.where({ customer })",
            "}",
            "",
            "export const countOrders = async (customer: string) => {",
            "  return (await listOrders(customer)).length",
            "}",
            "",
            "export const getOrder = async (id: string) => {",
            "  const order = await db.orders.find(id)",
            "  return { ...order, steps: stepsOf(order) }",
            "}",
            "",
            "export const cancelOrder = async (id: string) => {",
            "  return db.orders.update(id, { cancelled: true })",
            "}",
            "",
            "export const reopenOrder = async (id: string) => {",
            "  return db.orders.update(id, { cancelled: false })",
            "}",
            "",
            "export const lastOrder = async (customer: string) => {",
            "  return (await listOrders(customer)).at(-1)",
            "}",
            "",
            "const placed = (order: Order) => order.placedAt",
            "",
            "// Placed, packed, shipped, delivered: the ones with a time have been reached.",
            "const stepsOf = (order: Order) => [",
            '  { name: "Placed", at: order.placedAt },',
            '  { name: "Packed", at: order.packedAt },',
            '  { name: "Shipped", at: order.shippedAt },',
            '  { name: "Delivered", at: order.deliveredAt },',
            "]",
            "",
            "export const placedAt = (order: Order) => placed(order)",
          ),
        },
      },
    ],
  })
  // As the runner names a change: its folder, and its totals.
  return { ...made, item: { ...made.item, path: changesRoot } }
}

// Four more things the same agent shows, one kind each: a recording of the checkout, the
// invoice of the order its page is about, a 3D model of the arm that packs it, and a folder of
// screenshots. The model and the folder load when first shown, so the try demo's bundle (which
// holds this module) carries neither.
const videoArtifact = (): SampleArtifact => ({
  item: {
    id: "northwind-checkout-walkthrough",
    kind: "video",
    name: "checkout-walkthrough.webm",
    detail: "640 × 360 WebM, 4 s",
    path: `${home}/recordings/checkout-walkthrough.webm`,
    url: null,
    lines: null,
    secret: false,
  },
  content: videoContent(clipSize),
  file: { read: clip },
})
const pdfArtifact = (): SampleArtifact => {
  const bytes = invoiceBytes()
  return {
    item: {
      id: "northwind-invoice-1042",
      kind: "pdf",
      name: "invoice-1042.pdf",
      detail: "1 page, Letter",
      path: `${home}/invoices/invoice-1042.pdf`,
      url: null,
      lines: null,
      secret: false,
    },
    content: pdfContent(bytes.length),
    file: { read: async () => bytes },
  }
}
// And the week's orders as a CSV export, which the pane reads as a table.
const ordersCsvPath = `${home}/exports/orders-week.csv`
const ordersCsvLines = [
  "order,placed,customer,items,total,status",
  "1031,Mon 08:05,Ana Ruiz,2,$54.00,Delivered",
  "1032,Mon 09:48,Ben Okafor,1,$18.50,Delivered",
  "1033,Mon 11:20,Chloé Martin,4,$112.00,Delivered",
  "1034,Mon 13:02,Dev Patel,1,$38.00,Delivered",
  "1035,Mon 14:37,Eva Novak,3,$76.40,Delivered",
  "1036,Mon 16:15,Femi Adeyemi,2,$49.00,Shipped",
  "1037,Mon 18:52,Grace Lin,5,$143.20,Shipped",
  "1038,Mon 21:30,Hugo Silva,1,$22.00,Shipped",
  "1039,Tue 07:14,Iris Berg,2,$61.00,Shipped",
  "1040,Tue 08:03,Jonas Weber,3,$88.50,Shipped",
  "1041,Tue 08:56,Kai Tanaka,1,$32.00,Shipped",
  "1042,Tue 09:41,Lena Kowalska,3,$102.00,Shipped",
  "1043,Tue 11:27,Mia Rossi,2,$45.00,Packed",
  "1044,Tue 13:05,Noah Kim,1,$19.90,Placed",
]
const csvArtifact = (): SampleArtifact => ({
  item: {
    id: "northwind-orders-week",
    kind: "file",
    name: "orders-week.csv",
    detail: "exports/orders-week.csv",
    path: ordersCsvPath,
    url: null,
    lines: null,
    secret: false,
  },
  content: ready(fileLines(ordersCsvPath, ordersCsvLines, { from: 1, to: ordersCsvLines.length })),
})
const modelArtifact = async (): Promise<SampleArtifact> => {
  const { modelSamples } = await import("../showcase/model-samples")
  const { arm } = modelSamples
  return {
    ...arm,
    item: {
      ...arm.item,
      id: "northwind-packing-arm",
      name: "packing-arm.gltf",
      detail: "glTF, animated",
      path: `${home}/models/packing-arm.gltf`,
    },
  }
}
const folderArtifact = async (): Promise<SampleArtifact> => {
  const { createFolder, folderItem, renderFiles } = await import("../showcase/folders")
  const { renderMedia } = await import("../showcase/folder-samples")
  // The renders' stills and its clip: no report or bracket in a folder of the storefront's.
  const files = renderFiles(Date.now(), renderMedia).filter(
    (file) => file.kind === "image" || file.kind === "video",
  )
  return folderItem(
    "northwind-screenshots",
    "screenshots",
    createFolder(`${home}/screenshots`, files),
  )
}

// The question the asking teammate puts to the person, and to its lead too, as the `ask` tool
// has it do: the lead knows the answer.
const teammateAskId = "launch-teammate-ask"
const question = {
  subject: "Which API version does the storefront call?",
  body: "The cart route has to match what the storefront sends. I can't tell from the code whether it calls v1 or v2, and I'd rather not guess.",
} as const
const leadsAnswer = "The storefront calls v2, on port 8787. v1 is retired."
const teammateAsk = (number: number, now: number): InboxEntry => {
  const job = allJobs[number - 1]!
  return {
    id: teammateAskId,
    source: {
      projectId: shop,
      workspaceSessionId: session,
      terminalId: demoTerminalId({ projectId: shop, workspaceSessionId: session }, number),
      handle: demoHandle(number),
      agent: job.agent,
      title: job.name,
      projectName: shop,
    },
    at: now,
    stopped: false,
    seen: false,
    kind: "ask",
    ask: { ...question, details: null, hardToUndo: null, shape: { type: "text" } },
  }
}

// The review one agent asks of another, and the reviewer's answer.
const reviewAsk =
  "Can you review my cart drawer change? It's in src/components/CartDrawer.tsx and the header's cart button."
const reviewAnswer =
  "Reviewed. One thing to fix: the drawer doesn't trap focus, so Tab moves to the page behind it. The rest reads well, and the open and close are smooth."

// What the table's agent writes mid-turn: its drawer's timings, as a Markdown table. At a Grid
// window's 114 columns and 19 rows Claude Code boxes it with a rule under every row, so the box
// fills the window and the words before it scroll away (Claude Code 2.1.332 was probed with this
// very text), where Agent Chat sets it with its words, a line a row.
export const tableReply = [
  "The drawer opens from the header on every page. I timed it on a throttled phone (4x CPU, Fast 4G), median of 20 opens, the first and the repeats:",
  "",
  "| Route | Page | First | Repeat | JS | Note |",
  "| --- | --- | --- | --- | --- | --- |",
  "| / | Home | 182 ms | 41 ms | 6.2 kB | Prefetch on hover |",
  "| /products/[slug] | Product | 204 ms | 44 ms | 6.2 kB | Add to cart opens |",
  "| /categories/[slug] | Category | 176 ms | 39 ms | 6.2 kB | Same as home |",
  "| /search | Search | 231 ms | 52 ms | 6.2 kB | Results re-render |",
  "| /checkout | Checkout | n/a | n/a | 0 kB | Cart is the page |",
].join("\n")

// The plan the plan's agent writes, in the file Claude Code keeps its plans in.
const planPath = "/home/dev/.claude/plans/order-emails.md"
const planArtifact = (): SampleArtifact => ({
  item: {
    id: "northwind-order-emails-plan",
    kind: "plan",
    name: "Order emails",
    detail: planPath,
    path: planPath,
    url: null,
    lines: null,
    secret: false,
    plan: { agent: "Claude Code", role: "root", source: "file" },
  },
  content: ready({
    kind: "plan",
    text: [
      "# Order emails",
      "",
      "Email the customer when their order ships, with the same timeline as the order page.",
      "",
      "## Steps",
      "",
      "1. Add a shipped-order email template, `emails/shipped.tsx`",
      "2. Queue it when an order is marked shipped",
      "3. Test it with a sandbox order",
      "",
      "## Open questions",
      "",
      "- Send it from the store's address, or a no-reply one?",
    ].join("\n"),
    truncated: false,
    // Shown, not watched: there's no file to save an edit to, as storefront's shown plan.
    writable: false,
    skill: false,
  }),
})

// The implementation plan the inventory sync writes, as Antigravity does: an artifact in its
// conversation's folder under `brain`, written for review (the runner shows it beside the
// window as the artifact is written, as it does Claude Code's plan file).
const agyPlanPath =
  "/home/dev/.gemini/antigravity-cli/brain/6f3b2c1e-9d47-4a85-b0c2-5e1d8a7f4c39/implementation_plan.md"
const agyPlanArtifact = (): SampleArtifact => ({
  item: {
    id: "northwind-inventory-sync-plan",
    kind: "plan",
    name: "Stock sync",
    detail: agyPlanPath,
    path: agyPlanPath,
    url: null,
    lines: null,
    secret: false,
    plan: { agent: "Antigravity", role: "root", source: "file" },
  },
  content: ready({
    kind: "plan",
    text: [
      "# Stock sync",
      "",
      "Keep the storefront's stock counts in step with the warehouse feed.",
      "",
      "## Steps",
      "",
      "1. Read the warehouse feed on a schedule",
      "2. Update each product's stock count from it",
      "3. Test it against a sample feed",
    ].join("\n"),
    truncated: false,
    // A file the runner reads whole, so writable, as companions/content.ts has it: its pane says
    // nothing of being read-only, as the real one doesn't.
    writable: true,
    skill: false,
  }),
})

// How long the lead takes to answer its teammate once the doorbell rang it awake.
// (long enough for a capture to show the teammate's ask on its own first)
const answersMs = 4000
// And how long it takes to answer the teammate whose question the video follows (3.2 s longer, so the
// question holds a while in the Inbox and the lead's pane before the answer lands, as the camera
// glides onto the pane).
const teammateAnswersMs = 7200

// How far apart the agents finish, so the Canvas turns green in a ripple.
const rippleMs = 60
const finishesAfterMs = 200
// How long the search index's tests run once the person allows them, before it reports done.
const commandRunsMs = 2000
// How long the lead takes to read a teammate's report, when it rests, before it ends its turn.
const ackMs = 1500
// How long the table's agent takes to write its table once the cue fires.
const tableMs = 300

// The video's beats, one cue each, for the debug panel's "Launch" group to fire at the frame a
// capture wants (see `launchGroups`). Each does nothing twice, nor before it can: a cue
// already fired, one whose ground isn't there yet (the teammate's ask before the teammates
// open), or one whose agent has ended its turn since `finishAll`, is ignored. `finishAll` leaves
// an agent waiting on the person to wait, as it would: the cues that make it ask are for the
// person to answer first.
export type LaunchCues = {
  // One agent asks to run its tests, one fails its turn and one finishes with a report: the
  // marks the windows and tabs show for asking, failed and done, beside all that work.
  readonly states: () => void
  // A permission ("Run `pnpm test:e2e`?"), a plan to approve and a question with the agent's
  // pick, all at once: the Inbox's badge reads 3. Each can be rung alone.
  readonly asks: () => void
  readonly permission: () => void
  readonly plan: () => void
  readonly question: () => void
  // A Codex agent asks, in Codex's own words, to run its tests ("Would you like to run the
  // following command?"): Search index, beside the Claude Code agents' asks above. Its tests
  // are the last of its task: allowed, they run, pass, and it ends its turn with its done
  // report (a done mark and an Update entry) about 2 s later. It and `askReview` (whose reviewer
  // it is) each do nothing once the other has run.
  readonly command: () => void
  // An Antigravity agent asks the person to approve its implementation plan, in Antigravity's
  // own words ("1 artifact to review": Approve, Reject, Tell it what to change): Inventory
  // sync, whose plan is the artifact it shows beside its window as it asks, and the Inbox
  // sheet's plan box reads. It shows the plan without opening the window. Answered, it goes on
  // working on the person's choice, as Antigravity takes it as its next request.
  readonly agyPlan: () => void
  // One agent's turn ends in an error: a Trouble entry, and its line goes red.
  readonly fail: () => void
  // One agent ends its turn with a report: a done mark and an Update entry.
  readonly finishOne: () => void
  // The lead opens three teammates, which its team wire draws to, and rests while they work.
  // Each starts on the doorbell's notice, and its lead's brief arrives as a message.
  readonly teammates: () => void
  // A teammate asks the person what only its lead knows, and messages the lead the same
  // question at once. The ask shows as an Inbox entry; the idle lead, rung awake, works and
  // answers: the answer is sent about 8 s after the cue and lands about 0.8 s later, which is
  // when the teammate acts on it and withdraws its ask: the row leaves the Inbox. The person types nothing.
  readonly teammateAsks: () => void
  // A teammate ends its turn with its done report (a done mark and an Update entry) and sends the
  // same report to its lead, as a message: the lead is rung.
  readonly teammateDone: () => void
  // The order-status agent shows its page in the pane beside its window, then its changes, as
  // diffs, or its three takes on the page's Track package button, as a screenshot. An open
  // waits for a terminal the person isn't on, so `goThere`, given, takes them to the agent's
  // first, as the video shows: then it opens beside the window.
  readonly show: (goThere?: (key: TerminalKey) => void) => void
  readonly showChanges: (goThere?: (key: TerminalKey) => void) => void
  readonly showVariants: (goThere?: (key: TerminalKey) => void) => void
  // The same agent shows, one by one, a recording of its checkout (a video), the order's invoice
  // (a PDF), the packing arm (an animated 3D model) and a folder of screenshots, each as an
  // item joining the pane's bar, after `goThere` as above. They work after the cues above ran
  // or without them; the model and the folder load first, a moment on.
  readonly showVideo: (goThere?: (key: TerminalKey) => void) => void
  readonly showPdf: (goThere?: (key: TerminalKey) => void) => void
  readonly showModel: (goThere?: (key: TerminalKey) => void) => void
  readonly showFolder: (goThere?: (key: TerminalKey) => void) => void
  // And the week's orders as a CSV export, read as a table, the same way.
  readonly showCsv: (goThere?: (key: TerminalKey) => void) => void
  // With the Files panel on (see `launchFiles`), the agents that work begin writing files, one at
  // once and the rest every few seconds: the tree changes as it is open.
  readonly writeFiles: () => void
  // An agent asks another to review its change, by message (Cart drawer asks Search index), and
  // the reviewer answers about 4 s after it lands, as long as it's still at that turn. The
  // exchange reads in either one's Messages pane. Neither is woken once the ripple ran, nor one
  // that waits on the person.
  readonly askReview: () => void
  // The cart drawer's agent writes its drawer's timings as a Markdown table, mid-turn, and works
  // on (so it can still ask its question): its window draws the table as Claude Code does at its
  // width, its Agent Chat as a table, about 0.3 s after the cue. Not while its question waits on
  // the person, nor after everyone finished; once written, never again.
  readonly table: () => void
  // The plan's agent shows its plan, the file it writes it in, in the pane beside its window,
  // after `goThere`, given, as the shows above.
  readonly showPlan: (goThere?: (key: TerminalKey) => void) => void
  // With agent worktrees on, as they start, the Worktrees panel changes as it
  // is open: Search index's running checks pass, and, once the lead opened its teammates (5a),
  // Cart endpoint's worktree opens its pull request, which starts its own checks.
  readonly checksPass: () => void
  // Every agent of both projects ends its turn, one after another, but the ones still waiting
  // on the person: an unanswered request, or a teammate and its lead while their exchange is
  // on its way (they finish when it settles). Each teammate messages its lead its report as it
  // finishes, and the lead finishes after those reach it (about 1 s on).
  readonly finishAll: () => void
}

const cuesOf = new WeakMap<Backend, LaunchCues>()

/** The cues of a backend `createLaunch` made, however wrapped. Nothing for any other. */
export const launchCuesOf = (backend: Backend): LaunchCues | undefined => cuesOf.get(backend)

// The agent is at work and waits on nothing: the one state a cue may take on.
const busy = (found: TerminalMetadata | undefined): found is TerminalMetadata =>
  found?.state === "running" && found.agent?.working === true && !found.agent.attention

// The launch demo's parts, for `plainDemo` to put round the demo's own: `under` the
// conversations (the seed, its messages, its pane, and a view of the workspace and the sink),
// `wrap` round them (an agent that is answered or told goes back to work, and works until it
// finishes), and `over` the whole (the cues).
export const createLaunch = (turns: DemoTurns, now: number) => {
  // Built here, not at the top of the module: the try demo bundles this module without running it.
  const asking = demoHandle(launch.asking)
  const reporting = demoHandle(launch.reports)
  const lead = demoHandle(launch.lead)
  const preview = previewArtifact()
  const changes = changesArtifact()
  const variants = variantsArtifact()
  const plan = planArtifact()
  const video = videoArtifact()
  const invoice = pdfArtifact()
  const csv = csvArtifact()
  const agyPlan = agyPlanArtifact()
  const messages = createDemoMessages([deskMessages(shop, allJobs.length)], false, (target, id) =>
    latest === undefined ? true : terminalOf(latest, { ...target, terminalId: id }) !== undefined,
  )
  const showcase = createShowcase({
    agents: [],
    shown: [
      {
        key: keyOf(launch.shows),
        handle: demoHandle(launch.shows),
        artifacts: [preview, changes, variants, video, invoice, csv],
      },
      { key: keyOf(launch.plan), handle: demoHandle(launch.plan), artifacts: [plan] },
      {
        key: keyOf(launch.agyPlan),
        handle: demoHandle(launch.agyPlan),
        artifacts: [agyPlan],
      },
    ],
  })
  let latest: Workspace | undefined
  let sink: BackendSink | undefined
  // The chat of the conversations the demo has, which a message that lands is delivered into.
  let chatOf: DemoChat | undefined
  // An agent of northwind as a message's sender, as the runner lists it.
  const partyOf = (number: number): MessageParty => ({
    kind: "agent",
    terminalId: keyOf(number).terminalId,
    handle: demoHandle(number),
    agent: allJobs[number - 1]!.agent,
  })
  const target = { projectId: shop, workspaceSessionId: session }
  const terminal = (number: number): TerminalMetadata | undefined =>
    terminalOf(latest, keyOf(number))

  // How many steps each pulsing agent has taken, and what its screen shows at its step. A line
  // keeps its block while its text stays, so a log grows by appending and only a count redraws.
  const steps = createStore<Readonly<Record<number, number>>>({})
  const blocks = new Map<string, Block>()
  const lineBlock = (text: string, first: boolean, agent: ChatAgent): Block => {
    const id = `${first || agent === "opencode" ? agent : ""}|${text}`
    const known = blocks.get(id)
    if (known) return known
    // OpenCode's output is all one indent, with no marked first line.
    const made = first || agent === "opencode" ? resultBlock([text], agent) : logBlock(text)
    blocks.set(id, made)
    return made
  }
  const drawn = new Map<number, { readonly taken: number; readonly tail: readonly Block[] }>()
  const liveOf = (number: number, job: Job) => {
    const pulse = pulses[number]
    if (!pulse) return undefined
    return {
      getSnapshot: (): readonly Block[] => {
        const taken = steps.getSnapshot()[number] ?? 0
        const known = drawn.get(number)
        if (known?.taken === taken) return known.tail
        const tail = pulse(taken).map((text, at) => lineBlock(text, at === 0, job.agent))
        drawn.set(number, { taken, tail })
        return tail
      },
      subscribe: steps.subscribe,
    }
  }
  // The agents that have asked something: what they printed before stays as it was, as a finished
  // command does in a real harness's scrollback once the conversation goes on.
  const frozen = new Set<number>()
  const pulse = (): void => {
    if (typeof document !== "undefined" && document.hidden) return
    const moving = Object.keys(pulses)
      .map(Number)
      .filter(
        (number) =>
          !frozen.has(number) &&
          (steps.getSnapshot()[number] ?? 0) < pulseMax &&
          busy(terminal(number)),
      )
    if (!moving.length) return
    steps.update((was) => ({
      ...was,
      ...Object.fromEntries(moving.map((number) => [number, (was[number] ?? 0) + 1])),
    }))
  }

  const work = (key: TerminalKey): void => {
    const found = terminalOf(latest, key)
    if (found?.state === "running" && found.agent) turns.work(key, found)
  }
  // Rings an agent awake if it rests: one already at work is left to it.
  const wake = (key: TerminalKey): void => {
    // Not once the demo stopped, nor for an agent `finishAll` ended.
    if (!sink || rippled.has(key.terminalId)) return
    const found = terminalOf(latest, key)
    if (found?.state === "running" && found.agent && !found.agent.working) work(key)
  }

  // A cue that acts on one terminal's agent, if it's there and at work.
  const on = (
    number: number,
    act: (key: TerminalKey, found: TerminalMetadata) => void,
  ): boolean => {
    const found = terminal(number)
    if (!busy(found)) return false
    act(keyOf(number), found)
    return true
  }
  const asked = new Set<number>()
  const ask = (number: number, kind: "permission" | "plan" | "question"): void => {
    if (asked.has(number)) return
    on(number, (key, found) => {
      asked.add(number)
      frozen.add(number)
      turns.ask(key, found, kind, 1)
    })
  }
  // The agents the person told no, or whose words they took without going on, or that ended
  // a turn a cue of its own chose: they wait at their prompt, and no cue ends a turn for them.
  const resting = new Set<string>()
  // The agents whose turn ended for a message they sent or answered, not because the person's task
  // is done: the doorbell rings them (they are settled), and the ripple still ends them in their place.
  const between = new Set<string>()
  // Ends the turn of the agent at work in terminal `number` with `reply`, which settles it: the
  // doorbell rings only an agent at rest, as the runner's does.
  const endTurn = (number: number, reply: string): void => {
    const found = terminal(number)
    if (!found || !busy(found)) return
    between.add(found.id)
    turns.finish(keyOf(number), found, "completed", { after: finishesAfterMs, reply })
  }
  // The agents `finishAll`'s ripple has ended (or has begun to), which it never ends twice.
  const rippled = new Set<string>()
  const shown = new Set<string>()
  let opened = false
  let teammateAsked = false
  let reviewAsked = false
  let tabled = false
  let checksPassed = false
  let failed = false
  let finished = false
  let reported = false
  // Once `finishAll` ran, no cue starts an agent's turn again.
  let ended = false
  // Whether the teammate and its lead have had their exchange out: the lead's answer landed, or
  // a stop ended it.
  let exchanged = false
  // The exchange is out: if everyone finished meanwhile, those it held finish now.
  const settle = (): void => {
    if (exchanged) return
    exchanged = true
    if (ended) ripple()
  }

  const cues: LaunchCues = {
    permission: () => !ended && ask(launch.permission, "permission"),
    plan: () => !ended && ask(launch.plan, "plan"),
    question: () => !ended && ask(launch.question, "question"),
    // Not once the review is asked: its reviewer is the command's agent, and answers it.
    command: () => !ended && !reviewAsked && ask(launch.command, "permission"),
    agyPlan: () => {
      if (ended || asked.has(launch.agyPlan) || !busy(terminal(launch.agyPlan))) return
      // Written first, then asked about: the artifact is on the bar when the review shows.
      upsert(agyPlan, launch.agyPlan)
      ask(launch.agyPlan, "plan")
    },
    asks: () => {
      cues.permission()
      cues.plan()
      cues.question()
    },
    fail: () => {
      if (failed || ended) return
      failed = on(launch.failing, (key, found) => {
        resting.add(found.id)
        // As Codex records a turn the API cut short: its `task_complete` carries the error, and
        // the agent said nothing. The message is the one harnesses/codex/src/failures.test.ts
        // uses for such a turn.
        turns.finish(key, found, "failed", { after: finishesAfterMs, error: "stream disconnected" })
      })
    },
    finishOne: () => {
      if (finished || ended) return
      const job = jobs[launch.finishes - 1]!
      finished = on(launch.finishes, (key, found) => {
        resting.add(found.id)
        turns.finish(key, found, "completed", {
          after: finishesAfterMs,
          reply: job.done,
          done: { subject: `${job.name} is done`, body: job.done },
        })
      })
    },
    states: () => {
      cues.permission()
      cues.fail()
      cues.finishOne()
    },
    teammates: () => {
      // Its lead has to be there, and at work, to open them.
      if (opened || ended || !sink || !busy(terminal(launch.lead))) return
      opened = true
      sink.dispatch(
        teammates.map((job, index) => ({
          type: "terminal/add" as const,
          target,
          terminal: agentTerminal(
            shop,
            jobs.length + index + 1,
            job.name,
            job.agent,
            working,
            keyOf(launch.lead).terminalId,
            true,
          ),
          // Placed by the Canvas itself, in their lead's team.
          anchor: keyOf(launch.lead).terminalId,
          select: false,
        })),
      )
      // Their worktrees, which head to their lead's branch (the Worktrees panel hangs them under
      // the lead's).
      teammates.forEach((job, index) =>
        worksOf()?.plant(
          {
            projectId: shop,
            terminalId: keyOf(jobs.length + index + 1).terminalId,
            branch: `agent/${slugOf(job.name)}`,
          },
          { ...launchTeamPlans.find(([title]) => title === job.name)![1], title: job.name },
        ),
      )
      // Each teammate's brief, from its lead, which its first turn reads.
      teammates.forEach((job, index) =>
        messages.send(target, lead, demoHandle(jobs.length + index + 1), job.ask),
      )
      on(launch.lead, (key, found) => turns.rest(key, found))
    },
    teammateAsks: () => {
      // Its teammate has to be there, and at work, to ask.
      if (teammateAsked || ended || !opened) return
      const inbox = backendInbox()
      if (!inbox) return
      if (!on(launch.asking, () => undefined)) return
      teammateAsked = true
      inbox.add(teammateAsk(launch.asking, Date.now()))
      // And its lead, so it knows what the teammate waits on; the rung lead answers.
      const sent = messages.send(
        target,
        asking,
        lead,
        `${question.subject} ${question.body}`,
        () => {
          chatOf?.deliver(
            keyOf(launch.lead),
            partyOf(launch.asking),
            `${question.subject} ${question.body}`,
          )
          wake(keyOf(launch.lead))
          // The lead answers unless the person took it some other way meanwhile, as Escape does.
          const epoch = turns.epoch(keyOf(launch.lead))
          setTimeout(() => {
            if (!sink) return
            if (turns.epoch(keyOf(launch.lead)) !== epoch) {
              settle()
              return
            }
            const replied = messages.send(
              target,
              lead,
              asking,
              leadsAnswer,
              // Its lead answered first: the teammate acts on that, and withdraws its ask.
              () => {
                // Its lead's message reaches the teammate at work at a tool call, so the chat has it
                // in the ring that started the turn.
                chatOf?.deliver(keyOf(launch.asking), partyOf(launch.lead), leadsAnswer, {
                  midTurn: true,
                })
                backendInbox()?.resolve(teammateAskId, "withdrawn")
                // An agent the ripple ended is not taken back to work by a late answer.
                if (!rippled.has(keyOf(launch.asking).terminalId)) work(keyOf(launch.asking))
                settle()
              },
              () => {
                settle()
              },
            )
            if (!replied) settle()
            else {
              chatOf?.sent(keyOf(launch.lead), asking, leadsAnswer)
              // Having answered, the lead ends its turn: the next message rings it.
              endTurn(launch.lead, `Told @${asking} the storefront calls v2.`)
            }
          }, teammateAnswersMs)
        },
        () => {
          settle()
        },
      )
      // Refused, as the lead closed: nothing is on its way to wait for.
      if (!sent) settle()
      else chatOf?.sent(keyOf(launch.asking), lead, `${question.subject} ${question.body}`)
    },
    teammateDone: () => {
      if (reported || ended || !opened) return
      const job = allJobs[launch.reports - 1]!
      reported = on(launch.reports, (key, found) => {
        resting.add(found.id)
        // With a lead, `done` is called all the same, and the report goes to the lead too, as a
        // message: the lead is rung, if it rests.
        turns.finish(key, found, "completed", {
          after: finishesAfterMs,
          reply: job.done,
          done: { subject: `${job.name} is done`, body: job.done },
        })
        const sent = messages.send(target, reporting, lead, `Done. ${job.done}`, () => {
          chatOf?.deliver(keyOf(launch.lead), partyOf(launch.reports), `Done. ${job.done}`)
          // The rung lead reads the report and ends its turn, so what comes next rings it again.
          if (!ended) {
            wake(keyOf(launch.lead))
            setTimeout(() => {
              if (sink && !ended) endTurn(launch.lead, `${job.name} reports done.`)
            }, ackMs)
          }
        })
        if (sent) chatOf?.sent(key, lead, `Done. ${job.done}`)
      })
    },
    show: (goThere) => upsert(preview, launch.shows, goThere),
    showChanges: (goThere) => upsert(changes, launch.shows, goThere),
    showVariants: (goThere) => upsert(variants, launch.shows, goThere),
    askReview: () => {
      // Not to a reviewer that asked the person to run its tests (the command cue's agent).
      if (
        reviewAsked ||
        ended ||
        asked.has(launch.reviewer) ||
        !busy(terminal(launch.reviews)) ||
        !terminal(launch.reviewer)
      )
        return
      const from = demoHandle(launch.reviews)
      const to = demoHandle(launch.reviewer)
      // Rings an agent awake for a message, unless the ripple ran or it waits on the person.
      const ring = (number: number): void => {
        if (!ended && !resting.has(keyOf(number).terminalId)) wake(keyOf(number))
      }
      reviewAsked = messages.send(target, from, to, reviewAsk, () => {
        // The reviewer settled first, so the doorbell rings it: it starts a turn on the request.
        chatOf?.deliver(keyOf(launch.reviewer), partyOf(launch.reviews), reviewAsk)
        ring(launch.reviewer)
        // The reviewer answers unless the person stopped it or closed it meanwhile.
        const epoch = turns.epoch(keyOf(launch.reviewer))
        setTimeout(() => {
          if (!sink || ended || !busy(terminal(launch.reviewer))) return
          if (turns.epoch(keyOf(launch.reviewer)) !== epoch) return
          const answered = messages.send(target, to, from, reviewAnswer, () => {
            // The asker has been settled since its request: the answer rings it.
            chatOf?.deliver(keyOf(launch.reviews), partyOf(launch.reviewer), reviewAnswer)
            ring(launch.reviews)
          })
          if (!answered) return
          chatOf?.sent(keyOf(launch.reviewer), from, reviewAnswer)
          endTurn(launch.reviewer, `Sent @${from} my review.`)
        }, answersMs)
      })
      if (!reviewAsked) return
      chatOf?.sent(keyOf(launch.reviews), to, reviewAsk)
      // Its asker waits for the answer, its turn ended; the reviewer finishes what it was at, so
      // both are at rest when the request lands.
      endTurn(launch.reviews, `Asked @${to} to review the drawer. Waiting for its answer.`)
      endTurn(launch.reviewer, "I've read how products are stored; the index can build from it.")
    },
    showVideo: (goThere) => upsert(video, launch.shows, goThere),
    showPdf: (goThere) => upsert(invoice, launch.shows, goThere),
    showModel: (goThere) => later(modelArtifact, goThere),
    showFolder: (goThere) => later(folderArtifact, goThere),
    showCsv: (goThere) => upsert(csv, launch.shows, goThere),
    writeFiles: () => {
      const files = filesBackend?.()
      if (isDemoFiles(files)) files.release()
    },
    showPlan: (goThere) => upsert(plan, launch.plan, goThere),
    table: () => {
      if (tabled || ended || !busy(terminal(launch.table))) return
      tabled = true
      // Written once its moment comes, if it's still at work: one a cue took meanwhile (its
      // question, the review, the ripple) writes none, and the cue can be pressed again.
      setTimeout(() => {
        tabled =
          !!sink &&
          !ended &&
          on(launch.table, (key, found) => {
            // Its build's line stops where it was, as a command's output stays in the scrollback
            // above what the agent writes next.
            frozen.add(launch.table)
            turns.work(key, found, { says: 0, words: tableReply })
          })
      }, tableMs)
    },
    checksPass: () => {
      const works = worksOf()
      if (!works) return
      const own = works.ownedBy(keyOf(launch.command).terminalId)
      if (own && !checksPassed) {
        checksPassed = true
        works.setCi(own.root, "passed")
      }
      // Once the lead opened its teammates, one of them opens its pull request too.
      const cart = works.ownedBy(keyOf(jobs.length + 3).terminalId)
      if (cart && !cart.pullRequest)
        works.openPull(cart.terminalId!, { number: 243, state: "open", ci: "running" })
    },
    finishAll: () => {
      if (!latest) return
      ended = true
      ripple()
    },
  }

  // Shows what loads when first asked for: its sample is made known to the showcase, then shown.
  const later = (
    made: () => Promise<SampleArtifact>,
    goThere?: (key: TerminalKey) => void,
  ): void => {
    void made().then((artifact) => {
      if (!sink || shown.has(artifact.item.id)) return
      showcase.present(keyOf(launch.shows), demoHandle(launch.shows), artifact)
      upsert(artifact, launch.shows, goThere)
    })
  }

  // An agent shows something in the pane: the order-status agent its page, then its changes, as
  // the show tool does, and the plan's agent its plan, as the runner shows a plan file it watches,
  // each on its own bar. Each is shown once.
  const upsert = (
    artifact: SampleArtifact,
    number: number = launch.shows,
    goThere?: (key: TerminalKey) => void,
  ): void => {
    if (!sink || shown.has(artifact.item.id) || !busy(terminal(number))) return
    shown.add(artifact.item.id)
    const holder = keyOf(number)
    const item: Item = {
      id: itemIdOf(artifact.item.id),
      holder: { terminalId: holder.terminalId },
      kind: artifact.item.kind,
      name: artifact.item.name,
      detail: artifact.item.detail,
      path: artifact.item.path,
      url: artifact.item.url,
      lines: null,
      secret: false,
      by: "agent",
      from: { terminalId: holder.terminalId, handle: demoHandle(number) },
      version: 1,
      // The agent opens it for the person, as the show tool does.
      openAsked: true,
      shownAt: Date.now(),
      plan: artifact.item.plan ?? null,
    }
    goThere?.(holder)
    sink.dispatch([{ type: "item/upsert", target: holder, item }])
  }

  // The final backend's worktrees, which the cues plant the teammates' in and change.
  let worksBackend: (() => Backend["works"]) | undefined
  const worksOf = (): DemoWorks | undefined => {
    const works = worksBackend?.()
    return isDemoWorks(works) ? works : undefined
  }

  // The final backend's Inbox, which the cues add the teammate's ask to.
  let filesBackend: (() => Backend["files"]) | undefined
  let inboxOf: (() => Backend["inbox"]) | undefined
  const backendInbox = () => {
    const inbox = inboxOf?.()
    return isDemoInbox(inbox) ? inbox : undefined
  }

  // Whether `finishAll` leaves an agent as it is: it ended its turn already (a failed one stays
  // failed until the person prompts it again, which takes it back to work), it waits on a
  // request, was told no, or it is the teammate whose question is out or the lead that is to
  // answer it: neither can say what it hasn't been asked.
  const waitsOnPerson = (found: TerminalMetadata): boolean => {
    if (found.state !== "running") return true
    const { agent } = found
    if (agent?.attention || resting.has(found.id)) return true
    if (agent?.lastTurn && !agent.working && !between.has(found.id)) return true
    if (!teammateAsked || exchanged) return false
    return (
      found.id === keyOf(launch.asking).terminalId || found.id === keyOf(launch.lead).terminalId
    )
  }

  // The lead's own turn ends once its teammates' reports have reached it, or were dropped.
  const reports = new Set<string>()
  const leadKey = keyOf(launch.lead)
  const finishLead = (): void => {
    if (!sink || !ended || reports.size > 0 || rippled.has(leadKey.terminalId)) return
    const found = terminalOf(latest, leadKey)
    if (!found || waitsOnPerson(found)) return
    rippled.add(leadKey.terminalId)
    const job = jobs[launch.lead - 1]!
    turns.finish(leadKey, found, "completed", {
      after: finishesAfterMs,
      reply: job.done,
      done: { subject: `${job.name} is done`, body: job.done },
    })
  }

  // Ends the turn of every agent of both projects that waits on nothing, one after another, so
  // the Canvas turns green in a ripple. A teammate reports to its lead as it finishes, with a
  // message, and the lead finishes after those reach it.
  const ripple = (): void => {
    if (!latest || !sink) return
    let count = 0
    for (const { key, terminal: found } of terminalsOf(latest)) {
      if (found.state !== "running") continue
      if (rippled.has(found.id) || waitsOnPerson(found)) continue
      if (opened && found.id === leadKey.terminalId) continue
      rippled.add(found.id)
      const number = key.projectId === shop ? Number(terminalSlot(found.id)) : 0
      const job = number ? allJobs[number - 1] : undefined
      const text = job?.done ?? "Done. Everything is in, and the checks pass."
      turns.finish(key, found, "completed", {
        after: finishesAfterMs + count * rippleMs,
        reply: text,
        done: { subject: `${job?.name ?? found.name} is done`, body: text },
      })
      count += 1
      if (number <= jobs.length) continue
      reports.add(found.id)
      const release = (): void => {
        if (!sink) return
        reports.delete(found.id)
        finishLead()
      }
      const sent = messages.send(
        target,
        demoHandle(number),
        lead,
        `Done. ${text}`,
        () => {
          chatOf?.deliver(leadKey, partyOf(number), `Done. ${text}`)
          release()
        },
        release,
      )
      if (!sent) release()
      else chatOf?.sent(key, lead, `Done. ${text}`)
    }
    // With teammates, the lead ends after their reports reach it; alone, it ended in its place.
    if (opened) finishLead()
  }

  // The person answers the teammate's ask from the Inbox before its lead does: the answer
  // reaches the teammate, which goes on with it, and the lead's later answer withdraws nothing.
  messages.state.subscribe(() => {
    if (exchanged) return
    if (answerMessage(messages, teammateAskId)?.state !== "delivered") return
    work(keyOf(launch.asking))
    settle()
  })

  return {
    transcripts: launchTranscripts(now),
    // What each agent's screen opens on, and follows as its command prints more.
    introOf: deskIntroOf(shop, allJobs, promptOf, liveOf),
    // The seed with its messages and pane, and a view of the workspace and the sink.
    under: (backend: Backend): Backend => ({
      ...backend,
      seed: launchSeed(now),
      messages,
      companions: showcase,
      commit: (workspace, actions) => {
        latest = workspace
        backend.commit(workspace, actions)
        // A terminal that closed turns what waits for it into gone messages.
        messages.refresh()
      },
      start: (next) => {
        sink = next
        const stop = backend.start?.(next)
        // The agents at work print more as it goes (unless the visitor asked for less motion).
        const ticking = lessMotion() ? undefined : setInterval(pulse, pulseMs)
        return () => {
          stop?.()
          clearInterval(ticking)
          if (sink === next) sink = undefined
        }
      },
    }),
    // An agent that has been answered or told goes back to work, and works until the cue that
    // finishes it: unless it was told no, and waits for the person.
    wrap: (conversations: Conversations, chat: DemoChat): Conversations => {
      chatOf = chat
      return {
        ...conversations,
        send: async (key, text) => {
          await conversations.send(key, text)
          // Prompted again, it is at work, and `finishAll` ends its turn like any other's.
          resting.delete(key.terminalId)
          work(key)
        },
        answer: async (key, request, answer) => {
          // Claude Code's plan dialog takes words only in its third option, which needs them
          // (harnesses/claude's dialogs refuse the others, as plan-dialog.test.ts has it).
          if (request === `${slot(launch.plan)}:plan` && answer.type === "choice") {
            const words = (answer.text ?? "").trim() !== ""
            if (answer.option === "3" ? !words : words)
              throw new Error("Couldn't answer that here. Answer it in the terminal.")
          }
          // Antigravity's review takes words only in its third option, which needs them
          // (harnesses/agy's plan-dialog refuses the others).
          if (request === `${slot(launch.agyPlan)}:plan` && answer.type === "choice") {
            const words = (answer.text ?? "").trim() !== ""
            if (answer.option === "feedback" ? !words : words)
              throw new Error("Couldn't answer that here. Answer it in the terminal.")
          }
          await conversations.answer(key, request, answer)
          // Told no, or chatting about a question without words: it waits for the person's next
          // words, and no cue ends a turn for it.
          if (declined(answer)) {
            resting.add(key.terminalId)
            return
          }
          // The search index's tests were the last of its task: allowed, they run, pass, and it
          // reports. Told what to do instead, it goes on with the person's words.
          const found = terminalOf(latest, key)
          const allowed = answer.type === "choice" && answer.option !== "3"
          if (
            allowed &&
            key.terminalId === keyOf(launch.command).terminalId &&
            found?.state === "running"
          ) {
            const job = jobs[launch.command - 1]!
            resting.add(key.terminalId)
            turns.finish(key, found, "completed", {
              after: commandRunsMs,
              reply: job.done,
              done: { subject: `${job.name} is done`, body: job.done },
            })
            return
          }
          resting.delete(key.terminalId)
          work(key)
        },
      }
    },
    // The cues belong to the backend returned, and add to its Inbox.
    over: (backend: Backend): Backend => {
      inboxOf = () => backend.inbox
      worksBackend = () => backend.works
      filesBackend = () => backend.files
      cuesOf.set(backend, cues)
      return backend
    },
  }
}
