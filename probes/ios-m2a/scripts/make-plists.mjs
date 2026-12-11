// Writes one Info.plist per variant in variants.json to build/plists/. A variant is the app-bound
// list: WKAppBoundDomains is a build-time fact, so each list is its own build of the same app.
// `null` leaves the key out altogether.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const variants = JSON.parse(readFileSync(join(root, "variants.json"), "utf8"))
const out = join(root, "build", "plists")
mkdirSync(out, { recursive: true })

const bound = (domains) =>
  domains === null
    ? ""
    : `\t<key>WKAppBoundDomains</key>\n\t<array>\n${domains.map((d) => `\t\t<string>${d}</string>`).join("\n")}\n\t</array>\n`

for (const [name, domains] of Object.entries(variants)) {
  writeFileSync(
    join(out, `${name}.plist`),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>CFBundleDevelopmentRegion</key>
\t<string>en</string>
\t<key>CFBundleExecutable</key>
\t<string>$(EXECUTABLE_NAME)</string>
\t<key>CFBundleIdentifier</key>
\t<string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
\t<key>CFBundleInfoDictionaryVersion</key>
\t<string>6.0</string>
\t<key>CFBundleName</key>
\t<string>$(PRODUCT_NAME)</string>
\t<key>CFBundlePackageType</key>
\t<string>APPL</string>
\t<key>CFBundleShortVersionString</key>
\t<string>0.0.1</string>
\t<key>CFBundleVersion</key>
\t<string>1</string>
\t<key>LSRequiresIPhoneOS</key>
\t<true/>
\t<key>M2AVariant</key>
\t<string>${name}</string>
\t<key>UILaunchScreen</key>
\t<dict/>
\t<key>UIApplicationSceneManifest</key>
\t<dict>
\t\t<key>UIApplicationSupportsMultipleScenes</key>
\t\t<false/>
\t\t<key>UISceneConfigurations</key>
\t\t<dict>
\t\t\t<key>UIWindowSceneSessionRoleApplication</key>
\t\t\t<array>
\t\t\t\t<dict>
\t\t\t\t\t<key>UISceneConfigurationName</key>
\t\t\t\t\t<string>Default</string>
\t\t\t\t\t<key>UISceneDelegateClassName</key>
\t\t\t\t\t<string>$(PRODUCT_MODULE_NAME).SceneDelegate</string>
\t\t\t\t</dict>
\t\t\t</array>
\t\t</dict>
\t</dict>
${bound(domains)}</dict>
</plist>
`,
  )
  console.log(`${name}: ${domains === null ? "no WKAppBoundDomains key" : domains.join(", ")}`)
}
