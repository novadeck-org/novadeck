import { BaseSequencer, type TestSpecification } from "vitest/node"

// The spec files that take over two minutes on CI, longest first (mean of Linux's and Windows's
// three-part runs, December 2026). With no timings of its own, as on CI, Vitest starts the
// largest files first: the tour's story files are small, so they started last, and the part
// with `tour-story.spec.tsx` (five minutes) then waited about four and a half on it alone, past
// its job's limit on a slow runner. Started first, they run beside the rest.
export const longFirst = [
  "src/agents/tour-story.spec.tsx",
  "src/companions/companions.spec.tsx",
  "src/agents/tour-story-cues.spec.tsx",
  "src/preferences/preferences.spec.tsx",
  "src/agents/tour-story-answers.spec.tsx",
  "src/views/canvas.spec.tsx",
  "src/agents/chat.spec.tsx",
  "src/inbox/inbox.spec.tsx",
  "src/terminals/terminals.spec.tsx",
  "src/views/grid.spec.tsx",
  "src/preferences/murmur-offer.spec.tsx",
]

/** Where a spec file stands in `longFirst`, past its end for one not in it. */
const rank = (spec: TestSpecification): number => {
  const at = longFirst.findIndex((file) => spec.moduleId.replaceAll("\\", "/").endsWith(`/${file}`))
  return at === -1 ? longFirst.length : at
}

/** Vitest's order, with each project's files in `longFirst` moved to its front, longest first. */
export class LongFirst extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    // oxlint-disable-next-line unicorn/no-array-sort -- Vitest's own order, not an array's sort.
    const sorted = await super.sort(files)
    const projects = [...new Set(sorted.map((spec) => spec.project.name))]
    return sorted.toSorted(
      (a, b) =>
        projects.indexOf(a.project.name) - projects.indexOf(b.project.name) || rank(a) - rank(b),
    )
  }
}
