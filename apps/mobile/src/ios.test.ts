// @vitest-environment node
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"

import { context, describe, expect, it } from "./test"

// What the iOS project's own sources must never hold, read as text: no Mac is needed to see a
// line that gives a computer's page a way into native code, takes a link from outside, or lets
// a computer's store be shared or carried off. The rules are architecture/mobile-rfc.md's (§3,
// §6), with what the iOS probe (M2a) added.

const ios = join(import.meta.dirname, "../ios")
const packageSources = join(ios, "ComputerView/Sources/ComputerView")
const app = join(ios, "App/App")

const filesUnder = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(folder, entry.name)) : [join(folder, entry.name)],
  )

const read = (file: string): string => readFileSync(file, "utf8").replaceAll("\r\n", "\n")
/** A file as the tests name it, with `/` on every system. */
const named = (file: string): string => relative(ios, file).replaceAll("\\", "/")

/**
 * The sources, without their comments: a comment may name what the code may not do. A `/*`
 * inside a string would make this drop code up to the next comment's end, so a test below
 * holds the sources to having none.
 */
const code = (file: string): string =>
  read(file)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")

const swift = (folder: string): string[] =>
  filesUnder(folder).filter((file) => file.endsWith(".swift"))
const computerView = swift(packageSources)
const sources = [...computerView, ...swift(app)]
const inPackage = (name: string): string => join(packageSources, name)
const holding = (text: string | RegExp): string[] =>
  sources
    .filter((file) =>
      typeof text === "string" ? code(file).includes(text) : text.test(code(file)),
    )
    .map(named)
const count = (file: string, text: string): number => code(file).split(text).length - 1

