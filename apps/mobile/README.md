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
| `android/`                | The Android app: Capacitor's project, with `ComputerView` in Kotlin.          |
| `src/android.test.ts`     | What the Android sources may never hold, read as text.                        |

The iOS project (`ios/`) comes next, with its `ComputerView` in Swift.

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

## The Android app

`android/app/src/main/java/dev/novadeck/app/` holds two things:

- `computerview/`, plain Kotlin that knows nothing of Capacitor. `Relay.kt` says which origins
  are computers and reads a pairing link. `Navigation.kt` is the policy for a view's
  navigations and the marks the loader leaves in its URL. `Computers.kt` and `Keeper.kt` keep
  the list and the store behind each computer in step through any crash: the install marker,
  the spare store, the ledger of stores and its repair, and Remove, recorded before it's tried.
  `Page.kt` is one computer's web view, and `ComputerViews.kt` shows it under a native strip.
  `Scanner.kt` is the scanner's screen, and `QrReader.kt` reads a QR code out of a camera frame.
- `ComputerViewPlugin.kt`, the Capacitor plugin class, which only carries calls and events.

What it keeps, beside the rules above:

- **A computer's page gets no way into native code.** No JavaScript interface, no message
  listener, no script run in the page. `src/android.test.ts` fails on any of them.
- **Each computer has a store of its own** (a WebView profile), which nothing else opens.
- **A view stays on its computer's origin.** Another site opens in the browser on a tap, and
  everything else is refused, another computer's origin included.
- **A link is never logged and never handed to another app.** The app takes no link from
  outside either: Paste and the scanner are the only ways in.
- **A backup carries the list of computers and no computer's store.** A list that arrives
  without this phone's marker came from a backup: every computer in it pairs again.
- **The list is never half written, and one damaged file doesn't cost every pairing.** A save
  is a temp file renamed into place, and the list as it stood before is kept beside it
  (`computers.json.bak`). A file that is read and isn't a list gives way to that copy; only
  with both damaged does the app start with no computers. Either case is the one line the app
  writes to the system log, in fixed words.
- **The scanner reads on the phone and keeps nothing.** CameraX shows the camera and hands over
  frames, and ZXing reads a QR code out of one: no Google Play services, no picture saved, no
  other kind of code read. What a code says is checked like a pasted text. While the scanner
  is up the window is secure, so the camera's picture is in no screenshot, recording or
  recent-apps picture; and the scanner ends when the app goes out of sight, so the camera
  only ever starts from a tap.
- **Back goes where the person came from.** In a computer's page, through the page's own
  history and then to the list; in the scanner and on the Add and Remove screens, back a
  screen; on the list, out of the app. Native code hears Back and doesn't know the shell's
  screens, so the shell tells it when one is over the list (`overList`), and Back then comes
  to the shell as a `back` event. The page's history isn't used for it: WebView skips an entry
  a page adds without a tap, and Back would leave the app from a screen opened that way.

Not there yet: downloads from a computer's page.

```sh
pnpm --filter @novadeck/mobile sync android   # build the shell, copy it in, write Capacitor's Gradle files
cd apps/mobile/android
./gradlew :app:assembleDebug                  # needs a JDK (21 or later) and the Android SDK
./gradlew :app:testDebugUnitTest              # the unit tests: no phone needed
```

`sync` comes first on a fresh checkout: two of Capacitor's Gradle files point into
`node_modules` and aren't committed. The Mobile workflow (`.github/workflows/mobile.yml`) runs
these on a pull request that touches the app.

A debug build also opens computers on a relay on your own machine, as
`http://<slot>.localhost:<port>`, with `adb reverse tcp:<port> tcp:<port>`. The build people
get opens `novadeck.link` alone, over https.

A debug build's web views can also be inspected from a computer (`chrome://inspect`), a
computer's page included: Capacitor turns that on for a debuggable build, and on Android it
covers the whole app. **A release build must have it off.** Two tests keep the config, the
manifest and the sources from turning it on; a release is also checked as built (not
debuggable, no debug socket) before it goes to anyone.

## The icon

The icon is the desktop app's (`apps/desktop/resources/icon.svg`): the same mark, read out of
that file, on the same tile colour. Two things differ: the tile's shape, since each phone's
launcher cuts its own, and the mark's size. The mark sits 15% larger on a phone's tile than on
the desktop's (`larger` in `scripts/icons.ts`), because a launcher shows an icon small, among
icons that fill their tiles.

`scripts/render-icons.mjs` writes Android's adaptive icon (a flat tile, the mark, and the mark
in one colour for a themed icon), a square and a round picture at each density for a launcher
without adaptive icons, and iOS's 1024 px square once there is an `ios/`. The app starts on
the same mark and tile.

```sh
node apps/mobile/scripts/render-icons.mjs                      # after the desktop icon or `larger` changes
node apps/mobile/scripts/render-icons.mjs --preview <folder>   # and pictures of it as launchers cut it
```

`src/icons.test.ts` fails when the vector files here no longer match the desktop icon and
`larger`, or a picture has the wrong size. It doesn't compare the pictures' pixels: run the
script after either changes.

## Working on it

```sh
pnpm --filter @novadeck/mobile dev        # the three screens in a browser, over a made-up list
pnpm --filter @novadeck/mobile test
pnpm --filter @novadeck/mobile typecheck
pnpm --filter @novadeck/mobile build      # dist/, which `cap sync` copies into a native project
```

`pnpm dev` serves the shell at http://127.0.0.1:5195 with a list in memory in place of the
native plugin. A build never carries that list.

Capacitor's packages move together, by hand: a new version comes with changes to the native
projects. Dependabot opens their update and the Android project's as pull requests of their
own, and leaves both for a person to merge.

## Commits and releases

The app's releases are its own. A commit under the `mobile` scope publishes no release of the
desktop app and stays out of its notes (`.release-it.json`, `scripts/release-notes`), so type
it honestly: `feat(mobile)`, `fix(mobile)`. Never mark one as a breaking change (`!` or a
`BREAKING CHANGE:` footer), and undo one as `revert(mobile): …`, not under GitHub's own
`Revert "…"` title: the release tooling reads both before it reads the scope.
