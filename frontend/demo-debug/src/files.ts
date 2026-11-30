import { keepMainOffWhy } from "@novadeck/core/files"
import type { TerminalKey } from "@novadeck/core/port"
import { isAgentProgram } from "@novadeck/core/terminals/process"
import type { Workspace } from "@novadeck/core/types"
import { demoPaths, filesThird, type DemoFiles } from "@novadeck/demo/files"
import { terminalOf } from "@novadeck/demo/workspace"

import type { DemoActionGroup } from "./types"

// Files exist for the storefront project only.
const project = "storefront"
const fallback = "crow"

// The handle of the selected terminal's agent, as the Files panel names it; Crow's where
// the selected terminal isn't an agent of the storefront project.
const handleOf = (key: TerminalKey | undefined, workspace: Workspace | undefined): string => {
  const terminal = key?.projectId === project ? terminalOf(workspace, key) : undefined
  return terminal?.handle && terminal.state === "running" && isAgentProgram(terminal.process)
    ? terminal.handle
    : fallback
}

// The panel's group for the Files panel's states, which need the demo's files: the
// storefront project's tree, where the agents change files by themselves too.
export const filesGroups = (files: DemoFiles | undefined): readonly DemoActionGroup[] =>
  files
    ? [
        {
          section: "Agents",
          title: "Files",
          actions: [
            {
              label: "Agent writes a file",
              hint: "Open Files: the selected storefront agent's row pulses and its cursor moves to the file, back on one after it stopped (Crow if the selection isn't a storefront agent); an agent that isn't working loses the cursor again at the workspace's next change",
              run: ({ selected, workspace }) => files.write(handleOf(selected(), workspace())),
            },
            {
              label: "Agent writes Checkout.tsx",
              hint: "Open Files and click src/checkout/Checkout.tsx (agents demo): the file preview's change of the selected storefront agent (Crow's if none) grows by a line, pulsing cyan, with its cursor at the end of it, and the Files row pulses the same; an agent that isn't working loses the cursor again at the workspace's next change",
              run: ({ selected, workspace }) =>
                files.write(handleOf(selected(), workspace()), demoPaths.checkout),
            },
            {
              label: "Agent stops writing (Files only)",
              hint: "Open Files: the selected storefront agent's cursor goes, its changes stay; only the Files cursor changes, the agent's turn is not (use the Agent group to end or rest it; Crow if none)",
              run: ({ selected, workspace }) => files.endTurn(handleOf(selected(), workspace())),
            },
            {
              label: "Third agent edits Checkout.tsx",
              hint: `Open Files: src/checkout/Checkout.tsx shows moth, crow and ${filesThird} (storefront's third terminal, Claude Code in the agents demos), the chips folding into +1; the row pulses once and ${filesThird} leaves no cursor`,
              // One write and done: the simulation never runs this agent, so nothing else
              // would take its cursor away.
              run: () => {
                files.write(filesThird, demoPaths.checkout)
                files.endTurn(filesThird)
              },
            },
            {
              label: "A folder can't be read",
              hint: "Open Files, then show the panel again (switch panels and back) or end an agent's turn: src/cart, once open, shows a muted \"Can't read this folder\" row",
              run: () => files.degrade("src/cart", "fail"),
            },
            {
              label: "Agent makes a folder in its worktree",
              hint: "Open Files: src/receipts opens with Receipt.tsx, added by the selected storefront agent (Crow if none), and no \"Can't read this folder\" row, though the project's folder doesn't have src/receipts to read",
              run: ({ selected, workspace }) => {
                files.degrade("src/receipts", "fail")
                files.write(handleOf(selected(), workspace()), "src/receipts/Receipt.tsx")
              },
            },
            {
              label: "A folder lists only part",
              hint: 'Open Files, then show the panel again or end an agent\'s turn: src/components, once open, lists two files and a muted "More not shown" row',
              run: () => files.degrade("src/components", "truncate"),
            },
            {
              label: "The project's files can't be read",
              hint: "Open Files, then show the panel again or end an agent's turn: the tree gives way to a line saying the files can't be read",
              run: () => files.degrade("", "fail"),
            },
            {
              label: "The project's folder is empty",
              hint: "Open Files, then show the panel again or end an agent's turn: the tree gives way to \"This project's folder is empty.\"",
              run: () => files.degrade("", "empty"),
            },
            {
              label: "The project lists only part",
              hint: 'Open Files, then show the panel again or end an agent\'s turn: the root lists two entries and ends with a muted "More not shown" row',
              run: () => files.degrade("", "truncate"),
            },
            {
              label: "Files read normally again",
              hint: "Open Files, then show the panel again or end an agent's turn: every folder lists in full again",
              run: () =>
                (["", "src/cart", "src/components"] as const).forEach((folder) =>
                  files.degrade(folder, undefined),
                ),
            },
            {
              label: "Checkout is behind main",
              hint: 'Open Files: the branch icon beside the panel\'s title stays grey with no dot, as Keep main current moves main itself and asks no look ("Checkout is behind, Keep main current off" and "Checkout can\'t update" bring the dot)',
              run: () => files.stand({ count: 3 }),
            },
            {
              label: "Checkout is behind, Keep main current off",
              hint: "Open Files: the branch icon beside the panel's title wears the dot; a press on it opens a card with the waiting merges, the command and Run, and no reason line (the person turned it off) (the checkout may be on any branch: Run moves main)",
              run: () => files.stand({ count: 3, why: keepMainOffWhy }),
            },
            {
              label: "Checkout can't update",
              hint: "Open Files: the card; Run prints git’s refusal in red (error: Your local changes to the following files would be overwritten by merge) and says where main stays, with Run kept on the line",
              run: () =>
                files.stand({
                  count: 3,
                  refusal: "Your local changes to src/cart/useCart.ts would be overwritten.",
                }),
            },
            {
              label: "Checkout is ahead of origin",
              hint: "Open Files: the branch icon beside the panel's title (with the dot) opens a card that lists the two commits and git push origin main with Copy and Run (Run opens a terminal); with \"Checkout is behind main\" too, the card is Behind: origin's merges, git pull --rebase origin main as the first Run, then the commits and the push",
              run: () => files.ahead(2),
            },
            {
              label: "Checkout is off main",
              hint: 'Open Files: the branch icon beside the panel\'s title is amber, and hovering it unfolds feat/receipt-step (its tooltip says "On feat/receipt-step"); "Checkout is up to date" puts it back on main',
              run: () => files.branch("feat/receipt-step"),
            },
            {
              label: "A nested repository has news",
              hint: 'Open Files with src/ shown: src/api wears the git folder icon, and its branch icon at the end of the row wears the attention dot (hovering it unfolds "main" and says "1 behind origin, package-lock.json changed"); a press on the branch icon opens the card, a press on the rest of the row folds it; closing src puts the dot on src, and the dot stays until main moves',
              run: () => files.nest({ behind: true, landed: true }),
            },
            {
              label: "A nested repository, nothing new",
              hint: 'Open Files with src/ shown: src/api wears the git folder icon and a grey branch icon at the end of its row, with no dot; hovering the branch icon unfolds "main", and a press on the row folds it',
              run: () => files.nest({}),
            },
            {
              label: "A nested repository off main",
              hint: "Open Files with src/ shown: src/api's branch icon is amber, and hovering it unfolds feat/payments-retry (its tooltip names it in full)",
              run: () => files.nest({ checkout: "feat/payments-retry" }),
            },
            {
              label: "A nested repository with a detached HEAD",
              hint: 'Open Files with src/ shown: src/api\'s branch icon is amber, and hovering it unfolds its commit, 4c1d9e2 (its tooltip says "Detached at 4c1d9e2")',
              run: () => files.nest({ checkout: null }),
            },
            {
              label: "A nested repository from an older runner",
              hint: "Open Files with src/ shown: src/api wears the git folder icon and a grey branch icon that unfolds nothing, as a runner before revision 29 names no branch",
              run: () => files.nest({ checkout: false }),
            },
            {
              label: "Checkout is up to date",
              hint: "Open Files: the branch icon beside the panel's title goes grey, on main, with no dot within a few seconds (the panel asks again every 20 s while shown, or when it is shown again)",
              run: () => {
                files.stand(undefined)
                files.ahead(0)
                files.branch("main")
                files.nest(undefined)
              },
            },
            {
              label: "Main moves the checkout",
              hint: "Open Files: the branch icon beside the panel's title (the lockfile changed) opens a card that lists the merges and the install, and the rail's Files toggle wears a dot while the panel is hidden. With src/checkout and src/components open, within a few seconds src/checkout/Receipt.tsx is added and src/components/Price.tsx removed, as when a fetch fast-forwarded the checkout",
              run: () => files.move(),
            },
            {
              label: "Agent creates a file in a folder",
              hint: "Open Files with src/api closed: the folder opens by itself (unless you closed it yourself), shows Crow's chip, and payments.ts appears inside, added",
              run: () => files.write(fallback, demoPaths.payments),
            },
          ],
        },
      ]
    : []