describe("the iOS app's sources", () => {
  it("are there to read", () => {
    expect(sources.map(named)).toContain("ComputerView/Sources/ComputerView/Page.swift")
    expect(sources.map(named)).toContain("App/App/ComputerViewPlugin.swift")
    expect(computerView.length).toBeGreaterThan(8)
  })

  it("installs one replying handler only on the pool view, with live frame and origin checks", () => {
    const page = code(inPackage("Page.swift"))
    const handlers = sources.filter((file) =>
      /WKScriptMessage|userContentController/.test(code(file)),
    )
    expect(handlers.map(named)).toEqual(["ComputerView/Sources/ComputerView/Page.swift"])
    expect(page.match(/\.addScriptMessageHandler\(/g)).toHaveLength(1)
    expect(page).toContain('addScriptMessageHandler(self, contentWorld: .page, name: "novadeck")')
    expect(page).toContain('removeScriptMessageHandler(forName: "novadeck", contentWorld: .page)')
    expect(page).toContain("message.webView === webView")
    expect(page).toContain("main: frame.isMainFrame, sameOrigin: own(frame.securityOrigin)")
    expect(page).toContain("views.isLive(self) && views.navigation.onOrigin(own: origin, url: url)")
  })

  it("runs nothing in a page and reads nothing it keeps", () => {
    const forbidden = [
      "addJavascriptInterface",
      "evaluateJavascript",
      "evaluateJavaScript",
      "callAsyncJavaScript",
      "WKUserScript",
      "addUserScript",
      "WKContentWorld",
      "loadDataWithBaseURL",
      "loadHTMLString",
      "loadSimulatedRequest",
      "loadFileURL",
      "javascript:",
      // Reading what a page keeps or shows.
      "httpCookieStore",
      "fetchDataRecords",
      "removeData(",
      "takeSnapshot",
      "createWebArchiveData",
      "createPDF",
      "interactionState",
      "characterEncodingName",
      "loadFileRequest",
      // Safari's inspector, by its switch or by a name the compiler can't see.
      "isInspectable",
      "developerExtras",
      "setValue(",
      "value(forKey",
      "perform(",
    ]
    const found = sources.flatMap((file) =>
      forbidden
        .filter((each) => code(file).includes(each))
        .map((each) => `${named(file)}: ${each}`),
    )
    expect(found).toEqual([])
  })

  it("hold no comment opener inside a string, which would hide code from these tests", () => {
    for (const file of sources)
      for (const line of read(file).split("\n"))
        expect(/"[^"\n]*\/\*[^"\n]*"/.test(line), `${named(file)}: ${line.trim()}`).toBe(false)
  })

  it("write nothing to the system log, where a link's code could end up, but one fixed line", () => {
    // The one line: that the list's file was damaged. Its words are whole in the source, with
    // nothing put into them. The same words as Android's.
    const said = (file: string): string[] =>
      [...code(file).matchAll(/\bNSLog\(([^\n]*)\)\s*$/gm)].map(([, words]) => words ?? "")
    const logging = sources.filter((file) => code(file).includes("NSLog"))
    expect(logging.map(named)).toEqual(["ComputerView/Sources/ComputerView/ComputerViews.swift"])
    expect(said(logging[0] ?? "")).toEqual([
      '"The list of computers was damaged. The copy from one save before is used."',
      '"The list of computers and its copy were damaged. Starting with no computers."',
    ])
    expect(count(logging[0] ?? "", "NSLog")).toBe(2)
    expect(
      holding(/\bprint\(|debugPrint\(|\bdump\(|os_log|\bLogger\b|OSLog|CAPLog|os_signpost/),
    ).toEqual([])
  })

  it("take no link from outside: no handler for a URL or an activity", () => {
    expect(
      holding(
        /onOpenURL|onContinueUserActivity|openURLContexts|continue userActivity|open url: URL|NSUserActivity|handlesURLScheme|setURLSchemeHandler|connectionOptions|urlContexts|userActivities/,
      ),
    ).toEqual([])
  })

  it("call a method by a name made at run time in one place: the check of a page's policies", () => {
    expect(holding(/NSSelectorFromString|NSClassFromString|#selector\(NSSelector/)).toEqual([
      "ComputerView/Sources/ComputerView/Page.swift",
    ])
    expect(count(inPackage("Page.swift"), "NSSelectorFromString")).toBe(1)
  })

  it("read the clipboard only through the system's own Paste button", () => {
    expect(holding("UIPasteboard")).toEqual([])
    expect(holding("UIPasteControl")).toEqual(["ComputerView/Sources/ComputerView/PasteSlot.swift"])
  })

  it("answer every call the shell can make, each from a method the bridge is told of", () => {
    const plugin = code(join(app, "ComputerViewPlugin.swift"))
    const type = read(join(import.meta.dirname, "computers/plugin.ts")).split(
      "export type ComputerViewPlugin = {",
    )[1]
    const calls = [...(type?.split("\n}")[0] ?? "").matchAll(/^ {2}(\w+)\(/gm)]
      .map((found) => found[1])
      .filter((name) => name !== "addListener")
    expect(calls.length).toBeGreaterThan(8)
    for (const name of calls) {
      expect(plugin, name).toContain(
        `CAPPluginMethod(name: "${name}", returnType: CAPPluginReturnPromise)`,
      )
      expect(plugin, name).toContain(`@objc func ${name}(_ call: CAPPluginCall)`)
    }
  })

  // No call waits on the system's Paste button, so there is none to reject: a tap that ends in
  // nothing would leave the person looking at a list that didn't change.
  it("tell the shell when a pasted link's computer couldn't be kept", () => {
    expect(code(inPackage("ComputerViews.swift"))).toContain(
      "tell(.added((try? add(text)) ?? .failed))",
    )
    expect(code(join(app, "ComputerViewPlugin.swift"))).toContain('return ["outcome": "failed"]')
  })

  // Android's Back key is the shell's while a screen is over the list. iOS has none, and the
  // shell tells every phone, so the call must end well and keep nothing.
  it("take the shell's word that a screen is over the list, and do nothing with it", () => {
    expect(code(join(app, "ComputerViewPlugin.swift"))).toMatch(
      /@objc func overList\(_ call: CAPPluginCall\) \{\s*call\.resolve\(\)\s*\}/,
    )
  })

  context("in ComputerView", () => {
    it("know nothing of Capacitor: a computer's view is plain native code", () => {
      const found = computerView.filter(
        (file) => /capacitor/i.test(code(file)) || /\bCAP[A-Z]/.test(code(file)),
      )
      expect(found.map(named)).toEqual([])
      expect(code(join(ios, "ComputerView/Package.swift"))).not.toMatch(/\.package\(|capacitor/i)
    })

    it("hand a link to another app in one file: a site the page links to, and another relay's link, on a tap", () => {
      expect(
        holding(
          /UIApplication\.shared|openURL|UIActivityViewController|SFSafariViewController|UIDocumentInteractionController|NSExtensionContext/,
        ),
      ).toEqual(["ComputerView/Sources/ComputerView/ComputerViews.swift"])
      expect(count(inPackage("ComputerViews.swift"), "UIApplication.shared.open(")).toBe(2)
      // A scene can open a link too. Whatever is opened anywhere is one of these.
      const opens = sources.flatMap((file) =>
        [...code(file).matchAll(/[\w.?!]*\.open\(/g)].map(([call]) => call),
      )
      expect(opens.toSorted()).toEqual([
        "UIApplication.shared.open(",
        "UIApplication.shared.open(",
        "views.open(",
      ])
    })

    it("put a computer's screen up and take it down at once, waiting on no animation", () => {
      // Only a page's own prompt is presented. A screen presented that way could be asked to
      // leave while still on its way up, which UIKit drops without a word.
      expect(holding(/\.present\(|\.dismiss\(|modalPresentationStyle/)).toEqual([
        "ComputerView/Sources/ComputerView/Page.swift",
      ])
      expect(count(inPackage("Page.swift"), ".present(")).toBe(1)
      expect(code(inPackage("Screen.swift"))).toContain("view.accessibilityViewIsModal = true")
    })

    it("give the camera to the page's own origin alone, whichever frame asks", () => {
      expect(code(inPackage("Page.swift"))).toContain("own(origin), own(frame.securityOrigin)")
    })

    it("load only what the view's own origin makes", () => {
      // One request, made in one place, for a URL built from the row's own origin.
      expect(holding(/URLRequest|\bwebView\.load/)).toEqual([
        "ComputerView/Sources/ComputerView/Page.swift",
      ])
      expect(count(inPackage("Page.swift"), "webView.load(URLRequest(url: url))")).toBe(1)
      expect(count(inPackage("Page.swift"), "URLRequest")).toBe(1)
    })

    it("give each computer a store of its own, and never the app's shared one", () => {
      expect(holding("WKWebsiteDataStore(forIdentifier:")).toEqual([
        "ComputerView/Sources/ComputerView/Page.swift",
      ])
      expect(holding(/WKWebsiteDataStore\.default|\.default\(\)|WKProcessPool/)).toEqual([])
      // A store that keeps nothing is only ever the one that starts WebKit, with nothing loaded.
      expect(holding(".nonPersistent()")).toEqual([
        "ComputerView/Sources/ComputerView/Stores.swift",
      ])
    })

    it("limit a computer's view to the app-bound domains, which is what gives it service workers", () => {
      const page = code(inPackage("Page.swift"))
      expect(page).toContain("configuration.limitsNavigationsToAppBoundDomains = true")
      expect(holding("limitsNavigationsToAppBoundDomains = false")).toEqual([])
    })

    it("make no second view for a page, and show it no preview or menu that hands a link on", () => {
      const page = code(inPackage("Page.swift"))
      expect(page).toContain("webView.allowsLinkPreview = false")
      expect(page).toContain("javaScriptCanOpenWindowsAutomatically = false")
      expect(count(inPackage("Page.swift"), "WKWebView(")).toBe(1)
    })

    it("start WebKit before its stores are listed or removed (M2a: listing first crashes it)", () => {
      const stores = code(inPackage("Stores.swift"))
      for (const call of ["fetchAllDataStoreIdentifiers", "remove(forIdentifier:"]) {
        expect(holding(call)).toEqual(["ComputerView/Sources/ComputerView/Stores.swift"])
        const at = stores.indexOf(call)
        expect(stores.slice(stores.lastIndexOf("func ", at), at), call).toContain("wake()")
      }
    })

    it("keep the install marker on this phone alone, and each store out of backups", () => {
      const marker = code(inPackage("Marker.swift"))
      expect(marker).toContain("kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly")
      expect(holding(/kSecAttrSynchronizable|NSUbiquitous|CloudKit/)).toEqual([])
      expect(code(inPackage("Stores.swift"))).toContain("values.isExcludedFromBackup = true")
    })

    it("check that every policy of a page is really there, before the app shows anything", () => {
      const page = code(inPackage("Page.swift"))
      const listed = [...page.matchAll(/^\s+"(webView[A-Za-z:]*)",$/gm)].map(([, name]) => name)
      expect(listed.length).toBeGreaterThanOrEqual(11)
      // Each name in the list is a method the file declares, by its first two labels.
      for (const selector of listed) {
        const labels = (selector ?? "").split(":").filter(Boolean)
        const second = (labels[1] ?? "").replace(
          /(For|With)?(Navigation|NavigationAction|NavigationResponse|Origin|Configuration|Element)$/,
          "",
        )
        expect(page, selector).toMatch(
          labels.length === 1
            ? new RegExp(`func ${labels[0]}\\(_ webView: WKWebView\\)`)
            : new RegExp(`func webView\\(\\s*_ webView: WKWebView,\\s*${second}`),
        )
      }
      expect(code(inPackage("ComputerViews.swift"))).toContain("precondition(Page.intact")
    })
  })
})

describe("the iOS app's Info.plist", () => {
  const plist = read(join(app, "Info.plist")).replace(/<!--[\s\S]*?-->/g, "")
  const strings = (key: string): string[] => {
    const at = plist.indexOf(`<key>${key}</key>`)
    if (at < 0) return []
    const block = plist.slice(at, plist.indexOf("</array>", at))
    return [...block.matchAll(/<string>([^<]*)<\/string>/g)].map(([, value]) => value ?? "")
  }

  it("binds the app to its own page and the relay, and nothing else", () => {
    expect(strings("WKAppBoundDomains")).toEqual(["localhost", "novadeck.link"])
  })

  it("takes no link from outside: no URL scheme, no document type, no shared-in content", () => {
    expect(plist).not.toMatch(
      /CFBundleURLTypes|CFBundleURLSchemes|CFBundleDocumentTypes|LSApplicationQueriesSchemes|NSUserActivityTypes|UTExportedTypeDeclarations|UIApplicationShortcutItems/,
    )
    // No associated domains either: the app's one entitlement is its Keychain group.
    expect(
      filesUnder(join(ios, "App"))
        .filter((each) => each.endsWith(".entitlements"))
        .map(named),
    ).toEqual(["App/App/App.entitlements"])
  })

  // The install marker lives in the app's Keychain group, and a change of group reads as "no
  // marker", which retires every computer's store (mobile-rfc §3.2). So a release names the group
  // itself, the signing team's prefix and the app's id, rather than taking the default its
  // signature would give. The team comes in at build time (DEVELOPMENT_TEAM, from the release's
  // APPLE_TEAM_ID); a Debug or Simulator build has no entitlements and keeps the default.
  it("pins a release's Keychain group to its team and the app's id, and holds nothing else", () => {
    const entitlements = read(join(app, "App.entitlements")).replace(/<!--[\s\S]*?-->/g, "")
    expect([...entitlements.matchAll(/<key>([^<]*)<\/key>/g)].map(([, key]) => key)).toEqual([
      "keychain-access-groups",
    ])
    expect(
      [...entitlements.matchAll(/<string>([^<]*)<\/string>/g)].map(([, value]) => value),
    ).toEqual(["$(DEVELOPMENT_TEAM).dev.novadeck.app"])
    const project = read(join(ios, "App/App.xcodeproj/project.pbxproj"))
    const files = [...project.matchAll(/CODE_SIGN_ENTITLEMENTS = ([^;]+);/g)].map(
      ([, file]) => file,
    )
    expect(files).toEqual(["App/App.entitlements"])
    const release = project.slice(project.indexOf("504EC3181FED79650016851F /* Release */ = {"))
    expect(release.slice(0, release.indexOf("name = Release;"))).toContain(
      "CODE_SIGN_ENTITLEMENTS = App/App.entitlements;",
    )
  })

  // A release signs by hand, with the certificate and profile the release lane installs
  // (dev-docs/release-signing.md, "The iPhone app"): signing automatically on a fresh runner
  // makes a new development certificate every time. In the project rather than on xcodebuild's
  // command line, which would give the profile to Capacitor's package targets too. A Debug
  // build keeps signing automatically.
  it("signs a release by hand with the App Store profile, and a Debug build automatically", () => {
    const project = read(join(ios, "App/App.xcodeproj/project.pbxproj"))
    const settings = (id: string, name: string): string => {
      const block = project.slice(project.indexOf(`${id} /* ${name} */ = {`))
      return block.slice(0, block.indexOf(`name = ${name};`))
    }
    const release = settings("504EC3181FED79650016851F", "Release")
    expect(release).toContain("CODE_SIGN_STYLE = Manual;")
    expect(release).toContain('"CODE_SIGN_IDENTITY[sdk=iphoneos*]" = "Apple Distribution";')
    expect(release).toContain(
      '"PROVISIONING_PROFILE_SPECIFIER[sdk=iphoneos*]" = "Novadeck App Store";',
    )
    expect(release).not.toMatch(/DEVELOPMENT_TEAM/)
    const debug = settings("504EC3171FED79650016851F", "Debug")
    expect(debug).toContain("CODE_SIGN_STYLE = Automatic;")
    expect(debug).not.toMatch(/PROVISIONING_PROFILE|CODE_SIGN_ENTITLEMENTS/)
  })

  // Apple's rule: NO when the app uses no encryption but what is exempt, which the system's own
  // HTTPS is. The app's shell and its computers' pages reach the network through WebKit, with
  // the system's TLS and WebCrypto, and the app ships no encryption of its own.
  // https://developer.apple.com/documentation/security/complying-with-encryption-export-regulations
  it("declares no encryption but the system's own, so no upload waits on the export question", () => {
    expect(plist).toMatch(/<key>ITSAppUsesNonExemptEncryption<\/key>\s*<false\/>/)
  })

  it("loads nothing unencrypted: no exception to App Transport Security", () => {
    expect(plist).not.toMatch(/NSAppTransportSecurity|NSAllowsArbitraryLoads|NSExceptionDomains/)
  })

  it("asks for the camera and the microphone, and nothing else", () => {
    const asked = [...plist.matchAll(/<key>(NS[A-Za-z]+UsageDescription)<\/key>/g)]
    expect(asked.map(([, key]) => key).toSorted()).toEqual([
      "NSCameraUsageDescription",
      "NSMicrophoneUsageDescription",
    ])
    expect(plist).not.toMatch(
      /UIBackgroundModes|UIFileSharingEnabled|LSSupportsOpeningDocumentsInPlace/,
    )
  })
})

describe("the iOS project", () => {
  const project = read(join(ios, "App/App.xcodeproj/project.pbxproj"))

  it("builds for iOS 17, the first with a store per computer", () => {
    const targets = [...project.matchAll(/IPHONEOS_DEPLOYMENT_TARGET = ([0-9.]+);/g)]
    expect(targets.map(([, version]) => version)).toEqual(["17.0", "17.0", "17.0", "17.0"])
    expect(read(join(ios, "ComputerView/Package.swift"))).toContain(".iOS(.v17)")
  })

  it("holds every Swift file of the app", () => {
    for (const file of swift(app))
      expect(project, named(file)).toContain(`path = ${relative(app, file)};`)
  })

  it("commits nothing a sync writes", () => {
    const ignored = read(join(ios, ".gitignore"))
    for (const each of [
      "App/App/public",
      "App/App/capacitor.config.json",
      "App/App/config.xml",
      "App/CapApp-SPM/symlinks",
    ])
      expect(ignored.split("\n"), each).toContain(each)
  })
})

describe("the iOS app's icon", () => {
  const assets = join(app, "Assets.xcassets")
  const set = join(assets, "AppIcon.appiconset")

  it("is one 1024 px square with no transparency, which iOS masks itself", () => {
    const contents = JSON.parse(read(join(set, "Contents.json"))) as {
      images: { filename: string; size: string }[]
    }
    expect(contents.images.map(({ filename, size }) => [filename, size])).toEqual([
      ["AppIcon-1024.png", "1024x1024"],
    ])
    expect(readdirSync(set).toSorted()).toEqual(["AppIcon-1024.png", "Contents.json"])
    const png = readFileSync(join(set, "AppIcon-1024.png"))
    expect(png.subarray(1, 4).toString("latin1")).toBe("PNG")
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1024, 1024])
    // Colour type 2 is RGB with no alpha channel: the App Store refuses an icon with one.
    expect(png.readUInt8(25)).toBe(2)
  })

  it("leaves nothing of the template's splash: the app starts on the icon's tile colour", () => {
    expect(readdirSync(assets).toSorted()).toEqual(["AppIcon.appiconset", "Contents.json"])
    const launch = read(join(app, "Base.lproj/LaunchScreen.storyboard"))
    expect(launch).not.toMatch(/<image|Splash/)
    // #1d1f23, as the storyboard writes a colour.
    const parts =
      /<color key="backgroundColor" red="([\d.]+)" green="([\d.]+)" blue="([\d.]+)" alpha="1"/.exec(
        launch,
      )
    expect(parts?.slice(1).map((part) => Math.round(Number(part) * 255))).toEqual([
      0x1d, 0x1f, 0x23,
    ])
  })
})

describe("the iOS app's words and colours", () => {
  const css = read(join(import.meta.dirname, "shell/shell.css"))
  const tokens = (block: string): Record<string, string> =>
    Object.fromEntries(
      [...block.matchAll(/--color-([a-z-]+):\s*(#[0-9a-f]{6});/g)].map(([, name, value]) => [
        name,
        value,
      ]),
    )
  const dark = css.indexOf("@media (prefers-color-scheme: dark)")

  it("are the shell's colours, light and dark", () => {
    const colours = code(inPackage("Colours.swift"))
    const native = [
      ...colours.matchAll(
        /static let ([A-Za-z]+) = dynamic\(light: 0x([0-9a-f]{6}), dark: 0x([0-9a-f]{6})\)/g,
      ),
    ]
    const light = tokens(css.slice(0, dark))
    const night = tokens(css.slice(dark))
    const token: Record<string, string> = {
      paper: "paper",
      ink: "ink",
      muted: "muted",
      strong: "strong",
      onStrong: "on-strong",
    }
    expect(native.map(([, name]) => name).toSorted()).toEqual(Object.keys(token).toSorted())
    for (const [, name, day, nightly] of native) {
      expect(`#${day}`, name).toBe(light[token[name ?? ""] ?? ""])
      expect(`#${nightly}`, name).toBe(night[token[name ?? ""] ?? ""])
    }
  })

  it("are the words Android shows around a computer's page", () => {
    const strings = join(ios, "../android/app/src/main/res/values/strings.xml")
    if (!existsSync(strings)) throw new Error("The Android strings moved")
    const android = Object.fromEntries(
      [...read(strings).matchAll(/<string name="([a-z_]+)">([^<]*)</g)].map(([, name, text]) => [
        name,
        (text ?? "").replaceAll("\\'", "'").replaceAll("%1$s", "\\(name)"),
      ]),
    )
    const words = code(inPackage("Words.swift"))
    for (const name of [
      "wants_camera",
      "wants_microphone",
      "wants_camera_and_microphone",
      "allow",
      "dont_allow",
    ])
      expect(words, name).toContain(`"${android[name]}"`)
  })
})
