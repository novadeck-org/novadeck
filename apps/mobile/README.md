# The mobile app

The phone pairs with one pool of machines. On launch it opens the pool's page
in a separate, full-screen web view. That page owns the list of machines,
their names and the connections to the runners. The bundled shell handles
Pair, replacement, Unpair and recovery when the page cannot open.

The relay's loader and phone page use `@novadeck/link-client` 0.5.0 and the
`v1` relay protocol. The client discovers `v1` and the relay's host limit before
opening `/v1/guest`. The native shell opens the loader at `/` and the pool's
page at `/app/`.

The registry has one optional pool row and a separate ledger of stores.
An old list of computers is never imported. Pair again with a fresh link.
A different pool needs confirmation before the current one is retired.
Cancel drops the pending link from native memory and reopens the current pool.

## What is where

| Path                      | What it holds                                                                |
| ------------------------- | ---------------------------------------------------------------------------- |
| `src/computers/plugin.ts` | `ComputerView`: the one interface the shell and the native side share.       |
| `src/computers/fake.ts`   | The same interface over an in-memory registry, for tests and for `pnpm dev`. |
| `src/shell/`              | Pair, confirmation and recovery screens, their state, words and styles.      |
| `index.html`              | The shell's page and its policy.                                             |
| `capacitor.config.ts`     | The app's id and name, and what its own web view may do.                     |
| `LICENSE-NOTICE.md`       | The licence, with the permission that lets app stores carry the app.         |
| `android/`                | The Android app: Capacitor's project, with `ComputerView` in Kotlin.         |
| `src/android.test.ts`     | What the Android sources may never hold, read as text.                       |
| `ios/`                    | The iOS app: Capacitor's project, with `ComputerView` in Swift.              |
| `src/ios.test.ts`         | What the iOS sources may never hold, read as text.                           |

## Rules the package keeps

- **The shell's page connects to nothing.** Its policy is `connect-src 'none'`, with no inline
  script or style. `src/policy.test.ts` holds that in the source and in a build.
- **A pairing link never reaches the shell.** `scan()` and `paste()` take no argument: native
  code reads the camera or the clipboard and hands the link to the computer's own loader. The
  shell learns only the outcome and an opaque row id.
- **The pool page has one fixed message channel.** See "Unpair" and "Images". It has no
  Capacitor bridge. Native code injects no scripts.
- **No workspace package, and no tunnel client.** The package depends on Capacitor and its
  build tools alone, which `scripts/workspace/graph.test.ts` holds. Its colours are copies of
  the desktop app's default theme, compared to their source by `src/shell/tokens.test.ts`.
- **Capacitor is pinned exactly,** every part at one version.
- **Capacitor logs nothing** (`loggingBehavior: "none"`), in every build.

## Images

An Android keyboard offers an image, such as one just copied, only to a field that says it takes
them, which a web page's never does. So the page sends `1 images` on its channel once it starts,
and native code answers `1 ok` to the main frame of the live pool view. From then on its keyboard
is told that the page takes PNG, JPEG, GIF and WebP. Each image the person picks there goes back
to that document alone, as `1 image <type>` and then its bytes, and the page pastes it where the
person is. Nothing is read from the clipboard, and only another app's `content:` address is
opened. A page that never asks, as the loader's, gets none.

## Unpair

The page sees `NovadeckApp/1` in the user agent. Only the main frame of the
live pool view at the exact expected origin can send these strings. On Android
use `window.novadeck.postMessage` and `onmessage`. On iOS await
`window.webkit.messageHandlers.novadeck.postMessage`.

| Request                                      | Reply          | Effect                                                                 |
| -------------------------------------------- | -------------- | ---------------------------------------------------------------------- |
| `1 pair`                                     | `1 ok`         | Show Pair.                                                             |
| `1 unpair`                                   | `1 ok`         | Ask the person to confirm.                                             |
| `1 signedOut moved` or `1 signedOut revoked` | `1 ok`         | Retire the store after a terminal close and show Pair with the reason. |
| `1 signOut`                                  | `1 authorized` | Permit one attempt in the dedicated sign-out view.                     |
| `1 told`, `1 empty` or `1 unconfirmed`       | `1 ok`         | Accept one result after authorization and close the view.              |

