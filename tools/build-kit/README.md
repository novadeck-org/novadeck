# @novadeck/build-kit

The apps' Vite helpers: how a build is deployed, which each app configures in its own
`vite.config.ts`. It's a tools package, not a library: what it applies is these apps' deploy
policy, so it needs no library fences.

- `contentSecurityPolicy({ connect, envPrefix })` fills the connect-src of the page's Content
  Security Policy. `connectSourcesPlaceholder`, which every app's `index.html` holds, becomes
  the sources `connect(build)` gives for the build's `mode`, `command` and environment: the
  variables of the env files the app's build reads, with `envPrefix` (the app's own by
  default; never empty), the process's before the files'. Every placeholder is filled, each
  source as it is; a page without the placeholder, or still holding it once filled, fails the
  build.
- `connectSources({ runner, development })` (`/connect-sources`, with nothing of Vite, so an
  app's tests can read its policy anywhere), the sources of an app that talks to services on
  loopback, and where configured to a WebSocket runner elsewhere; while served, the
  development server's WebSocket on loopback too. The runner's URL comes with the setting that
  names it, for its errors, and must name its host with letters, digits, dots and hyphens (or
  an IPv6 address), so it can't end the page's attribute or add a directive. `configuredSources(build)` is that for a build as it is
  configured: the runner `VITE_NOVADECK_RUNNER_URL` names, which every app's `connect` uses.
- `hostingHeaders({ rules })` emits a build's `_headers` file where `rules(mode)` has any;
  `headersFile(rules)` writes one, each path then its headers. A host applies every rule a
  path matches and joins a header several set, so rules should set each header once.
- `searchVisibility({ hidden })` asks search engines not to index the builds `hidden(mode)`
  names (`withNoindex(html)`), in the page itself, as a robots.txt Disallow would keep
  crawlers from reading it.
- `fontsAsFiles`, a `build.assetsInlineLimit` that always ships fonts as files: a policy that
  loads fonts only from the app itself would block one inlined as a data: URL.
- `bundleChecks({ utilities, budgets })` (`/bundle-checks`) fails a build that loads the
  terminal emulator with its first chunk, draws terminals without their styles
  (`terminal-xterm.css`), or whose CSS lost a folder the UI's stylesheet scans for Tailwind
  (`utilities` lists one utility from each: `frontendUtilities`, the UI's own among them, for
  every app; a scanned folder that writes no utility only it writes is in `unguardedFolders`
  instead). It fails
  too when the build holds nothing for these checks to read. With `budgets` it also fails a
  build that weighs too much: `first`, what the page loads first, its scripts and styles
  gzipped and every woff2 font they declare, and `demo`, the module `demoModule` names with
  what it loads and the first chunk does not. The visitor build sets them in
  `apps/try/vite.config.ts`; the others have none.
- `installRust(root)` and `addRustTargets(root, targets)` (`/rustup`) put in place the Rust a
  package's `rust-toolchain.toml` names, one install at a time on the machine: Turborepo and
  pnpm build our Rust packages side by side, and two rustups at once break each other.
- `thirdPartyNotices()` (`/third-party-notices`) writes `THIRD_PARTY_NOTICES.txt` beside a
  build's code: every package it took code from (its chunks' modules and the files it watched,
  such as a viewer's frame bundle), with its licence and the texts of its licence files, at
  its root and in the folders of the files the build took (pdfjs-dist keeps its fonts' and
  decoders' there), as most packages keep their licence in a file a bundle leaves behind. A
  package that ships no licence text has it held in `licences/` (`held`, by package name);
  one with neither fails the build. The desktop app's builds use it (its window's page, the
  served page, its main process and preload) and the visitor build's, and the server's tarball
  reads its runner bundle with the same functions (`bundledPackages`, `noticesText`).
- `/cargo-notices`, the same for a Rust binary, which the relay's build writes beside it:
  `linkedCrates(metadata)`, the crates `cargo metadata` (filtered for a target) says it links,
  by normal dependencies, without procedural macros or what only they use; `readCrate`, each
  one's licence and licence files (and the file its `license-file` names); and
  `toolchainPackages`, what the toolchain links in: the standard library, pointed to its own
  notices (`RUST_LIBRARY_NOTICES.html`, the toolchain's `COPYRIGHT-library.html`), and musl
  where a target links it statically (its text held in `licences/musl.txt`).
- `unit()` (`/vitest`), the jsdom `unit` project of the UI's packages' tests and of each app
  with unit tests (its `vitest.config.ts` lists it), written as `.test.ts` or `.test.tsx`
  (`frontend/specs` runs projects of its own, and `frontend/test-kit` has no tests).

`tailwind-guards.test.ts` checks that each guard is a class only its folder can make: it reads
what the UI's stylesheet scans as git lists it, and every stylesheet the build reads. Those
files are other packages', so this package's `turbo.json` adds them to its `test` task's
inputs; without them a local run would replay a cached pass after the guards broke.

Each is a subpath of its own (`@novadeck/build-kit/content-security-policy`, `/connect-sources`,
`/hosting-headers`, `/search-visibility`, `/fonts`, `/bundle-checks`, `/vitest`). It ships as
TypeScript source, with no build: Vite loads a config's workspace packages in Node, which runs
the source as it is, so no module imports another, and its syntax is erasable
(`erasableSyntaxOnly`): no enums, namespaces or parameter properties, which Node can't strip.
