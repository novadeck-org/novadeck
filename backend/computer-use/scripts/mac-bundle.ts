import { copyFile, mkdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { computerUseName } from "../index.js"

// Builder signs the executable in Resources as the launcher and the copy in
// Contents/Helpers as a separate application before signing the outer app.
// The build switch only stages files. At run time the signature decides.
export const macBundle = async (dist: string, signed: boolean): Promise<void> => {
  const folder = join(dist, "helpers")
  const bundle = join(folder, "Novadeck Computer Use.app")
  await mkdir(folder, { recursive: true })
  await rm(bundle, { recursive: true, force: true })
  if (!signed) return

  const contents = join(bundle, "Contents")
  const binaries = join(contents, "MacOS")
  await mkdir(binaries, { recursive: true })
  await copyFile(join(dist, computerUseName), join(binaries, computerUseName))
  await writeFile(
    join(contents, "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>dev.mzpk.novadeck.computer-use</string>
  <key>CFBundleName</key><string>Novadeck Computer Use</string>
  <key>CFBundleDisplayName</key><string>Novadeck Computer Use</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleExecutable</key><string>${computerUseName}</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSBackgroundOnly</key><true/>
</dict>
</plist>
`,
  )
}
