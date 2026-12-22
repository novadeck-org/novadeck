# Release signing

Releases from `main` are signed on every platform once the signing credentials are in
the repository's settings. Until a platform's credentials are there, its package is
built unsigned, as before. Pull requests are never signed.

| Platform | What is signed                                                                                                                                         | How                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| macOS    | The app bundle and every binary in it, the relay included, plus the voice and murmur engines' servers and libraries                                    | Developer ID, hardened runtime, notarized, stapled |
| Windows  | The installer, its uninstaller, the app inside them, its DLLs and native modules, the relay, the cmd.exe pass-through and the voice and murmur engines | Azure Artifact Signing                             |
| All      | Every release asset                                                                                                                                    | GitHub build provenance attestations               |
| All      | `SHA256SUMS`, the checksums of every asset                                                                                                             | A detached GPG signature, `SHA256SUMS.asc`         |
| All      | The page a runner serves to phones over the tunnel, through its build's statement                                                                      | ECDSA P-256, `build.sig` in every package          |
| Android  | The phone app, `novadeck-android.apk`                                                                                                                  | The app's own key, APK Signature Scheme v2         |
| iPhone   | The app, uploaded to TestFlight                                                                                                                        | Apple Distribution, an App Store profile           |

Today the attestations are on for every release, macOS builds are signed and notarized, and
Windows builds are signed from v1.21.0 on (2026-12-10); earlier Windows builds are unsigned.
No GPG key is configured, so there is no `SHA256SUMS.asc`.
`install.sh` runs `gh attestation verify` when the GitHub CLI is there, and says plainly that
only the checksums were checked when it is not (SECURITY.md, "Release Verification").

The release workflow turns each platform on by itself: macOS when any of its secrets is
set, Windows when any of its `AZURE_SIGNING_*` variables is, and the checksums' signature
when `GPG_PRIVATE_KEY` is. From then on the release
fails and names whatever that platform still lacks, rather than shipping it unsigned. After packaging, it checks the signatures: `codesign`,
`spctl` and `stapler` on macOS, for the app in the ZIP and in the disk image, and
`Get-AuthenticodeSignature` on Windows, which also covers the executables, DLLs and native modules
inside the extracted `novadeck-win-x64.zip`. That ZIP is zipped from the same signed `win-unpacked`
folder as the installer's payload, so it carries the same signed binaries.

The macOS disk image itself isn't signed: Gatekeeper checks the app people drag out of
it, which carries its notarization ticket.

## macOS

