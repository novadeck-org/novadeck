// Messages between two linked runners (architecture/multi-runner.md, step 2), for every
// harness: two decks served as standalone runners, linked by an invite as two machines are,
// each with the harness in a terminal of its own project. The agent on one sends to the other
// by its address, `moth@api`, through Novadeck's `send`; the other runner delivers it as any
// message, and the reply comes back the same way. The two share the sandbox's home, as the
// harnesses' plugins reach the runner their terminal belongs to (messaging.e2e.ts, "reaches
// its own Novadeck's MCP server"), which on Windows they don't: there it is skipped.
import { randomBytes } from "node:crypto"
import { createServer } from "node:net"
import { join } from "node:path"

import { connectRunner, type Runner } from "@novadeck/runner-client"
import { websocket } from "@novadeck/wire/client"

import type { AgentSetup } from "./agents/agent.js"
import { setups } from "./agents/index.js"
import { createDeck, poll, type Deck } from "./deck.js"
import { describe, e2e, expect, supported, type E2E } from "./fixture.js"
import { tool } from "./model/script.js"
import { deliveries, delivered, own, prompted, sends, sent } from "./scenarios.js"

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })

/** A deck served as a standalone runner named `name`, its project `project`, and its API client. */
const served = async (
  run: E2E,
  setup: AgentSetup,
  name: string,
  project: string,
  invites: boolean,
) => {
  const port = await freePort()
  const token = randomBytes(24).toString("hex")
  const deck = await createDeck({
    data: join(run.sandbox.root, name),
    // The folder each harness was seeded to trust: two machines would each have their own.
    project: run.sandbox.project,
    projectName: project,
    env: run.sandbox.env,
    model: run.model,
    serve: {
      name,
      port,
      token,
      ...(invites && { publicUrl: `http://127.0.0.1:${port}` }),
    },
  })
  try {
    // Connected to this runner too, as the fixture connects its own deck: a harness whose shim
    // names the connecting runner's own file (opencode's, pi's) starts with this one's.
    if (!setup.own) await deck.connect(setup.agent)
    const client = await connectRunner(websocket(`ws://127.0.0.1:${port}/api/rpc`, { token }))
    return { deck, client }
  } catch (error) {
    // Not handed back, so closed here: the next harness's test would find it still running.
    await deck.close()
    throw error
  }
}

const machines = async (client: Runner) =>
  (await client.machines.list()).map(({ name, state, projects }) => ({
    name,
    state,
    projects: (projects ?? []).map((project) => project.name),
  }))

const skipped = process.platform === "win32" || !supported

for (const setup of setups) {
  describe.skipIf(skipped)(`${setup.name} on two linked runners`, () => {
    const it = e2e(setup)

    it("messages an agent on the other runner by its address, and its reply comes back", async ({
      e2e: run,
    }) => {
      const decks: { deck: Deck; client: Runner }[] = []
      try {
        const laptop = await served(run, setup, "laptop", "Web", true)
        decks.push(laptop)
        const vps = await served(run, setup, "vps", "Api", false)
        decks.push(vps)
        // What a harness asks once its plugin changed, answered as at setup.
        await setup.connected?.(run.sandbox, run.model)
        // Linked as two machines are: an invite from one, joined by the other.
        const invite = await laptop.client.machines.invite()
        await vps.client.machines.join(invite.url, invite.invite)
        await poll(
          async () => {
            const [atLaptop, atVps] = await Promise.all([
              machines(laptop.client),
              machines(vps.client),
            ])
            return JSON.stringify(atLaptop) ===
              JSON.stringify([{ name: "vps", state: "connected", projects: ["Api"] }]) &&
              JSON.stringify(atVps) ===
                JSON.stringify([{ name: "laptop", state: "connected", projects: ["Web"] }])
              ? true
              : undefined
          },
          "both runners connected, each knowing the other's project",
          30_000,
        )

        // The agent on the laptop asks the one on the vps; that one answers it.
        run.model.use(
          sends("Ask the api agent", "moth@api", "Which port does the api listen on?"),
          own((call) => (sent(call, "moth@api") ? { text: "Asked the api agent." } : undefined)),
          own((call) => {
            const send = tool(call, "send")
            if (!send || !delivered(call, "moth@web")) return undefined
            return { calls: [{ name: send, input: { to: "moth@web", text: "Port 8080." } }] }
          }),
          own((call) => (sent(call, "moth@web") ? { text: "Answered the web agent." } : undefined)),
          own((call) =>
            delivered(call, "moth@api") ? { text: "The api listens on 8080." } : undefined,
          ),
        )
        const asking = await laptop.deck.open(setup.agent)
        await asking.reached("ready", { timeoutMs: 60_000 })
        await prompted(asking, setup)
        const answering = await vps.deck.open(setup.agent)
        await answering.reached("ready", { timeoutMs: 60_000 })
        await prompted(answering, setup)
        // The laptop hears the vps's agents over its roster, read again each second: a send
        // before its first look at this one's terminal finds no terminal in project api.
        await poll(
          () =>
            laptop.deck.terminals.messaging.reach(asking.id, "moth@api").ok ? true : undefined,
          "the laptop to list the vps's agent as moth@api",
          30_000,
        )
        const calls = run.model.mark()

        await asking.submit("Ask the api agent")

        // The vps's agent is rung for it, and reads it signed with its sender's address.
        const received = await run.model.waitFor((call) => delivered(call, "moth@web"), {
          after: calls,
        })
        expect(deliveries(received)).toEqual([
          { from: "moth@web", text: "Which port does the api listen on?" },
        ])
        // Its reply reaches the laptop's agent the same way.
        const replied = await run.model.waitFor((call) => delivered(call, "moth@api"), {
          after: calls,
        })
        expect(deliveries(replied)).toEqual([{ from: "moth@api", text: "Port 8080." }])
        // Each runner shows the thread under one shared id, both messages delivered, the other
        // runner's party marked with that runner and its own party with none.
        const settled = (deck: typeof asking) => () => {
          const [thread] = deck.messages().threads
          return thread?.messages.length === 2 &&
            thread.messages.every(({ state }) => state === "delivered")
            ? thread
            : undefined
        }
        const atLaptop = await poll(settled(asking), "the laptop to see both messages delivered")
        const atVps = await poll(settled(answering), "the vps to see both messages delivered")
        expect(atLaptop.shared).toMatch(/^[a-z0-9]{24}$/)
        expect(atVps.shared).toBe(atLaptop.shared)
        const here = expect.not.objectContaining({ runner: expect.anything() })
        const there = (runner: string, project: string) =>
          expect.objectContaining({
            handle: "moth",
            project,
            runner: expect.objectContaining({ name: runner }),
          })
        const parties = (thread: typeof atLaptop) =>
          thread.messages.map(({ from, to, text }) => [text, from, to])
        expect(parties(atLaptop)).toEqual([
          ["Which port does the api listen on?", here, there("vps", "api")],
          ["Port 8080.", there("vps", "api"), here],
        ])
        expect(parties(atVps)).toEqual([
          ["Which port does the api listen on?", there("laptop", "web"), here],
          ["Port 8080.", here, there("laptop", "web")],
        ])
      } finally {
        // Closed before the fixture looks for what outlived the test, each whatever the other's
        // close did: what one fails to end, the fixture finds and names.
        await Promise.allSettled(
          decks.map(async ({ deck, client }) => {
            await client.close()
            await deck.close()
          }),
        )
      }
    })
  })
}
