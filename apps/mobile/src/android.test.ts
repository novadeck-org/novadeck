// @vitest-environment node
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"

import { context, describe, expect, it } from "./test"

// What the Android project's own sources must never hold, read as text: no phone is needed to
// see a line that gives a computer's page a way into native code, takes a link from outside, or
// lets a backup carry a computer's store. The rules are architecture/mobile-rfc.md's (§3, §6).

const android = join(import.meta.dirname, "../android/app/src")
const main = join(android, "main")

const filesUnder = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(folder, entry.name)) : [join(folder, entry.name)],
  )

const read = (file: string): string => readFileSync(file, "utf8")
/** A file as the tests name it, with `/` on every system. */
const named = (file: string): string => relative(android, file).replaceAll("\\", "/")

/**
 * The sources, without their comments: a comment may name what the code may not do. A `/*`
 * inside a string would make this drop code up to the next comment's end, so a test below
 * holds the sources to having none.
 */
const code = (file: string): string =>
  read(file)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")

const sources = filesUnder(join(main, "java")).filter((file) => /\.(kt|java)$/.test(file))
const computerView = sources.filter((file) => named(file).includes("/computerview/"))
const resource = (name: string, variant = "main"): string =>
  read(join(android, variant, "res", name)).replace(/<!--[\s\S]*?-->/g, "")