Native rechecks the document and URL before acting. A stale request gets
`1 refused` if its sender can still receive a reply. Only the ordinary page
may report `signedOut`, after the client has removed the active key following
an authenticated terminal close or a pinned host’s encrypted `revoked`
refusal on cold start. A URL or a relay error cannot stand in for that report.
A person signing out on the phone uses `1 unpair`.

On confirmation the app records the store for deletion and a pending warning,
then opens the current pool's `/?signOut` in that store. The loader asks for
authorization before calling `guest.signOut()`. Only `told: true` warrants
`1 told`. An authorized view may report `1 empty` after the client verifies
that the origin holds no active or pending device and no warning or sign-out
in progress. That clears the warning only for a new pool that never finished
pairing. Paired and restored rows still need confirmation from the host.
The app warns the person if it has no confirmation, including after
a crash, navigation away, failure to load or 30 seconds without an answer.
Replacement waits for acknowledgement of that warning before using the new
link. A restart loses the pending link. The retired store cannot reopen, even
if the system defers its deletion.

## The Android app

`android/app/src/main/java/dev/novadeck/app/` holds two things:

- `computerview/`, plain Kotlin that knows nothing of Capacitor. `Relay.kt` says which origins
  are computers and reads a pairing link. `Navigation.kt` is the policy for a view's
  navigations and the marks the loader leaves in its URL. `Computers.kt` and `Keeper.kt` keep
  the pool and its store in step through a crash. They track the install marker,
  spare store and deletion ledger. `PoolActions.kt` handles sign-out and replacement.
  `Page.kt` owns the pool's web view and
  `ComputerViews.kt` presents it over the shell.
  `Scanner.kt` is the scanner's screen, and `QrReader.kt` reads a QR code out of a camera frame.
- `ComputerViewPlugin.kt`, the Capacitor plugin class, which only carries calls and events.

What it keeps, beside the rules above:

- **The pool has its own WebView profile.** The app requires both multiple profiles and
  the origin-scoped message listener. An older WebView must be updated before pairing.
- **A view stays on its computer's origin.** Another site opens in the browser on a tap, and
  everything else is refused, another computer's origin included.
- **A link is never logged and never handed to another app.** The app takes no link from
  outside either: Paste and the scanner are the only ways in.
- **Backup excludes the store.** A registry restored without this phone's install
  marker needs a fresh pairing. The registry is saved by an atomic rename, with the
  previous save in `computers.json.bak`. If both files are damaged, the app starts
  without a pairing. Only fixed diagnostic messages go to the log.
- **The scanner reads on the phone and keeps nothing.** CameraX shows the camera and hands over
  frames, and ZXing reads a QR code out of one: no Google Play services, no picture saved, no
  other kind of code read. What a code says is checked like a pasted text. While the scanner
  is up the window is secure, so the camera's picture is in no screenshot, recording or
  recent-apps picture; and the scanner ends when the app goes out of sight, so the camera
  only ever starts from a tap.
- **Back follows the page's history**, then backgrounds the app. It cancels the scanner,
  a confirmation or a return to Pair from a saved pool. The shell signals when it
  can handle Back with `overList`.

Not there yet: downloads from a computer's page.

```sh
pnpm --filter @novadeck/mobile sync android   # build the shell, copy it in, write Capacitor's Gradle files
cd apps/mobile/android
./gradlew :app:assembleDebug                  # needs a JDK (21 or later) and the Android SDK
./gradlew :app:testDebugUnitTest              # the unit tests: no phone needed
```

