import { describe, expect, it } from "vitest"

import { compatibility } from "./compatibility.js"
import { contract } from "./contract.js"
import { snapshotContract, writeSnapshot } from "./snapshot.js"

// It builds the whole contract's snapshot, as compare.test.ts and open.test.ts do: on a loaded
// macOS runner that took 8 s against Vitest's 5 s (#1399 run 46521392497).
const wholeContract = { timeout: 30_000 }

describe("contract.json", () => {
  // The contract as this build has it, which a release keeps for the next to be compared with
  // (scripts/compatibility). After a change to the contract, `pnpm --filter @novadeck/protocol test -u`
  // writes it again.
  it("is the contract as the source has it", wholeContract, async () => {
    const written = writeSnapshot(snapshotContract(contract, compatibility))
    await expect(written).toMatchFileSnapshot("../contract.json")
  })
})
