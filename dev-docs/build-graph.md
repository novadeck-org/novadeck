# The build graph

What each turbo task waits for, and why. The graph lives in `turbo.json` at the root, with
a `turbo.json` beside a package only where that package differs.

## Packages read each other's source, outside builds

The packages others import as built (the protocol, the runner client, the harnesses, the
libraries) export their source under the `development` condition, beside their `dist`; the
runner exports only source, and the relay its binary's path. Tests and typechecks read the
source; builds read `dist`.

- **Vitest** takes `development` itself (it runs Vite outside production), so a package's tests
  run against its dependencies' source with nothing built first.
- **tsc** takes it from `customConditions: ["development"]` in the `tsconfig.json` of the
  runner, the contract packages, the harnesses and the frontend packages, so a typecheck reads
  the same files the tests do. The root's, every app's, the runner adapter's and the chat
  contract's add `node`, which their `Bundler` resolution leaves out, so a `node`-only export
  such as the sandbox's, the terminal library's or the emulator's `/headless` resolves (the
  adapter's typecheck follows the runner's source, which its tests start, into them, and the
  chat contract's the harnesses'). An app adds it as its Vite config runs in Node, though no app's
  typecheck reaches such an export yet. The other frontend packages leave it out, so a
  `node`-only export fails their typecheck, and the lint keeps the browser code off those subpaths.
- **Builds** reset it (`customConditions: []` in `tsconfig.build.json`) and read their
  dependencies' built types, as a published consumer would. So `build` keeps `^build`.
  A script that builds one package outside turbo names it with pnpm's `...`
  (`pnpm --filter @novadeck/protocol... build`), so the libraries it imports are built first.
- **Libraries' typechecks read the libraries they import as built**: a library's `rootDir` is
  its `src` (the fence in [libraries/README.md](../libraries/README.md)), which another
  library's source would leave. A library's `turbo.json`, from the template, has its typecheck
  wait for `^build`. Its tests read source, as everyone's do.
- **Native `require` in a test also reads source**: Vitest hands Node the same conditions, so
  a `createRequire` of a workspace package loads TypeScript whose `.js` imports Node can't
  resolve. Import workspace packages instead; atlas does.

## `test` and `typecheck` wait for `^transit`, not for builds or each other

`transit` is a task no package has a script for. Waiting for `^transit` runs nothing, but
puts every dependency's inputs into the task's hash: a package's tests miss the cache when
a package it imports changes, as they did when they waited for `^build`. Without it, dropping
`^build` would let a cached pass stand over a changed dependency.

- `test` no longer waits for `^test`: a dependency's tests failing says nothing about whether
  this package's tests can run, and running them first only made the graph serial.
- `typecheck` no longer waits for `^typecheck`, for the same reason, nor `^build`, as it reads
  source.
- `test` waits for the package's own `build` only where its tests run that build:
  - the desktop app (`apps/desktop`: `src/build.test.ts` reads the pages' `dist`, and its main-process
    tests load the built `out/main`);
  - the runner (its CLI smoke tests run `dist/cli.js`, and its MCP tests run the relay's
    binary, so it also waits for `@novadeck/relay#build`).
- atlas's extractor reads the built protocol (`extract/ensure-built.ts` builds it, and the wire,
  emulator and terminal libraries it reads as built, when they are missing), so atlas's test and
  typecheck wait for `@novadeck/protocol#build`, not for a build of their own racing turbo's.
  They are never cached: the extractor reads files across the repository that turbo doesn't
  hash.

## `pnpm test` runs the browser-heavy packages' tests one at a time, and the rest together

`pnpm test` runs the repository checks first, then every package's tests in parallel but the
frontend packages' (`frontend/*`), the apps' (`apps/*`), the runner's and the desktop app's, then
those, one at a time (`--concurrency=1`). They are the timing-sensitive ones: the UI's browser
specs, the runner's real-PTY tests and the desktop app's real runner. The UI's and the runner's, run
together, starved the smaller CI runners enough to time out. Every other package's tests are
short and run beside each other, so a new package or library adds its time to the parallel
part, not to a serial chain. A package whose tests are as timing-sensitive joins the second
list in the root `package.json`'s `test`. The shard scripts (`test:shard1`, `test:shard2`, `test:shard3`) split the same work for CI.
Each runs a third (Vitest's `--shard=1/3` to `3/3`) of the big serial frontend packages' tests
(the UI, the specs, the core, the runner adapter, the demo and its debug panel) and a third of the
runner's; the first adds the repository checks and the parallel part, the second the desktop app,
and the third the remaining frontend packages and the apps. Vitest cuts by file count, not time:
the runner's third with its slow git tests runs in the second part, beside the lighter third of
the specs (so `test:shard2` runs the runner's `3/3`, and `test:shard3` its `2/3`), and the tour's
story, the specs' longest, is three files (`agents/tour-story*.spec.tsx`) so no part waits on one. The
specs start the files that take minutes first (`frontend/specs/long-first.ts`): with no timings
of its own, as on CI, Vitest starts the largest first, and the tour's story files are small.

The serial part is most of a cold run (here about 200 s for the runner's, 120 s for the UI's),
so this saves little over one package at a time. Running them together too took a cold
`pnpm test` from about 355 s to 230 s on a 22-thread machine, and passed; whether CI's 3- and
4-core runners stand it is what would decide dropping the second list.

## Caching

- **Locally**, turbo caches `build`, `test` and `typecheck` (atlas's excepted, above), in one
  cache all the worktrees share. A second `pnpm test` with nothing changed takes seconds.
- **In CI**, nothing is cached between runs: each job starts on a fresh machine with no turbo
  cache, and gets no remote one. A cached pass there would stand for every input turbo hashes,
  and some tests read what it doesn't (atlas reads the whole repository); a remote cache is
  also a service and a secret to keep. Only Rust's builds and the test browser are cached.