The APK people install is `novadeck-android.apk` on each [release](https://github.com/novadeck-org/novadeck/releases),
built and signed by the Release workflow (`dev-docs/release-signing.md`, "The Android app").

`sync` comes first on a fresh checkout: two of Capacitor's Gradle files point into
`node_modules` and aren't committed. The Mobile workflow (`.github/workflows/mobile.yml`) runs
these on a pull request that touches the app.

Gradle takes only dependencies whose checksums are in `android/gradle/verification-metadata.xml`,
so a change of one, Dependabot's included, fails with "Dependency verification failed" until the
file has the new ones. Check that the update is one you expect, then write them, and commit the
file:

```sh
./gradlew --write-verification-metadata sha256 :app:assembleDebug :app:testDebugUnitTest :app:assembleRelease
```

It adds and never removes, so take out the versions no longer used. It also writes only your own
system's `aapt2`, which comes with the Android Gradle plugin: when that changes, add the `linux`
(CI's), `osx` and `windows` jars' checksums, from Google's Maven.

A debug build also opens computers on a relay on your own machine, as
`http://<slot>.localhost:<port>`, with `adb reverse tcp:<port> tcp:<port>`. The build people
get opens `novadeck.link` alone, over https.

A debug build's web views can also be inspected from a computer (`chrome://inspect`), a
computer's page included: Capacitor turns that on for a debuggable build, and on Android it
covers the whole app. **A release build must have it off.** Two tests keep the config, the
manifest and the sources from turning it on; a release is also checked as built
(`scripts/check-release-apk.sh`: not debuggable, the shipped config leaves it off, and Capacitor's
is the one call that sets it) before it goes to anyone, and the Mobile workflow builds and
checks one on every pull request. A Google APIs emulator can't show it off: its system image is
a debug build of Android (userdebug), where WebView opens the debug socket for every app.

## The iOS app

`ios/` holds two things:

- `ComputerView/`, a Swift package that knows nothing of Capacitor, with the same parts under
  the same names as Android's. `Relay.swift` says which origins are computers and reads a
  pairing link. `Navigation.swift` is the policy for a view's navigations and the marks the
  loader leaves in its URL. `Computers.swift` and `Keeper.swift` keep the registry,
  install marker and deletion records. `PoolActions.swift` handles sign-out and replacement.
  `Page.swift` owns the pool's web view,
  which `ComputerViews.swift` presents in `Screen.swift`.
- `App/`, Capacitor's Xcode project. `App/App/ComputerViewPlugin.swift` is the Capacitor
  plugin class, which only carries calls and events. `App/App/CapacitorView.swift` holds the
  shell and, beside it and over it, the screen of the computer that is open.

It keeps the rules above and Android's, in iOS's own terms (`src/ios.test.ts` holds the ones
that show in the source):

- **The pool has its own store**, a WebKit data store named by a random id, on
  iOS 17 or later. The app writes each id down before its store exists, and never deletes a
  store it didn't write down. The id is saved one write before the computer's row, so a list
  that lost its last save still knows the store is the app's: a store no computer holds is
  deleted at the next start.
- **A computer's view is limited to the app-bound domains** (`WKAppBoundDomains` in
  `Info.plist`: the shell's own `localhost`, and the relay). That is what lets a computer's
  page keep its service worker. There is no relay on your own machine here, in any build.
- **A retired pool's store goes at the next start.** WebKit refuses to delete a store a
  view opened since the app started, so the removal is recorded first and tried again at each
  start, before any store opens.
- **WebKit is started before its stores are listed.** Listing them as the first WebKit call
  of a process crashes inside WebKit.
- **Paste is the system's own button.** The shell leaves a slot, and native
  code draws `UIPasteControl` over it: a tap there is the person's leave to read the
  clipboard, and iOS asks nothing more. `paste()` itself is unimplemented here.
- **The install marker is a Keychain item that never leaves the phone**, and each store's
  folder is marked to stay out of backups.
- **A computer's page is never open to Safari's inspector**, in any build. iOS has that switch
  per web view, and the app leaves it off for a computer's.

Where it differs from Android's app:

- No relay on your own machine, in any build: a computer is always under `novadeck.link`.
- Paste is `pasteControl()` and the `added` event, not `paste()`.
- Another relay's link can be opened in the phone's browser (`openInBrowser()`). Android
  shows its host and offers nothing.
- A computer's page can't be inspected in a debug build either.
- iOS has no Back key. `overList()` does nothing here.
- While the app starts it shows the tile's colour alone, with no mark.

Not there yet: the scanner (`scan()` is unimplemented, Paste works), downloads from a
computer's page, and the Keychain group, which is pinned once the app has a signing team.

```sh
(cd apps/mobile/ios/ComputerView && swift test)   # the unit tests: any system with Swift, no Mac needed

pnpm --filter @novadeck/mobile sync ios   # on a Mac, with Xcode: build the shell and copy it in
open apps/mobile/ios/App/App.xcodeproj    # then run the App scheme on a simulator
```

`sync` comes first on a fresh checkout here too: the shell's page, its config and the way to
Capacitor's iOS library in `node_modules` aren't committed. `swift test` leaves out the files
that need UIKit or WebKit, which only a build for iOS compiles. The Mobile (iOS) workflow
(`.github/workflows/mobile-ios.yml`) runs the tests, builds the app for the simulator and
starts it there (`ios/smoke.sh`: the app must stay up, write its registry and draw
the shell's first screen), on a pull request that touches `ios/` or Capacitor's version or
config. No run opens a computer: that takes the relay, and a tap on the Paste button.

The app's icon is the desktop app's mark on its tile colour, at the size [the icon](#the-icon)
gives it on a phone, as one 1024 px square with no corners or shadow: iOS masks it itself.
While the app starts it shows that colour alone.

## The icon

The icon is the desktop app's (`apps/desktop/resources/icon.svg`): the same mark, read out of
that file, on the same tile colour. Two things differ: the tile's shape, since each phone's
launcher cuts its own, and the mark's size. The mark sits 15% larger on a phone's tile than on
the desktop's (`larger` in `scripts/icons.ts`), because a launcher shows an icon small, among
icons that fill their tiles.

`scripts/render-icons.mjs` writes Android's adaptive icon (a flat tile, the mark, and the mark
in one colour for a themed icon), a square and a round picture at each density for a launcher
without adaptive icons, and iOS's 1024 px square. On Android the app starts on the same mark
and tile; on iOS, on the tile's colour alone.

```sh
node apps/mobile/scripts/render-icons.mjs                      # after the desktop icon or `larger` changes
node apps/mobile/scripts/render-icons.mjs --preview <folder>   # and pictures of it as launchers cut it
```

`src/icons.test.ts` fails when the vector files here no longer match the desktop icon and
`larger`, or a picture has the wrong size. It doesn't compare the pictures' pixels: run the
script after either changes.

## Working on it

```sh
pnpm --filter @novadeck/mobile dev        # the shell in a browser, with a fake registry
pnpm --filter @novadeck/mobile test
pnpm --filter @novadeck/mobile typecheck
pnpm --filter @novadeck/mobile build      # dist/, which `cap sync` copies into a native project
```

`pnpm dev` serves the shell at http://127.0.0.1:5195 with a registry in memory in place of the
native plugin. A build never carries that registry.

Capacitor's packages move together, by hand: a new version comes with changes to the native
projects. Dependabot opens their update and the Android project's as pull requests of their
own, and leaves both for a person to merge.

## Commits and releases

The app ships with Novadeck's own releases, so a commit under the `mobile` scope releases like
any other (CONTRIBUTING.md): `feat(mobile)` makes a minor release, `fix(mobile)` and
`perf(mobile)` a patch, and the notes tell their changes as the phone app's. `build(mobile)`
publishes nothing, so type a change honestly.