You need the [Apple Developer Program](https://developer.apple.com/programs/enroll/)
(99 USD a year). A sole proprietorship enrolls as an individual, so the certificate and
the Gatekeeper prompt show the owner's name.

1. Create a **Developer ID Application** certificate (Xcode → Settings → Accounts →
   Manage Certificates, or Certificates on developer.apple.com). Export it from Keychain
   Access as a `.p12` with a password, including its private key.
2. In App Store Connect → Users and Access → Integrations → App Store Connect API,
   generate a team key with Developer access. Download the `.p8`, which Apple offers
   only once, and note its key ID and the issuer ID.
3. Add these repository secrets (Settings → Secrets and variables → Actions):

| Secret                       | Value                                                    |
| ---------------------------- | -------------------------------------------------------- |
| `MACOS_CERTIFICATE`          | The `.p12`, base64-encoded: `base64 -i developer-id.p12` |
| `MACOS_CERTIFICATE_PASSWORD` | The `.p12`'s password                                    |
| `APPLE_API_KEY`              | The text of `AuthKey_<key id>.p8`                        |
| `APPLE_API_KEY_ID`           | The key ID                                               |
| `APPLE_API_ISSUER`           | The issuer ID                                            |

The app's entitlements are in `apps/desktop/resources/entitlements.mac.plist`. The
hardened runtime denies, without asking, any protected resource the app has no
entitlement for, and macOS counts the programs run in Novadeck's terminals as the app.
So the app holds the entitlements a terminal needs (microphone, camera, Apple Events,
contacts, calendars, location and photos). Every resource macOS asks about has its usage
description in `mac.extendInfo`, which is the text of the prompt. Some resources, such as
Bluetooth, the Desktop and Documents folders and the local network, have a description
but no hardened-runtime entitlement, so they need nothing in the plist.

For the signed desktop helper, [check which app gets computer access](mac-computer-use.md)
before shipping. The package checks cannot establish this on their own.

## Windows

[Azure Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart)
(formerly Trusted Signing) keeps the key in Microsoft's service and issues short-lived
certificates. Its Basic tier costs about 10 USD a month and needs a paid Azure
subscription. Microsoft offers individual validation only in the US and Canada, so a
Polish sole proprietorship validates as an organization, with its CEIDG name.

1. In an Azure subscription, register the `Microsoft.CodeSigning` resource provider and
   create an Artifact Signing account. Poland Central's endpoint is
   `https://plc.codesigning.azure.net`.
2. Complete a **Public Trust** identity validation for the organization, then create a
   Public Trust certificate profile from it.
3. Create an app registration with a client secret, and give its service principal the
   **Artifact Signing Certificate Profile Signer** role on the account.
4. Add these repository secrets and variables. The four variables turn Windows signing
   on; the release then needs the three secrets too:

| Name                      | Kind     | Value                                                |
| ------------------------- | -------- | ---------------------------------------------------- |
| `AZURE_TENANT_ID`         | Secret   | The directory (tenant) ID                            |
| `AZURE_CLIENT_ID`         | Secret   | The app registration's application (client) ID       |
| `AZURE_CLIENT_SECRET`     | Secret   | Its client secret                                    |
| `AZURE_SIGNING_ENDPOINT`  | Variable | The account's regional endpoint                      |
| `AZURE_SIGNING_ACCOUNT`   | Variable | The Artifact Signing account's name                  |
| `AZURE_SIGNING_PROFILE`   | Variable | The certificate profile's name                       |
| `AZURE_SIGNING_PUBLISHER` | Variable | The certificate's subject, such as `CN=…, O=…, C=PL` |

A client secret expires; renew it in the app registration before then and update
`AZURE_CLIENT_SECRET`. The identity validation expires too, and is renewed in the account.

Novadeck's own setup: the account `novadeck` in Poland Central and the certificate profile
`release`. The app registration's secret runs until 2028-10-16 and the identity validation
until 2029-01-20. The certificate names "Mateusz Pietrzak" as the publisher.

### The publisher name and updates

`AZURE_SIGNING_PUBLISHER` becomes `publisherName` in the installed app's
`resources/app-update.yml`. From then on an installed copy installs an update only when its
installer's signature is valid and the signer's subject has every part that name lists; an
update signed by anyone else, or by no one, is refused (`ERR_UPDATER_INVALID_SIGNATURE`). A
copy installed from an unsigned build has no `publisherName` and checks no signer until it
has updated to a signed one.

The name need not list every part of the subject. Novadeck's is
`CN=Mateusz Pietrzak, O=Mateusz Pietrzak, C=PL`: it leaves out the city and region, whose
`Ł` and `ź` would have to come through every step between the variable and PowerShell's
answer on a person's computer unchanged. Before the certificate's name changes (another
identity, or a company), ship releases whose `publisherName` lists both names, so the copies
people have accept the first installer signed with the new one.

### The signing tools

The engines and the app are signed the same way: SignTool signs each file through the
Artifact Signing client (its `/dlib` library), which sends the file's digest to the
service. Both tools come from nuget.org as two packages, pinned by version and SHA-256 in
`engines/ggml-build/src/signtool.ts`:

| Package                            | What the release uses from it                    |
| ---------------------------------- | ------------------------------------------------ |
| `Microsoft.Windows.SDK.BuildTools` | `signtool.exe` and the files beside it           |
| `Microsoft.Trusted.Signing.Client` | `Azure.CodeSigning.Dlib.dll` and its .NET client |

A build that signs downloads each package (or reads the copy an earlier step kept),
stops unless its bytes are the pinned ones, and unpacks the tools afresh from those bytes.
Nothing else is fetched to sign, and no PowerShell module is installed: the engines' build
calls SignTool itself, and electron-builder calls it through
`apps/desktop/scripts/sign-windows.mjs` in place of its own Azure signing, which installs
the newest `TrustedSigning` module there is. The client runs on the runner's .NET runtime
(8 or later), and is told to take its identity from the environment, where the release puts
the three secrets above, and from no other sign-in it might find on the computer.

Every Package run, a pull request's too, fetches and checks the two packages and then has
SignTool sign a scratch file with no credentials (**Check Signing Tools**). That must fail
for want of credentials, after the client has loaded and gone to submit the digest. So a
pin that no longer downloads, or a pair of versions that cannot sign together, fails the
pull request that changes the pins. What a pull request cannot show is a real signature:
that needs the release's credentials. The step makes every Windows run depend on nuget.org
answering; a download is tried three times.

To move a pin, download the new `.nupkg`, compare its SHA-512 with the `packageHash`
nuget.org's catalog lists for that version, and put its SHA-256 in `signtool.ts`.

Signing does not skip SmartScreen at once. No certificate, EV included, does that any
more: reputation builds for the publisher and each file as people download them. What
signing gives straight away is a named publisher rather than "Unknown publisher", and
fewer antivirus false positives.

## Checking a download on any platform

The commands that check a download are in the reference, under
[Checking a download](../docs/reference.md#checking-a-download).

### Setting up the release key

1. Create a signing key with a passphrase, on your own computer:
   `gpg --quick-generate-key "Novadeck releases <releases@novadeck.dev>" ed25519 sign 2y`.
   Use an address you read. The key expires in two years.
2. Add its private key and passphrase as repository secrets:

| Secret            | Value                                            |
| ----------------- | ------------------------------------------------ |
| `GPG_PRIVATE_KEY` | `gpg --armor --export-secret-keys <fingerprint>` |
| `GPG_PASSPHRASE`  | The key's passphrase                             |

3. Publish the public key where people find it, as `novadeck-release-key.asc` from
   `gpg --armor --export <fingerprint>`: on novadeck.dev, on
   [keys.openpgp.org](https://keys.openpgp.org), and with its fingerprint in the release
   notes or README. A signature only means something when the key comes from somewhere
   other than the release it signs.

Before the key expires, extend it with `gpg --quick-set-expire <fingerprint> 2y`, then
put a fresh export in `GPG_PRIVATE_KEY` and publish the public key again: the expiry
travels with the exported key, so the old secret goes on failing the release and the old
public key goes on warning that it has expired.

Keep a backup of the private key off GitHub: a secret can be replaced but not read
back, and a new key means telling everyone who trusted the old one.

## The page's build

A release signs the web build its runner serves to phones over the tunnel, so a relay can
serve only Novadeck's own builds (the workspace's `architecture/signed-builds-rfc.md`). Web Build
builds the page once and writes `build.manifest` and `build.statement` beside it; the
signature is over the statement's bytes, which name the version, the commit and the manifest's
hash. Every package carries it beside them as `build.sig`: 64 bytes, the form a browser's
WebCrypto verifies. A package without one runs a build from source as far as a relay can tell.

It is off until the repository says so. To turn it on, in this order:

1. Make an ECDSA P-256 key, in PKCS#8 form, and keep it nowhere else:
   `openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out web-signing.pem`.
2. Create an environment named `web-signing` (Settings → Environments). Under **Deployment
   branches and tags**, choose **Selected branches and tags** and add `main` alone. Add no
   required reviewers: a release signs without anyone approving the run.
3. In that environment, add the secret `WEB_BUILD_SIGNING_KEY`: the text of
   `web-signing.pem`, whole, with nothing before or after it. An environment secret, not a
   repository one: a repository secret also reaches the packaging jobs, which run the
   repository's code and its dependencies.
4. List the key's public half in novadeck-link's `policy/relay.json`, and deploy the relay,
   **before** the next step. Add `{"id": "<a name for the key>", "jwk": <the JWK>}` to `keys`,
   raise `revision`, and, where `mode` is a list of key ids, add the id there too. The JWK:
   `node -e "const {createPublicKey}=require('node:crypto');console.log(JSON.stringify(createPublicKey(require('node:fs').readFileSync('web-signing.pem')).export({format:'jwk'})))"`.
5. Set the repository variable `WEB_BUILD_SIGNING` to `true`.

The order matters. Under `release` or a list of keys, a phone's loader refuses a signed build
whose key the relay's policy doesn't list; under `any` it serves it, but only as it would an
unsigned one. A release's key is listed before a release is signed with it, so the relay takes
its builds as signed under whichever mode it is in.

From then on a release that can't be signed isn't published. With the variable unset, Web Sign
and Web Publish are skipped, the environment is never touched, and releases ship their build
unsigned, as pull requests always do.

**Web Sign** (`release.yml`) is the only job that uses the environment, and it runs no action,
checkout or install: only its own lines and the runner image's `gh`, `sha256sum` and `openssl`.
It fetches Web Build's artifact, checks that the statement is byte for byte the one this run's
version, commit and manifest make, and signs it with `env -i /usr/bin/openssl`. The key is in
that one step's environment only, and the step takes it out of there before it runs anything:
no program is started with it in its environment, an argument or a file. It is piped to
`openssl` on stdin. `openssl` writes DER, so the step converts it to the 64 bytes and hands those
on, with the public half, as job outputs. The public half goes in hex: GitHub hands on no output
that holds a line of a secret, and a PEM key's lines can show up in its public key's base64.

**Web Publish** has no key. It verifies the 64 bytes with WebCrypto against that public half,
writes `build.sig`, and uploads it for Package and Server to take with the build. It also holds
the build to the relay's policy (the keys, the floor and the withdrawn builds in
`policy/relay.json`, and what the live relay's `/version` says it serves), so a release every
updated phone would refuse doesn't ship. While the live relay serves no policy this only warns;
from the day its `/version` carries one, it fails the release.

The repository's tests hold the job to this (`scripts/web-sign/workflow.test.ts`): no workflow
writes a secret into a script's text, Web Sign runs no action and is the only place the key and
its environment are named, and the job's own scripts, run with a key made for the test, start
no program with the key in its environment and make a signature WebCrypto verifies.

To change the key, list the new one in the policy first, keep both for at least one stable
release, replace the secret, then take the old one out of the policy.

## The voice and murmur engines

Both engines (whisper.cpp for voice input, llama.cpp for murmur) are built and signed in
the same job as the app, with the same identity. Each CI cache is keyed on that identity,
so the first signed release, and the first after a certificate changes, builds them
afresh; pull requests, never signed, keep unsigned engines of their own. A signature's
timestamp makes every signed build different bytes, so a rebuilt engine has a new SHA-256
and installed apps download it again; that happens only when its cache misses.

The workflow checks each engine after building it (murmur's also lists its devices), and
then its signatures, on every run and before packaging (**Verify Engine Signatures**). A
release that signs must find every binary signed: with the Developer ID on macOS, in both
architectures, and validly on Windows. Any other run, a pull request's among them, must
find what an unsigned build makes: an ad hoc signature on macOS, which Apple silicon needs
to run anything, and none on Windows. So an engine from the cache is the kind its cache
key says.

The engines aren't notarized: the runner downloads them with its own HTTP client, so macOS
doesn't quarantine them and Gatekeeper doesn't assess them. Their Developer ID signature is
what lets it run on Apple silicon, and what still stands if macOS ever asks for more.

## The Android app

Every release and prerelease carries the phone app (`apps/mobile`) as `novadeck-android.apk`,
with its SHA-256 in `SHA256SUMS` like every other asset, once the repository says so. The
**Android** job in `release.yml` builds `:app:assembleRelease` with the release's version
(`versionName`, and `versionCode` = major × 1000000 + minor × 1000 + patch), signed with a key
in the `android-signing` environment, which only `main` may use. Until the variable below is
set, the job is skipped and releases ship without an APK; once it is, a release whose APK fails
isn't published.

The APK is checked as built (`apps/mobile/scripts/check-release-apk.sh`) before it's uploaded:
`apksigner verify`, with one signer, whose certificate's SHA-256 is the one the repository
variable `ANDROID_RELEASE_CERT_SHA256` pins; the package and version the release names; not debuggable (`aapt2 dump badging` and the manifest); and web view debugging
off. Capacitor turns that on from `android.webContentsDebuggingEnabled` in the app's
`capacitor.config.json`, and without the key, when the app is debuggable: so the check reads
the config the APK ships, and finds, in its code, exactly one call that sets the switch,
passing a value read at run time (a field, or a call's result), never a constant. The source
tests then run again on the release build's merged manifest. The Mobile workflow builds and
checks a release the same way on every pull request that touches the app, with a key made for
the run, so a change that would fail this job fails there first.

A Google APIs emulator can't show it at run time: its system image is a debug build of Android
(userdebug), on which WebView opens its debug socket for every app whatever the app says.

To turn it on, in this order:

1. Run the workspace's `architecture/scripts/android-signing-setup.sh <backup folder>`, with
   `gh` signed in as the repository's owner. It makes the key (RSA 4096, valid 30 years,
   `CN=Novadeck`, in a PKCS12 keystore with random passwords), copies the keystore and its
   passwords into the folder you name, creates the `android-signing` environment for `main`
   alone, with no reviewers, sets its four secrets, and pins the key's certificate in the
   repository variable `ANDROID_RELEASE_CERT_SHA256` (64 hex digits, as apksigner prints it). It
   refuses to run once either the keystore secret or the pin is there.
2. Move the backup folder somewhere safe and off this computer. A secret can be replaced but
   not read back, and the key can't be replaced: see below.
3. Set the repository variable `ANDROID_RELEASE_SIGNING` to `true`.

| Secret (in `android-signing`) | Value                                     |
| ----------------------------- | ----------------------------------------- |
| `ANDROID_KEYSTORE`            | The PKCS12 keystore, base64-encoded       |
| `ANDROID_KEYSTORE_PASSWORD`   | The keystore's password                   |
| `ANDROID_KEY_ALIAS`           | The key's alias in it                     |
| `ANDROID_KEY_PASSWORD`        | The key's password (PKCS12: the same one) |

The pin is a repository variable, not a secret, so it shows in the job's log and in its
error messages; a certificate's digest is public, as it is in every APK. A release with
signing on and no pin fails, as does one whose APK is signed with any other certificate: a
secret replaced by mistake can't ship an update no installed phone would take. If the script
stops after the secrets with the pin unset, set it by hand from the backup's `certificate
SHA-256` line: `gh variable set ANDROID_RELEASE_CERT_SHA256 --body <digest>`. Keep it a
repository variable alone: a variable of the same name in `android-signing` would take its place
in the job.

The keystore is written to `$RUNNER_TEMP` just before the build, and **Remove Keystore**
deletes it however the build ends; the passwords are in the build step's environment alone. Unlike
Web Sign, Gradle does the signing, so the build's own code (Gradle, its plugins, Capacitor's
Gradle files) runs while the key is on the runner. A local build reads the same four values from
`NOVADECK_ANDROID_KEYSTORE` (the keystore's path), `NOVADECK_ANDROID_KEYSTORE_PASSWORD`,
`NOVADECK_ANDROID_KEY_ALIAS` and `NOVADECK_ANDROID_KEY_PASSWORD`, all four or none, and is
unsigned without them.

Nothing is downloaded while the key is there. The job first builds the whole app unsigned, which
downloads what the build needs and waits and tries again when a server refuses
(`apps/mobile/scripts/gradle-retry.sh`), then writes the keystore and builds again with
`--offline` to sign. The downloads are cached between releases, saved before the keystore is
written: only the files and Gradle's index of them, never what Gradle compiled from them. Gradle
holds each file it uses, cached or not, to its checksum in
`apps/mobile/android/gradle/verification-metadata.xml`, so a changed one fails the build.

**Android ties an app to its key for good.** A phone installs an update only if it's signed with
the key the app was installed with, so the key can't be rotated in place: a new key means a new
app id (`dev.novadeck.app` becomes another), which every phone installs as a separate app, with
its computers paired again, and a new `ANDROID_RELEASE_CERT_SHA256` for the new key's
certificate, set in the same change that moves the app id. Losing the key means the same thing.

## The iPhone app

A release uploads the iPhone app (`apps/mobile`) to TestFlight, where its testers install it, when
the app changed. The **iOS** job in `release.yml` does it: it archives the app with the release's version,
signs it with an Apple Distribution certificate and an App Store provisioning profile, and checks
the signed app before it uploads it with an App Store Connect key. The version (`CFBundleShortVersionString`)
is the release's own. The build number (`CFBundleVersion`) is major × 1000000 + minor × 1000 + patch,
the same as the Android app's `versionCode`. Both are set at build time only.

It is off until the repository says so. With `IOS_RELEASE_TESTFLIGHT` unset the job is skipped,
and releases are as they were. Once it is set, the job runs after **Publish Experimental Release**,
from the commit the release's tag names. A version is a release's only once it is tagged, so
TestFlight never gets a version that no release has: a paused, failed or cancelled release
uploads nothing.

**iOS Plan**, a Linux job before it, decides whether a release uploads at all, so a release that
leaves the app as it was costs no Mac time: it uploads when what the app is built from (`apps/mobile`
but for `android/`, the lockfile's packages for Capacitor, Vite, the Capacitor CLI and TypeScript, and the iOS
job itself) changed since the tag of TestFlight's newest build, or when that build is over 60 days
old (TestFlight expires it at 90). Otherwise its summary says why, and the iOS job is skipped.

**A red iOS job (or iOS Plan) after a published release** means the release is out on GitHub and its iPhone
build isn't on TestFlight. Its log says why: an expired certificate or profile, a refused key,
App Store Connect being down, or a check the app failed. Fix the cause, then use **Re-run failed
jobs** on that Release run. The job builds the same commit with the same version again. If the
upload did reach App Store Connect before the job failed, the rerun finds the build there and
uploads nothing, since Apple refuses a build number it has. Once a newer release is out, skip the
rerun: that release's build goes to TestFlight in its place.

To turn it on:

1. Join the [Apple Developer Program](https://developer.apple.com/programs/enroll/) (the same
   membership as macOS signing's).
2. Register the bundle id `dev.novadeck.app` (Certificates, Identifiers & Profiles → Identifiers →
   App IDs). It needs no capabilities.
3. Create the app in [App Store Connect](https://appstoreconnect.apple.com) (Apps → New App), with
   that bundle id.
4. Create a team API key with the **App Manager** role (Users and Access → Integrations → App Store
   Connect API). Download the `.p8`, which Apple offers only once, and note its key id and the
   issuer id.
5. Run the workspace's `architecture/scripts/ios-signing-setup.sh` with the `.p8`, the key id, the
   issuer id, the team id and a folder for a backup. It makes the certificate's private key on
   your computer and stops twice for you on developer.apple.com. Apple lets only the Account Holder
   or an Admin create a distribution certificate, which the App Manager key can't:
   - it gives you a signing request, which you turn into an **Apple Distribution** certificate
     and download;
   - you make an **App Store Connect** distribution profile for `dev.novadeck.app` with that
     certificate, named exactly `Novadeck App Store`, and download it.

   It then creates the `ios-signing` environment (`main` only, no reviewers) and sets its secrets
   from files and stdin: `IOS_DISTRIBUTION_CERTIFICATE` (the `.p12`, base64),
   `IOS_DISTRIBUTION_CERTIFICATE_PASSWORD`, `IOS_APP_STORE_PROFILE` (the `.mobileprovision`,
   base64), `APP_STORE_CONNECT_KEY` (the `.p8`'s text), `APP_STORE_CONNECT_KEY_ID` and
   `APP_STORE_CONNECT_ISSUER_ID`. It also sets the environment's variable `APPLE_TEAM_ID`. The
   `.p12` and its password go into your backup folder too.

6. Set the repository variable `IOS_RELEASE_TESTFLIGHT` to `true`.
7. Add internal testers in App Store Connect (TestFlight → Internal Testing). They get each
   build once Apple has processed it.

TestFlight builds expire 90 days after upload: a release past 60 days uploads a new one even with
the app unchanged, but with no release in 90 days testers lose the app until the next. Outside testers (External Testing) need the
first build of each version to pass Beta App Review.

The certificate expires a year after it's made, and the profile with it. Before then, run the
script again: it makes a new certificate and profile and replaces the secrets. Delete the old
profile first, so the new one can take its name. Don't revoke the old certificate: let it expire.
Builds already uploaded and installed keep working. Revoking a certificate, by contrast, invalidates
its profile and can mark uploaded builds that haven't gone to review as Invalid Binary
([Apple](https://developer.apple.com/help/account/certificates/certificates-overview)).

The app's Release configuration signs by hand with the profile `Novadeck App Store` and the
`Apple Distribution` identity, so a Release build on your own Mac needs both too. A Debug build
signs automatically, as before. Signing automatically isn't used for releases: on a fresh runner
it makes a new development certificate every time, and its cloud signing needs an Admin key.

**What the job checks before it uploads.** The app is exported to an IPA with the upload's own
options, and `scripts/ios-release/main.ts check` holds it to what a release may ship:

- the id `dev.novadeck.app`, the release's version and build number;
- the entitlements it is signed with, exactly: its id, its team, its Keychain group, and what an
  App Store profile adds (`get-task-allow` false, `beta-reports-active` true), so it is never
  debuggable;
- web view inspection off. Capacitor turns its web view's `isInspectable` on only in a DEBUG
  build, or when the config says so, and the shipped config doesn't. A computer's view never
  turns it on, which `apps/mobile/src/ios.test.ts` holds the sources to.

Every pull request that changes the iOS project archives the same Release build with no signature
(`mobile-ios.yml`) and runs the same checks. An app with no signature holds no entitlements, so
there they are the file the Release configuration names, with the team put in.

**The Keychain group.** The app keeps its install marker in the Keychain (the workspace's
`architecture/mobile-rfc.md`, §3.2). If the group changed, every computer's store would be retired.
So a release names its group in `App/App.entitlements`: the team's prefix, from `APPLE_TEAM_ID`,
and `dev.novadeck.app`. A change of team is a change of group. A Debug or Simulator build has no
entitlements and uses the default group.

**Export compliance.** `Info.plist` sets `ITSAppUsesNonExemptEncryption` to `false`, so no upload
waits on the export question. The app's only encryption is the system's: HTTPS and WebCrypto in
WebKit. Apple: set NO "if it only uses forms of encryption that are exempt", and encryption
"built into the operating system" is typically exempt
([Complying with encryption export regulations](https://developer.apple.com/documentation/security/complying-with-encryption-export-regulations)).
An app whose encryption is limited to the operating system's needs no documentation in App Store
Connect ([Apple](https://developer.apple.com/help/app-store-connect/reference/export-compliance-documentation-for-encryption)).
An app that adds its own cryptography (a library bundled in the shell, say) must answer again.
