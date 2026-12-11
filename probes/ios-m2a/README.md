# M2a: the iOS kill questions

A probe, not a product. It answers the mobile RFC's M2a questions (`architecture/mobile-rfc.md`,
"Probes") in the iOS simulator on a GitHub macOS runner, since there is no Mac here. The branch
`probe/ios-m2a` is never opened as a pull request and never merged.

Results, with the run that produced each: `architecture/reviews/mobile/probes/m2a/RESULTS.md`.

## What is here

| Path | What |
| --- | --- |
| `App/` | The app the tests are hosted in: a window, and a Capacitor 9 view controller as the shell's stand-in (`CapacitorShell.swift`, `public/`). |
| `Harness/` | The first version of the computer view: `ComputerView` (a `WKWebView` on its own identifier store, limited to app-bound domains), the `Channel` handler with its frame and origin checks, the list of computers with its ownership registry and the start-up check (`ComputerBook.swift`), the Keychain install marker, the store reconciler, and `SPI.h` (WebKit testing SPI, probe only). No Capacitor imports. |
| `Tests/` | XCTest cases. Each records findings to `out/results.jsonl`; a finding is recorded, not asserted. |
| `server/` | The test origin server and its pages: a stand-in for a computer's page and its service worker. |
| `variants.json` | The app-bound lists. `WKAppBoundDomains` is a build-time fact, so each list is its own build. |
| `scripts/` | The job's steps: pinned tools, the simulator, the CA and server, one test run, the summary. `probe.sh` lists the launches in order. |
| `project.yml` | The Xcode project, as an XcodeGen spec. |

## How a page reports

A page sets its title to `M2A:` plus JSON, and the harness reads `WKWebView.title`. So the harness
never injects or evaluates script in a page, which is the rule the real computer view follows
(mobile-rfc §3.1). One test asks the live relay's loader a question with `callAsyncJavaScript`,
because that page isn't ours to change; it says so.

## Launches

Some answers need more than one launch of the app, so `scripts/probe.sh` runs several:

- A cold start: the same simulator, the app and its data left in place (`M2A_KEEP_APP=1`).
- A restore onto a second device: a second simulator, with the first one's app container copied
  in. Its Keychain has never held the install marker, which is what a device-only Keychain item
  looks like after a restore. It isn't a real backup: that needs two iPhones (M2b).

A launch leaves what the next one needs in `out/state-*.json`.

## Host names

The runner's `/etc/hosts` points the probe's names at `127.0.0.1`, where the test server answers
over TLS with a certificate from a CA made in the job. The CA's key never leaves the runner and is
trusted only by the job's simulator.

- `m2a-*.novadeck.link`: stand-ins for slots, under the real app-bound entry.
- `*.m2a-probe.workers.dev`, `*.m2a-other.workers.dev`: hosts under a suffix that is on the Public
  Suffix List, for the suffix check. WebKit decides from the host name alone, so nothing is
  deployed to Cloudflare.

## Running it

Push to a `probe/**` branch. `.github/workflows/probe-ios-m2a.yml` does the rest, and uploads
`out/` as the run's artifact.