describe("the Android app's sources", () => {
  it("are there to read", () => {
    expect(sources.map(named)).toContain("main/java/dev/novadeck/app/computerview/Page.kt")
    expect(computerView.length).toBeGreaterThan(5)
  })

  it("allows only the fixed pool listener, with the live origin and main frame checked", () => {
    const page = join(main, "java/dev/novadeck/app/computerview/Page.kt")
    const listeners = sources.flatMap((file) => code(file).match(/addWebMessageListener\(/g) ?? [])
    expect(listeners).toHaveLength(1)
    expect(code(page)).toContain(
      'WebViewCompat.addWebMessageListener(webView, "novadeck", setOf(origin))',
    )
    expect(code(page)).toContain("text, main, views.navigation.onOrigin(origin, source.toString())")
    expect(code(page)).toContain("views.isLive(this) && views.navigation.onOrigin(origin, url)")
  })

  it("gives the keyboard's images only to a document on the live origin that asked", () => {
    const page = code(join(main, "java/dev/novadeck/app/computerview/Page.kt")).replace(/\s+/g, " ")
    expect(page).toContain(
      "val mayTake = main && !signingOut && views.isLive(this) && views.navigation.onOrigin(origin, source.toString())",
    )
    expect(page).toContain("if (mayTake) { images = reply")
    expect(page).toContain("takes = { !closed && images != null }")
    expect(page).toMatch(/override fun onPageStarted\([^)]*\) \{ images = null/)
    const view = code(join(main, "java/dev/novadeck/app/computerview/PageView.kt"))
    expect(view).toContain(
      "if (!handedOver(content.contentUri.scheme, content.contentUri.authority, context.packageName)) return false",
    )
    expect(view).not.toContain("ClipboardManager")
  })

  it("takes the keyboard's height once, though Capacitor passes on what it already padded", () => {
    const views = code(join(main, "java/dev/novadeck/app/computerview/ComputerViews.kt"))
    expect(views).toContain("val taken = activity.window.decorView.paddingBottom")
    expect(views).toContain("maxOf(bars.bottom, keyboard.bottom) - taken")
  })

  it("answers refused requests without waiting for a WebView action", () => {
    const page = code(join(main, "java/dev/novadeck/app/computerview/Page.kt"))
    const request = page.slice(
      page.indexOf("val request = channel.request("),
      page.indexOf("view.post {"),
    )
    expect(request.trim()).toMatch(/\) \?: return@addWebMessageListener respond\("1 refused"\)$/)
    expect(page).toMatch(
      /fun respond\(answer: String\)\s*\{\s*try\s*\{\s*reply\.postMessage\(answer\)/,
    )
  })

  it("ends only the current sign-out on WebView failure and schedules its 30 second timeout", () => {
    const views = code(join(main, "java/dev/novadeck/app/computerview/ComputerViews.kt")).replace(
      /\s+/g,
      " ",
    )
    expect(views).toContain(
      'show(row, "/?signOut") check(checkNotNull(page).webView.postDelayed({ timeout() }, 30_000))',
    )
    expect(views.slice(views.indexOf("fun ended("))).toContain(
      'if (from !== page) return@post if (from.signingOut) { actions.complete("1 unconfirmed") return@post',
    )
  })

  it("never injects script into a page or gives it a generic bridge", () => {
    const forbidden = [
      "addJavascriptInterface",
      "evaluateJavascript",
      "evaluateJavaScript",
      "loadDataWithBaseURL",
      "loadData(",
      "addDocumentStartJavaScript",
      "createWebMessageChannel",
      "postWebMessage",
      "WKUserScript",
      "javascript:",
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

  it("keep a page's console out of the system log, where WebView would write it", () => {
    // M1: a page's `console.log(location.href)` reaches Logcat unless the app takes the message.
    const page = code(join(main, "java/dev/novadeck/app/computerview/Page.kt"))
    expect(page).toMatch(/override fun onConsoleMessage\(message: ConsoleMessage\): Boolean = true/)
    expect(page.match(/onConsoleMessage/g)).toHaveLength(1)
  })

  it("write nothing to the system log, where a link's code could end up, but one fixed line", () => {
    // The one line: that the list's file was damaged. Its words are whole in the source, with
    // nothing put into them.
    const said = (file: string): string[] =>
      [...code(file).matchAll(/\bLog\.[a-z]+\(/g)].map(([call]) => call)
    const logging = sources.filter((file) => said(file).length > 0)
    expect(logging.map(named)).toEqual(["main/java/dev/novadeck/app/computerview/ComputerViews.kt"])
    // And by no other name or road: the log is imported once, as itself.
    const imports = sources.flatMap((file) =>
      [...code(file).matchAll(/^import android\.util\.Log\b.*$/gm)].map(
        ([line]) => `${named(file)}: ${line}`,
      ),
    )
    expect(imports).toEqual([
      "main/java/dev/novadeck/app/computerview/ComputerViews.kt: import android.util.Log",
    ])
    for (const file of sources)
      expect(code(file), named(file)).not.toMatch(
        /android\.util\.Log\.|\bprintln\(|System\.(out|err)|printStackTrace|Timber/,
      )
    const views = code(logging[0] ?? "")
    expect(said(logging[0] ?? "")).toEqual(["Log.w("])
    const call = views.slice(views.indexOf("Log.w("), views.indexOf("},", views.indexOf("Log.w(")))
    const words = [...call.matchAll(/"([^"]*)"/g)].map(([, text]) => text)
    expect(words).toEqual([
      "Novadeck",
      "The list of computers was damaged. The copy from one save before is used.",
      "The list of computers and its copy were damaged. Starting with no computers.",
    ])
    expect(call).not.toMatch(/\$|\+ |format\(|toString|\bit\b/)
    const other = sources.filter((file) =>
      /println\(|printStackTrace|Logger\.|System\.(out|err)|Timber/.test(code(file)),
    )
    expect(other.map(named)).toEqual([])
  })

  context("in computerview", () => {
    it("know nothing of Capacitor: a computer's view is plain native code", () => {
      const found = computerView.filter((file) => /getcapacitor|capacitor/i.test(code(file)))
      expect(found.map(named)).toEqual([])
    })

    it("hand a link to another app in one place: a site the page links to, on a tap", () => {
      const found = sources.filter((file) => code(file).includes("ACTION_VIEW"))
      expect(found.map(named)).toEqual(["main/java/dev/novadeck/app/computerview/Page.kt"])
    })

    it("load only what the view's own origin makes", () => {
      const found = sources.filter((file) => code(file).includes("loadUrl("))
      expect(found.map(named)).toEqual(["main/java/dev/novadeck/app/computerview/Page.kt"])
    })
  })
})

describe("the Android app's scanner", () => {
  const scanner = computerView.filter((file) => /\/(Scanner|QrReader)\.kt$/.test(named(file)))
  const views = code(join(main, "java/dev/novadeck/app/computerview/ComputerViews.kt"))

  it("is there to read", () => {
    expect(scanner.map(named).toSorted()).toEqual([
      "main/java/dev/novadeck/app/computerview/QrReader.kt",
      "main/java/dev/novadeck/app/computerview/Scanner.kt",
    ])
  })

  it("reads QR codes and no other kind", () => {
    const all = scanner.map(code).join("\n")
    expect(all).toContain("QRCodeReader()")
    expect(all).not.toMatch(/MultiFormatReader|oned\.|datamatrix|pdf417|aztec|maxicode/i)
    // Every part of the library the app names, so another reader can't come in wrapped.
    const zxing = sources.flatMap((file) =>
      [...code(file).matchAll(/com\.google\.zxing\.[\w.]+/g)].map(([name]) => name),
    )
    expect(zxing.toSorted()).toEqual([
      "com.google.zxing.BinaryBitmap",
      "com.google.zxing.DecodeHintType",
      "com.google.zxing.LuminanceSource",
      "com.google.zxing.PlanarYUVLuminanceSource",
      "com.google.zxing.ReaderException",
      "com.google.zxing.common.HybridBinarizer",
      "com.google.zxing.qrcode.QRCodeReader",
    ])
  })

  it("keeps no picture: frames are looked at and dropped", () => {
    // ZXing's own name for the bits it reads is the one "bitmap" here.
    for (const file of scanner)
      expect(code(file).replaceAll("BinaryBitmap", ""), named(file)).not.toMatch(
        /ImageCapture|VideoCapture|Recorder|bitmap|YuvImage|compress|\bFile\(|Files\.|OutputStream|writeBytes|writeText|openFileOutput|MediaStore/i,
      )
    expect(views).not.toMatch(/bitmap|YuvImage|ImageCapture|VideoCapture|MediaStore/i)
  })

  // The camera's picture may show the code. Android keeps a picture of an app for its recent
  // apps, and a screenshot or a recording would hold it too.
  it("keeps the camera's picture out of screenshots and the recent apps", () => {
    expect(views).toMatch(
      /scanner = made\s+activity\.window\.addFlags\(WindowManager\.LayoutParams\.FLAG_SECURE\)/,
    )
  })

  it("ends when the app goes out of sight, so the camera never starts again by itself", () => {
    const plugin = code(join(main, "java/dev/novadeck/app/ComputerViewPlugin.kt"))
    expect(plugin).toMatch(/override fun handleOnStop\(\) \{\s*views\?\.covered\(\)/)
    expect(views).toMatch(/fun covered\(\) \{\s*away = true\s*scanner\?\.cancel\(\)/)
  })

  it("hands what a code says to the same check a pasted text gets, and nowhere else", () => {
    expect(views.match(/scanned\.text/g)).toHaveLength(1)
    expect(views).toMatch(/is Scanned\.Text -> try \{\s*add\(scanned\.text\)/)
  })

  it("needs no Google Play services", () => {
    const gradle = [
      read(join(android, "../build.gradle")),
      read(join(android, "../../build.gradle")),
    ]
    for (const file of gradle) expect(file).not.toMatch(/com\.google\.android\.gms|mlkit|firebase/i)
    expect(gradle[0]).toContain('implementation "com.google.zxing:core:$zxingVersion"')
  })
})

describe("the phone's Back in the shell", () => {
  const plugin = code(join(main, "java/dev/novadeck/app/ComputerViewPlugin.kt"))

  // On the list Back must be the phone's own, and a shell that doesn't answer must not hold
  // the person in the app: the callback is off until the shell says a screen is over the
  // list, and off again as soon as it has passed one Back on.
  it("is the phone's own unless the shell says otherwise, and after each Back it passes on", () => {
    expect(plugin).toMatch(/shellBack = object : OnBackPressedCallback\(false\)/)
    expect(plugin).toMatch(
      /handleOnBackPressed\(\) \{\s*isEnabled = false\s*notifyListeners\("back", JSObject\(\)\)\s*\}/,
    )
    expect(plugin.match(/shellBack\.isEnabled = /g)).toHaveLength(1)
    expect(plugin).toContain("shellBack.isEnabled = over")
  })

  it("never moves the shell's page through its history", () => {
    expect(plugin).not.toMatch(/goBack|canGoBack|goForward/)
  })
})

describe("the Android app's manifest", () => {
  const manifest = read(join(main, "AndroidManifest.xml")).replace(/<!--[\s\S]*?-->/g, "")

  it("takes no link from outside: the launcher's is its only intent filter", () => {
    expect(manifest.match(/<intent-filter/g)).toHaveLength(1)
    expect(manifest).toContain("android.intent.action.MAIN")
    expect(manifest).not.toMatch(/android\.intent\.action\.VIEW|<data\s|android:scheme|autoVerify/)
    expect(manifest).not.toMatch(/<provider|<service|<receiver/)
  })

  // A debuggable app's web views can be read from a computer over USB, a computer's page included
  // (M4). Only a debug build is one: nothing here says so itself.
  it("is debuggable in a debug build only", () => {
    expect(manifest).not.toMatch(/android:debuggable/)
    expect(read(join(android, "..", "build.gradle"))).not.toMatch(/debuggable/)
    const found = sources.filter((file) => code(file).includes("setWebContentsDebuggingEnabled"))
    expect(found.map(named)).toEqual([])
  })

  it("names the backup rules for old and new Android", () => {
    expect(manifest).toContain('android:dataExtractionRules="@xml/data_extraction_rules"')
    expect(manifest).toContain('android:fullBackupContent="@xml/full_backup_content"')
  })

  const permissions = (xml: string): string[] =>
    [...xml.matchAll(/<uses-permission\b[^>]*>/g)]
      .filter(([tag]) => !tag.includes('tools:node="remove"'))
      .map(([tag]) => /android:name="([^"]+)"/.exec(tag)?.[1] ?? tag)
      .toSorted()
  const asked = [
    "android.permission.CAMERA",
    "android.permission.INTERNET",
    "android.permission.MODIFY_AUDIO_SETTINGS",
    "android.permission.RECORD_AUDIO",
  ]

  it("asks for the network, the camera and the microphone, and nothing else", () => {
    expect(permissions(manifest)).toEqual(asked)
  })

  it("takes out the one permission a library asks for on its own", () => {
    expect(manifest.match(/<uses-permission\b[^>]*tools:node="remove"[^>]*>/g)).toEqual([
      '<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" tools:node="remove" />',
    ])
  })

  // The manifest of the app as built, with every library's folded in. It's there after a
  // Gradle build, which the Mobile workflow (a debug build) and the Release workflow's Android
  // job (a release build) run before this, saying so.
  const variant = process.env.NOVADECK_ANDROID_BUILT === "release" ? "Release" : "Debug"
  const built = join(
    android,
    `../build/intermediates/merged_manifests/${variant.toLowerCase()}/process${variant}Manifest/AndroidManifest.xml`,
  )
  const expected = ["1", "release"].includes(process.env.NOVADECK_ANDROID_BUILT ?? "")

  it.runIf(expected || existsSync(built))(
    "asks for no more once built: no library adds a permission",
    () => {
      expect(permissions(read(built))).toEqual(
        [
          ...asked,
          // AndroidX's own, for the app's receivers alone: no other app can hold it.
          "dev.novadeck.app.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION",
        ].toSorted(),
      )
    },
  )
})

describe("a backup of the Android app", () => {
  const excluded = (block: string): string[] =>
    [...block.matchAll(/<exclude domain="([a-z]+)" path="([^"]+)"/g)].map(
      ([, domain, path]) => `${domain}:${path}`,
    )
  // Web view data, which holds every computer's store, and the shared preferences, where
  // WebView notes which stores it opened (M1).
  const needed = ["root:app_webview", "file:webview", "sharedpref:."]

  it("leaves out every computer's store, to the cloud and to a new phone", () => {
    const rules = resource("xml/data_extraction_rules.xml")
    for (const section of ["cloud-backup", "device-transfer"]) {
      const block = rules.slice(rules.indexOf(`<${section}>`), rules.indexOf(`</${section}>`))
      expect(excluded(block), section).toEqual(expect.arrayContaining(needed))
    }
  })

  it("does on Android 11 and older too", () => {
    expect(excluded(resource("xml/full_backup_content.xml"))).toEqual(
      expect.arrayContaining(needed),
    )
  })

  it("includes nothing by name, so nothing new is carried by mistake", () => {
    for (const file of ["xml/data_extraction_rules.xml", "xml/full_backup_content.xml"])
      expect(resource(file)).not.toContain("<include")
  })
})

describe("what the Android app loads", () => {
  it("never travels unencrypted, in the build people get", () => {
    const config = resource("xml/network_security_config.xml")
    expect(config).toContain('<base-config cleartextTrafficPermitted="false"')
    expect(config).not.toContain('cleartextTrafficPermitted="true"')
    expect(config).not.toContain("<domain")
  })

  it("may reach a relay on the developer's machine in a debug build, and only there", () => {
    const config = resource("xml/network_security_config.xml", "debug")
    expect([...config.matchAll(/<domain\s[^>]*>([^<]+)</g)].map(([, host]) => host)).toEqual([
      "localhost",
    ])
  })
})

describe("the strip around a computer's page", () => {
  const css = read(join(import.meta.dirname, "shell/shell.css"))
  const tokens = (block: string): Record<string, string> =>
    Object.fromEntries(
      [...block.matchAll(/--color-([a-z-]+):\s*(#[0-9a-f]{6});/g)].map(([, name, value]) => [
        name,
        value,
      ]),
    )
  const dark = css.indexOf("@media (prefers-color-scheme: dark)")
  const colours = (file: string): Record<string, string> =>
    Object.fromEntries(
      [...resource(file).matchAll(/<color name="([a-z]+)">(#[0-9a-f]{6})</g)].map(
        ([, name, value]) => [name, value],
      ),
    )

  it("is in the shell's colours, light and dark", () => {
    const light = tokens(css.slice(0, dark))
    const night = tokens(css.slice(dark))
    const pick = ({
      paper,
      ink,
      muted,
    }: Record<string, string>): Record<string, string | undefined> => ({
      paper,
      ink,
      muted,
    })
    expect(colours("values/colors.xml")).toEqual(pick(light))
    expect(colours("values-night/colors.xml")).toEqual(pick(night))
  })
})
