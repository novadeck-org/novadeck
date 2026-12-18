import { realpath, stat } from "node:fs/promises"
import { isAbsolute, sep } from "node:path"

import type { IpcMain, IpcMainInvokeEvent } from "electron"

import { openInFileManagerChannel } from "../bridge.js"

// Paths go only to Electron's file manager operations, never to a shell command.
const validPath = (path: unknown): path is string =>
  typeof path === "string" &&
  path.length > 0 &&
  path.length <= 32_767 &&
  // eslint-disable-next-line no-control-regex -- Control characters are what it rejects.
  !/[\u0000-\u001f\u007f]/.test(path) &&
  isAbsolute(path) &&
  !/^\\\\[?.]\\/.test(path)

// Finder treats these directories as packages that their default application may execute.
const macPackage = (path: string): boolean =>
  /\.(app|workflow|prefpane|plugin|bundle|framework|kext|qlgenerator|saver|mdimporter|scptd)\/?$/i.test(
    path,
  )

export const registerFileManagerIpc = <Window>(
  ipc: Pick<IpcMain, "handle">,
  {
    window,
    open,
    reveal,
    failed,
    platform = process.platform,
  }: {
    readonly window: (event: IpcMainInvokeEvent) => Window | undefined
    readonly open: (path: string) => Promise<string>
    readonly reveal: (path: string) => void
    readonly failed: (window: Window) => Promise<unknown>
    readonly platform?: NodeJS.Platform
  },
): void => {
  ipc.handle(openInFileManagerChannel, async (event, path: unknown, kind: unknown) => {
    const own = window(event)
    if (own === undefined || !validPath(path) || (kind !== "file" && kind !== "folder"))
      return false
    const failure = async (): Promise<false> => {
      try {
        await failed(own)
      } catch {
        // A window that closed before the dialog could open still answers the request.
      }
      return false
    }
    try {
      // Check what exists now, including a symlink's destination. A folder replaced by a file
      // since its listing must never launch that file's application.
      const actual = await realpath(path)
      const info = await stat(actual)
      if (kind === "file") {
        if (!info.isFile()) return failure()
        reveal(path)
        return true
      }
      if (!info.isDirectory()) return failure()
      if (platform === "darwin" && (macPackage(path) || macPackage(actual))) {
        reveal(path)
        return true
      }
      const directory = actual.endsWith(sep) ? actual : `${actual}${sep}`
      return (await open(directory)) === "" ? true : failure()
    } catch {
      return failure()
    }
  })
}
