import { afterAll, beforeAll } from "vitest"

import { nova } from "./agents/nova.js"
import { describe, e2e, supported } from "./fixture.js"
import { novaFromCache } from "./nova-cache.js"
import { folder, tell } from "./tour-story.js"

// Novadeck's tour story (see tour-story.ts), with Nova as the tour's agent, on the fake tour
// service (the fake model's, which gives the one ticket it accepts): the lead asks for a dev server
// the person approves and opens two builders, Rules and Arena, who pitch to each other and send
// the lead three games to ask the person about; each builder then works in a worktree of its own,
// tells the other what it exports and asks the person one thing while it works on; a Playtester
// looks at the page and offers the directions the person picks the next one from; the person then
// keeps the project, and the team's work is committed on main. The model is a script that follows
// the briefs. All four agents run on Nova, which the runner unpacks from the e2e cache's copy of
// the pinned release.

const story = 360_000

let restorePi: (() => void) | undefined
beforeAll(async () => {
  restorePi = await novaFromCache()
})
afterAll(() => restorePi?.())

describe.skipIf(!supported)(nova.name, () => {
  const it = e2e.seeded({ trustedInHome: [folder] }, nova)

  it(
    "tells the tour's story: two builders pitch and build the game in worktrees, a playtester plays it, the person naming the game in their own words",
    { timeout: story },
    async ({ e2e: run }) => {
      await tell(run, nova, { words: "a penguin on a skateboard" })
    },
  )

  // As on every computer Novadeck has run agents on, the folder of agents' worktrees is
  // there already, and each shim gives it on, each harness its own way: the agents still
  // work in the tour's folder. Here the person picks an option.
  it(
    "tells the same story while the folder of agents' worktrees is there, the person picking an option",
    { timeout: story },
    async ({ e2e: run }) => {
      await tell(run, nova, { option: 1 }, { worktreesFolder: true })
    },
  )
})
