// The build's files written or checked from a command, where the page is built and where a
// package is checked (scripts/build-server/web.ts): this package's rules, run from its source,
// which reads nothing but Node's own modules (`probe` also the runner's web server, Hono).
//
//   tsx src/tunnel/build-cli.ts write <web> <version> <commit>   writes the build of `web`
//   tsx src/tunnel/build-cli.ts check <web>                      holds `web` to its build
//   tsx src/tunnel/build-cli.ts probe <web>                      serves `web` both ways at once
//
// Each prints the build's id, or says why there is none and exits 1.
import { buildFiles, readBuild, writeBuild } from "./build.js"

const fail = (why: string): never => {
  console.error(why)
  process.exit(1)
}

const [command, web, version, commit] = process.argv.slice(2)
if (command === "write" && web !== undefined && version !== undefined && commit !== undefined) {
  const build = await writeBuild(web, { version, commit }).catch((error: unknown) =>
    fail(error instanceof Error ? error.message : String(error)),
  )
  console.log(build.id)
} else if (command === "check" && web !== undefined) {
  const build = await readBuild(web)
  if ("refused" in build) fail(build.refused)
  else {
    const files = await buildFiles(web, build)
    if ("refused" in files) fail(files.refused)
    console.log(build.id)
  }
} else if (command === "probe" && web !== undefined) {
  // This network's page and the tunnel's build, fetched at once from the one folder (./probe.ts).
  const { probe } = await import("./probe.js")
  await probe(web).catch((error: unknown) =>
    fail(error instanceof Error ? error.message : String(error)),
  )
  const build = await readBuild(web)
  console.log("refused" in build ? fail(build.refused) : build.id)
} else fail("Usage: build-cli.ts write <web> <version> <commit> | check <web> | probe <web>")
