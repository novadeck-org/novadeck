# The mobile app

Novadeck on a phone: a native shell around the page your computer already serves. The shell
lists your computers, adds one from a pairing link, opens it and removes it. Opening a computer
loads that computer's own page, from its own origin on the relay, in a native web view with a
data store of its own.

The shell holds no key that reaches a computer. It doesn't speak the tunnel's protocol and runs
none of Novadeck's interface. The design, and the reasons behind each rule below, are in the
workspace's `architecture/mobile-rfc.md`.

## What is where

| Path                      | What it holds                                                                 |
| ------------------------- | ----------------------------------------------------------------------------- |
| `src/computers/plugin.ts` | `ComputerView`: the one interface the shell and the native side share.        |
| `src/computers/fake.ts`   | The same interface over a list in memory, for tests and for `pnpm dev`.       |
| `src/shell/`              | The three screens (Computers, Add, Remove): their state, words, DOM and look. |
| `index.html`              | The shell's page and its policy.                                              |
| `capacitor.config.ts`     | The app's id and name, and what its own web view may do.                      |
| `LICENSE-NOTICE.md`       | The licence, with the permission that lets app stores carry the app.          |

The native projects (`android/`, `ios/`) come next, each with its `ComputerView` in plain Kotlin
or Swift under a thin Capacitor plugin class.

## Rules the package keeps

- **The shell's page connects to nothing.** Its policy is `connect-src 'none'`, with no inline
  script or style. `src/policy.test.ts` holds that in the source and in a build.
- **A pairing link never reaches the shell.** `scan()` and `paste()` take no argument: native
  code reads the camera or the clipboard and hands the link to the computer's own loader. The
  shell learns only how the Add ended.
- **Nothing loads a computer's page but the person's tap.** There is no preload.
- **No workspace package, and no tunnel client.** The package depends on Capacitor and its
  build tools alone, which `scripts/workspace/graph.test.ts` holds. Its colours are copies of
  the desktop app's default theme, compared to their source by `src/shell/tokens.test.ts`.
- **Capacitor is pinned exactly,** every part at one version.
- **Capacitor logs nothing** (`loggingBehavior: "none"`), in every build.

## Working on it

```sh
pnpm --filter @novadeck/mobile dev        # the three screens in a browser, over a made-up list
pnpm --filter @novadeck/mobile test
pnpm --filter @novadeck/mobile typecheck
pnpm --filter @novadeck/mobile build      # dist/, which `cap sync` copies into a native project
```

`pnpm dev` serves the shell at http://127.0.0.1:5195 with a list in memory in place of the
native plugin. A build never carries that list.

## Commits and releases

The app's releases are its own. A commit under the `mobile` scope publishes no release of the
desktop app and stays out of its notes (`.release-it.json`, `scripts/release-notes`), so type
it honestly: `feat(mobile)`, `fix(mobile)`. Never mark one as a breaking change (`!` or a
`BREAKING CHANGE:` footer), and undo one as `revert(mobile): …`, not under GitHub's own
`Revert "…"` title: the release tooling reads both before it reads the scope.
