import { execFile } from "node:child_process"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { TourError } from "./errors.js"
import { repositoryAssets, seedFiles } from "./seed.js"
import { describe, expect, it } from "./test.js"

describe("the seed project's files", () => {
  it("are the seed's own and three.js under vendor, from the repository, and nothing else", async () => {
    const files = await seedFiles()
    const names = Object.keys(files)
    // What the tour's briefs and the page name, and the parts every game is composed from.
    expect(names).toEqual(
      expect.arrayContaining([
        ".gitattributes",
        ".gitignore",
        "README.md",
        "dev.mjs",
        "dev.py",
        "index.html",
        "kit/README.md",
        "kit/game.js",
        "kit/compose.js",
        "kit/core.js",
        "kit/sim.mjs",
        "kit/settings/index.js",
        "kit/settings/greybox.js",
        "kit/actors/index.js",
        "kit/actors/capsule.js",
        "src/game.js",
        "src/main.js",
        "src/style.css",
        "src/world.js",
        "vendor/three/build/three.module.js",
        "vendor/three/build/three.core.js",
        "vendor/three/LICENSE",
      ]),
    )
    // Nothing else: the kit, the team's two files and their page, the library.
    expect(
      names.filter(
        (name) =>
          !/^(kit\/[\w/.-]+\.(js|mjs|md|html)|src\/[\w.-]+\.(js|css)|vendor\/three\/(build\/three\.(module|core)\.js|LICENSE)|README\.md|dev\.(mjs|py)|index\.html|\.gitignore|\.gitattributes)$/.test(
            name,
          ),
      ),
    ).toEqual([])
    // The seed's `.gitignore` is what keeps the library out of the sandbox's repo.
    expect(Buffer.from(files[".gitignore"]!).toString()).toContain("vendor/")
    // The page names no library it doesn't get.
    expect(Buffer.from(files["index.html"]!).toString()).not.toMatch(/phaser/i)
  })

  it("leave out what a folder collects by itself, and keep the seed's own dotfiles", async ({
    resources,
  }) => {
    const root = await mkdtemp(join(tmpdir(), "novadeck-seed-"))
    resources.defer(() => rm(root, { recursive: true, force: true }))
    for (const name of [
      ".gitignore",
      "src/a.js",
      "src/b.pyc",
      "src/Thumbs.db",
      ".DS_Store",
      "src/.DS_Store",
      "__pycache__/c.cpython-313.pyc",
      "src/__pycache__/d.txt",
    ]) {
      // eslint-disable-next-line no-await-in-loop -- A few small files.
      await mkdir(join(root, name, ".."), { recursive: true })
      // eslint-disable-next-line no-await-in-loop -- As above.
      await writeFile(join(root, name), name)
    }
    const files = await seedFiles({ ...(await repositoryAssets()), seed: root })
    expect(
      Object.keys(files)
        .filter((name) => !name.startsWith("vendor/"))
        .toSorted(),
    ).toEqual([".gitattributes", ".gitignore", "src/a.js"])
  })

  it("come from the folders the desktop app names, in the layout of the packages", async ({
    resources,
  }) => {
    const root = await mkdtemp(join(tmpdir(), "novadeck-seed-"))
    resources.defer(() => rm(root, { recursive: true, force: true }))
    const real = await repositoryAssets()
    const assets = {
      seed: join(root, "seed"),
      three: join(root, "three"),
    }
    await mkdir(join(assets.seed, "src"), { recursive: true })
    await writeFile(join(assets.seed, "src", "a.js"), "a")
    for (const [folder, file] of [
      ["three", "build/three.module.js"],
      ["three", "build/three.core.js"],
      ["three", "LICENSE"],
    ] as const) {
      // eslint-disable-next-line no-await-in-loop -- A few small files.
      await mkdir(join(assets[folder], file, ".."), { recursive: true })
      // eslint-disable-next-line no-await-in-loop -- As above.
      await writeFile(join(assets[folder], file), `${folder}:${file}`)
    }
    const files = await seedFiles(assets)
    expect(Object.keys(files).toSorted()).toEqual(
      [
        ".gitattributes",
        ".gitignore",
        "src/a.js",
        "vendor/three/build/three.module.js",
        "vendor/three/build/three.core.js",
        "vendor/three/LICENSE",
      ].toSorted(),
    )
    expect(Buffer.from(files["vendor/three/build/three.module.js"]!).toString()).toBe(
      "three:build/three.module.js",
    )
    expect(real.seed).toContain("assets")
    // A copy without the seed's dotfile still keeps the libraries out of the repo.
    expect(Buffer.from(files[".gitignore"]!).toString()).toBe("vendor/\n")
    // Nor does it lose the line endings' rule, which keeps a worktree's files as committed.
    expect(Buffer.from(files[".gitattributes"]!).toString()).toBe("* text=auto eol=lf\n")
  })

  it("fail with a sentence for the person where a file can't be read", async () => {
    const real = await repositoryAssets()
    const refused = await seedFiles({ ...real, three: "/nowhere" }).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(TourError)
    expect(refused).toMatchObject({ code: "CONFLICT" })
    expect((refused as Error).message).toMatch(/couldn't be read/)
  })
})

describe("the seed's game", () => {
  // kit/sim.mjs plays whole rounds of the seed's rules on its arena with nothing drawn, as the
  // page's ?watch does: the game a tour starts from has to play as a contest there.
  it("plays as a contest in the kit's headless sim", async () => {
    const { seed } = await repositoryAssets()
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["kit/sim.mjs", "--seeds", "6", "--json"],
      {
        cwd: seed,
      },
    )
    const { summary } = JSON.parse(stdout) as {
      summary: { contest: boolean; problems: string[]; runners: number; shutouts: number }
    }
    expect(summary.problems).toEqual([])
    expect(summary).toMatchObject({ contest: true, runners: 6, shutouts: 0 })
  })

  // kit/samples holds whole games a team may start from: each plays as a contest (the waves game,
  // one runner against the kit's drones, without errors).
  it.for(["heist", "crown", "overclock", "bounty", "race", "waves"])(
    "%s, a sample, plays in the headless sim",
    async (sample) => {
      const { seed } = await repositoryAssets()
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [
          "kit/sim.mjs",
          "--seeds",
          "4",
          "--json",
          "--game",
          `kit/samples/${sample}/game.js`,
          "--world",
          `kit/samples/${sample}/world.js`,
        ],
        { cwd: seed },
      )
      const { summary } = JSON.parse(stdout) as {
        summary: { contest: boolean; errors: string[]; problems: string[]; runners: number }
      }
      expect(summary.errors).toEqual([])
      if (summary.runners > 1) expect(summary.problems).toEqual([])
    },
  )
})
