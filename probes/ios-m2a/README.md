# M2a: the iOS kill questions

A probe, not a product. It answers the mobile RFC's M2a questions (`architecture/mobile-rfc.md`,
"Probes") in the iOS simulator on a GitHub macOS runner, since there is no Mac here. The branch
`probe/ios-m2a` is never opened as a pull request and never merged.

Results, with the run that produced each: `architecture/reviews/mobile/probes/m2a/RESULTS.md`.

## What is here

| Path | What |
| --- | --- |
| `App/` | The app the tests are hosted in: a window, and a Capacitor 9 view controller as the shell's stand-in (`CapacitorShell.swift`, `public/`). |
| `Harness/` | The first version of the computer view: `ComputerView` (a `WKWebView` on its own identifier store, limited to app-bound domains), the `Channel` handler with its frame and origin checks, and `SPI.h` (WebKit testing SPI, probe only). No Capacitor imports. |
| `Tests/` | XCTest cases. Each records findings to `out/results.jsonl`; a finding is recorded, not asserted. |
| `server/` | The test origin server and its pages: a stand-in for a computer's page and its service worker. |
| `variants.json` | The app-bound lists. `WKAppBoundDomains` is a build-time fact, so each list is its own build. |
| `scripts/` | The job's steps: pinned tools, the simulator, the CA and server, one test run, the summary. |
| `project.yml` | The Xcode project, as an XcodeGen spec. |

## How a page reports

A page sets its title to `M2A:` plus JSON, and the harness reads `WKWebView.title`. So the harness
never injects or evaluates script in a page, which is the rule the real computer view follows
(mobile-rfc §3.1). One test asks the live relay's loader a question with `callAsyncJavaScript`,
because that page isn't ours to change; it says so.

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
