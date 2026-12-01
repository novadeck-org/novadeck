import { EventEmitter } from "node:events"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import type { UpdateChannel, UpdateOffer } from "@novadeck/protocol/bridge"
import type { IpcMainEvent } from "electron"
import { afterEach, beforeEach, vi } from "vitest"

import {
  allowUpdatesChannel,
  restartToUpdateChannel,
  openUpdatePageChannel,
  setUpdateChannelChannel,
  updateChannelChannel,
  updateOfferChannel,
  updateRequestChannel,
} from "../../bridge.js"
import { context, describe, expect, it } from "../../test"
import type { LaunchFacts } from "./copy-facts"
import {
  checkForUpdates,
  checkHeaders,
  checkIntervalMs,
  developerIdSigned,
  feedUrl,
  experimentalTrustMs,
  firstCheckMs,
  retryCheckMs,
  installOnlyOnOrderlyQuit,
  keepUpdateOnQuit,
  portableOf,
  quitWithoutInstalling,
  registerUpdateIpc,
  switchCheckMs,
  trackOffer,
  updatePlan,
  type CheckFacts,
  type Updater,
  type UpdateBuild,
  type UpdateMode,
} from "./updater"

const build = (overrides: Partial<UpdateBuild> = {}): UpdateBuild => ({
  packaged: true,
  version: "0.4.2",
  platform: "linux",
  execPath: "/opt/novadeck/novadeck",
  env: {},
  signed: false,
  inApplications: false,
  appImageWritable: true,
  appImageInstalled: true,
  windowsInstalled: true,
  bundleSwap: undefined,
  ...overrides,
})

const appImage = {
  env: {
    APPIMAGE: "/home/me/novadeck.AppImage",
    APPDIR: "/tmp/.mount_novadeAbC",
  },
  execPath: "/tmp/.mount_novadeAbC/novadeck",
}

describe("how a build updates", () => {
  it("never looks in a development run or in a build that carries version 0.0.0", () => {
    expect(updatePlan(build({ packaged: false, platform: "win32" }))).toBeUndefined()
    for (const platform of ["linux", "win32", "darwin"] as const)
      expect(
        updatePlan(build({ version: "0.0.0", platform, signed: true, ...appImage })),
      ).toBeUndefined()
  })

  it("never looks when the launch turns updates off", () => {
    expect(
      updatePlan(build({ platform: "win32", env: { NOVADECK_UPDATES: "off" } })),
    ).toBeUndefined()
    expect(
      updatePlan(
        build({
          ...appImage,
          env: { ...appImage.env, NOVADECK_UPDATES: "off" },
        }),
      ),
    ).toBeUndefined()
  })

  it("never looks on a platform without an installer", () => {
    expect(updatePlan(build({ platform: "freebsd" }))).toBeUndefined()
  })

  context("on Linux", () => {
    it("installs an installed AppImage that can replace its own file", () => {
      expect(updatePlan(build(appImage))).toEqual({
        kind: "appimage",
        mode: "install",
        allow: false,
      })
    })

    it("only tells of updates when the folder of an installed AppImage cannot be written to", () => {
      expect(updatePlan(build({ ...appImage, appImageWritable: false }))).toEqual({
        kind: "appimage",
        mode: "tell",
        allow: false,
      })
    })

    it("only tells of updates when the AppImage is portable, even in a folder it can write to", () => {
      expect(updatePlan(build({ ...appImage, appImageInstalled: false }))).toEqual({
        kind: "appimage",
        mode: "tell",
        allow: false,
      })
    })

    it("does not look in a build that is not an AppImage, such as a distribution's package", () => {
      expect(updatePlan(build())).toBeUndefined()
      // A folder that merely shares the mount's name as a prefix is not inside it.
      for (const execPath of ["/tmp/.mount_novadeAbCd/novadeck", "/tmp/.mount_novadeAbC"])
        expect(updatePlan(build({ ...appImage, execPath }))).toBeUndefined()
      // A shell started inside an AppImage inherits its variables, but runs another build.
      expect(updatePlan(build({ ...appImage, execPath: "/opt/novadeck/novadeck" }))).toBeUndefined()
    })

    it("does not take a build for an AppImage without both variables", () => {
      expect(updatePlan(build({ ...appImage, env: { APPIMAGE: "/x.AppImage" } }))).toBeUndefined()
      expect(
        updatePlan(build({ ...appImage, env: { APPDIR: "/tmp/.mount_novadeAbC" } })),
      ).toBeUndefined()
    })
  })

  context("on Windows", () => {
    it("installs", () => {
      expect(updatePlan(build({ platform: "win32" }))).toEqual({
        kind: "nsis",
        mode: "install",
        allow: false,
      })
    })

    it("only tells for a copy the installer did not make, and never installs", () => {
      const zip = build({ platform: "win32", windowsInstalled: false })
      expect(updatePlan(zip)).toEqual({
        kind: "nsis",
        mode: "tell",
        allow: false,
      })
      expect(updatePlan({ ...zip, signed: true })?.mode).toBe("tell")
    })

    it("is not portable when the installer made the copy, and still installs", () => {
      expect(updatePlan(build({ platform: "win32", windowsInstalled: true }))).toEqual({
        kind: "nsis",
        mode: "install",
        allow: false,
      })
    })

    it("does not look for updates from a ZIP copy that looks for none", () => {
      const zip = { platform: "win32", windowsInstalled: false } as const
      expect(updatePlan(build({ ...zip, version: "0.0.0" }))).toBeUndefined()
      expect(updatePlan(build({ ...zip, env: { NOVADECK_UPDATES: "off" } }))).toBeUndefined()
      expect(updatePlan(build({ ...zip, packaged: false }))).toBeUndefined()
    })
  })

  context("on macOS", () => {
    const installed = { platform: "darwin", inApplications: true } as const

    it("installs when the app is Developer ID signed and its bundle can be replaced", () => {
      for (const bundleSwap of ["whole", "contents"] as const)
        expect(updatePlan(build({ ...installed, signed: true, bundleSwap }))).toEqual({
          kind: "mac",
          mode: "install",
          allow: false,
        })
    })

    it("only tells when its bundle can't be written, which an administrator may allow", () => {
      expect(updatePlan(build({ ...installed, signed: true }))).toEqual({
        kind: "mac",
        mode: "tell",
        allow: true,
      })
    })

    it("only tells of updates when it is not signed, writable or not", () => {
      for (const bundleSwap of ["whole", undefined] as const)
        expect(updatePlan(build({ ...installed, bundleSwap }))).toEqual({
          kind: "mac",
          mode: "tell",
          allow: false,
        })
    })

    it("only tells, signed or not, when it runs outside Applications, and is portable", () => {
      for (const signed of [true, false])
        expect(
          updatePlan(
            build({
              platform: "darwin",
              signed,
              inApplications: false,
              bundleSwap: "whole",
            }),
          ),
        ).toEqual({
          kind: "mac",
          mode: "tell",
          allow: false,
        })
    })
  })
})

describe("whether a build is portable", () => {
  it("is an AppImage anywhere but the places the installer puts it", () => {
    expect(portableOf(build({ ...appImage, appImageInstalled: false }))).toBe(true)
    expect(portableOf(build(appImage))).toBe(false)
  })

  it("is not a build that is no AppImage, or one that looks for no updates", () => {
    expect(portableOf(build({ appImageInstalled: false }))).toBe(false)
    expect(portableOf(build({ ...appImage, appImageInstalled: false, version: "0.0.0" }))).toBe(
      false,
    )
    const env = { ...appImage.env, NOVADECK_UPDATES: "off" }
    expect(portableOf(build({ ...appImage, env, appImageInstalled: false }))).toBe(false)
    expect(portableOf(build({ ...appImage, appImageInstalled: false, packaged: false }))).toBe(
      false,
    )
  })

  context("on Windows", () => {
    it("is a packaged copy the installer did not make", () => {
      expect(portableOf(build({ platform: "win32", windowsInstalled: false }))).toBe(true)
      expect(portableOf(build({ platform: "win32", windowsInstalled: true }))).toBe(false)
    })

    it("is not a build that looks for no updates", () => {
      const zip = { platform: "win32", windowsInstalled: false } as const
      expect(portableOf(build({ ...zip, version: "0.0.0" }))).toBe(false)
      expect(portableOf(build({ ...zip, env: { NOVADECK_UPDATES: "off" } }))).toBe(false)
      expect(portableOf(build({ ...zip, packaged: false }))).toBe(false)
    })
  })

  context("on macOS", () => {
    const outside = { platform: "darwin", inApplications: false } as const

    it("is a packaged app anywhere but an Applications folder, signed or not", () => {
      expect(portableOf(build(outside))).toBe(true)
      expect(portableOf(build({ ...outside, signed: true }))).toBe(true)
      expect(portableOf(build({ platform: "darwin", signed: true, inApplications: true }))).toBe(
        false,
      )
    })

    it("is not a build that looks for no updates", () => {
      expect(portableOf(build({ ...outside, version: "0.0.0" }))).toBe(false)
      expect(portableOf(build({ ...outside, env: { NOVADECK_UPDATES: "off" } }))).toBe(false)
      expect(portableOf(build({ ...outside, packaged: false }))).toBe(false)
    })
  })
})

describe("the macOS app bundle's signature", () => {
  it("counts as signed when codesign names a Developer ID authority", () => {
    const signed =
      "Identifier=dev.mzpk.novadeck\nAuthority=Developer ID Application: Mateusz (ABC)\n"
    expect(developerIdSigned(signed)).toBe(true)
  })

  it("does not when it is unsigned, ad-hoc signed, or signed by another authority", () => {
    expect(developerIdSigned("novadeck.app: code object is not signed at all")).toBe(false)
    expect(developerIdSigned("Identifier=dev.mzpk.novadeck\nSignature=adhoc\n")).toBe(false)
    expect(developerIdSigned("Authority=Apple Development: Someone (XYZ)\n")).toBe(false)
  })
})

const page = () => {
  const sent: [string, unknown][] = []
  return {
    sent,
    send: (channel: string, offer: unknown) => void sent.push([channel, offer]),
  }
}

describe("telling pages of an update", () => {
  it("tells every open page the offer", () => {
    const [first, second] = [page(), page()]
    const offers = trackOffer(() => [first, second])
    offers.offer({ kind: "ready", version: "1.2.3" })
    const offer = { kind: "ready", version: "1.2.3" }
    expect(first.sent).toEqual([[updateOfferChannel, offer]])
    expect(second.sent).toEqual([[updateOfferChannel, offer]])
    expect(offers.current()).toEqual(offer)
  })

  it("tells a page that asks later, and nothing before there is an offer", () => {
    const late = page()
    const offers = trackOffer<ReturnType<typeof page>>(() => [])
    offers.request(late)
    expect(late.sent).toEqual([])
    offers.offer({ kind: "available", version: "1.2.3" })
    offers.request(late)
    expect(late.sent).toEqual([[updateOfferChannel, { kind: "available", version: "1.2.3" }]])
  })

  it("tells pages of a newer version, but not again of the one they know", () => {
    const open = page()
    const offers = trackOffer(() => [open])
    offers.offer({ kind: "available", version: "1.2.3" })
    offers.offer({ kind: "available", version: "1.2.3" })
    offers.offer({ kind: "available", version: "1.3.0" })
    expect(open.sent.map(([, offer]) => (offer as { version: string }).version)).toEqual([
      "1.2.3",
      "1.3.0",
    ])
  })

  it("tells pages each percent a download reaches once, and carries it only for a download", () => {
    const open = page()
    const offers = trackOffer(() => [open])
    offers.offer({ kind: "downloading", version: "1.2.3", percent: 0 })
    offers.offer({ kind: "downloading", version: "1.2.3", percent: 0 })
    offers.offer({ kind: "downloading", version: "1.2.3", percent: 7 })
    offers.offer({ kind: "downloading", version: "1.2.3", percent: 7 })
    offers.offer({
      kind: "ready",
      version: "1.2.3",
      percent: 100,
    } as UpdateOffer)
    expect(open.sent.map(([, offer]) => offer)).toEqual([
      { kind: "downloading", version: "1.2.3", percent: 0 },
      { kind: "downloading", version: "1.2.3", percent: 7 },
      { kind: "ready", version: "1.2.3" },
    ])
  })

  it("tells pages when the release is no longer one an administrator can allow, and back", () => {
    const open = page()
    const offers = trackOffer(() => [open])
    offers.offer({ kind: "available", version: "1.2.3", allow: true })
    offers.offer({ kind: "available", version: "1.2.3" })
    offers.offer({ kind: "available", version: "1.2.3" })
    offers.offer({ kind: "available", version: "1.2.3", allow: true })
    expect(open.sent.map(([, offer]) => offer)).toEqual([
      { kind: "available", version: "1.2.3", allow: true },
      { kind: "available", version: "1.2.3" },
      { kind: "available", version: "1.2.3", allow: true },
    ])
  })

  it("tells pages when a ready update could not be installed after all", () => {
    const open = page()
    const offers = trackOffer(() => [open])
    offers.offer({ kind: "ready", version: "1.2.3" })
    offers.offer({ kind: "available", version: "1.2.3" })
    expect(offers.current()?.kind).toBe("available")
    expect(open.sent).toHaveLength(2)
  })

  it("remembers and tells nothing that is not a version", () => {
    const open = page()
    const offers = trackOffer(() => [open])
    offers.offer({ kind: "ready", version: "latest; rm -rf" })
    expect(open.sent).toEqual([])
    expect(offers.current()).toBeUndefined()
  })
})

type Listener = (event: IpcMainEvent, ...values: unknown[]) => unknown

const registered = (own: boolean, channel: UpdateChannel = "stable") => {
  const listeners = new Map<string, Listener>()
  const calls: string[] = []
  registerUpdateIpc(
    {
      on: (name, listener) => void listeners.set(name, listener as Listener),
      handle: (name, listener) => void listeners.set(name, listener as Listener),
    },
    {
      window: () => (own ? "window" : undefined),
      request: (window) => void calls.push(`request ${window}`),
      openPage: () => void calls.push("open page"),
      allow: () => void calls.push("allow"),
      restart: () => void calls.push("restart"),
      channel: () => channel,
      setChannel: (next) => void calls.push(`channel ${next}`),
    },
  )
  const send = (name: string, ...values: unknown[]): unknown =>
    listeners.get(name)?.({} as IpcMainEvent, ...values)
  return { send, calls }
}

describe("taking the page's requests about updates", () => {
  it("answers a request for the last offer for the window it came from", () => {
    const { send, calls } = registered(true)
    send(updateRequestChannel)
    expect(calls).toEqual(["request window"])
  })

  it("opens the release page when asked", () => {
    const { send, calls } = registered(true)
    send(openUpdatePageChannel)
    expect(calls).toEqual(["open page"])
  })

  it("lets the copy install updates itself when asked", () => {
    const { send, calls } = registered(true)
    send(allowUpdatesChannel)
    expect(calls).toEqual(["allow"])
  })

  it("restarts into the update when asked", () => {
    const { send, calls } = registered(true)
    send(restartToUpdateChannel)
    expect(calls).toEqual(["restart"])
  })

  it("answers the channel the build follows", () => {
    expect(registered(true, "experimental").send(updateChannelChannel)).toBe("experimental")
  })

  it("follows a channel the page names, when it is a known one", () => {
    const { send, calls } = registered(true)
    send(setUpdateChannelChannel, "experimental")
    send(setUpdateChannelChannel, "nightly")
    send(setUpdateChannelChannel, { channel: "experimental" })
    send(setUpdateChannelChannel)
    expect(calls).toEqual(["channel experimental"])
  })

  it("ignores any other sender, and tells it only the default channel", () => {
    const { send, calls } = registered(false, "experimental")
    send(updateRequestChannel)
    send(openUpdatePageChannel)
    send(allowUpdatesChannel)
    send(restartToUpdateChannel)
    send(setUpdateChannelChannel, "experimental")
    expect(send(updateChannelChannel)).toBe("stable")
    expect(calls).toEqual([])
  })
})

// A promise and what settles it, as the host's lib has no Promise.withResolvers.
const deferred = <T>() => {
  const settle: {
    resolve?: (value: T) => void
    reject?: (error: unknown) => void
  } = {}
  const promise = new Promise<T>((resolve, reject) => Object.assign(settle, { resolve, reject }))
  return {
    promise,
    resolve: (value: T) => settle.resolve?.(value),
    reject: (error: unknown) => settle.reject?.(error),
  }
}

describe("quitting as the system ends the session", () => {
  it("leaves an update uninstalled, then quits", () => {
    const steps: string[] = []
    const updater = {
      get autoInstallOnAppQuit() {
        return true
      },
      set autoInstallOnAppQuit(value: boolean) {
        steps.push(`install on quit ${value}`)
      },
    }
    quitWithoutInstalling(
      () => updater,
      () => void steps.push("quit"),
    )()
    expect(steps).toEqual(["install on quit false", "quit"])
  })

  it("quits all the same in a build that does not update", () => {
    const steps: string[] = []
    quitWithoutInstalling(
      () => undefined,
      () => void steps.push("quit"),
    )()
    expect(steps).toEqual(["quit"])
  })
})

class FakeUpdater extends EventEmitter implements Pick<Updater, "checkForUpdates"> {
  downloads: (() => Promise<unknown>)[] = []
  /** An update found without files names GitHub's, as the website's rewritten answer does. */
  override emit(event: string | symbol, ...args: unknown[]): boolean {
    const [info] = args
    if (event === "update-available" && typeof info === "object" && info !== null) {
      const found = info as { version: string; files?: unknown }
      if (!("files" in found))
        found.files = [
          {
            url: `https://github.com/novadeck-org/novadeck/releases/download/v${found.version}/novadeck-linux-x86_64.AppImage`,
          },
        ]
    }
    return super.emit(event, ...args)
  }
  downloadResult: (() => Promise<unknown>) | undefined
  downloadUpdate(): Promise<unknown> {
    this.downloads.push(() => Promise.resolve())
    return this.downloadResult?.() ?? Promise.resolve()
  }
  installed = 0
  /** The arguments each install was made with. */
  installs: unknown[][] = []
  /** An error the install raises as it runs, as electron-updater's dispatchError does. */
  installError: Error | undefined
  install(...args: unknown[]): boolean {
    this.installed += 1
    this.installs.push(args)
    if (this.installError) {
      this.emit("error", this.installError)
      return false
    }
    return true
  }
  autoDownload = false
  autoInstallOnAppQuit = false
  allowPrerelease = false
  requestHeaders: Record<string, string> | null = null
  logger: Updater["logger"] = null
  checks = 0
  failing = false
  feed: Parameters<Updater["setFeedURL"]>[0] | undefined
  /** The feed and headers each check was made with. */
  seen: {
    feed: Parameters<Updater["setFeedURL"]>[0] | undefined
    headers: unknown
  }[] = []
  /** Whether a check on this feed fails, as when the network or the website is down. */
  failFeed: (feed: Parameters<Updater["setFeedURL"]>[0] | undefined) => boolean = () => false
  /** Whether a check that finds no release says so, as electron-updater's does. */
  upToDate = false
  /** The release each feed says is newest; none says there is nothing new. */
  newest: (feed: Parameters<Updater["setFeedURL"]>[0] | undefined) => string | undefined = () =>
    undefined
  setFeedURL(feed: Parameters<Updater["setFeedURL"]>[0]): void {
    this.feed = feed
  }
  checkForUpdates(): Promise<unknown> {
    this.checks += 1
    this.seen.push({
      feed: this.feed,
      headers: this.requestHeaders && { ...this.requestHeaders },
    })
    if (this.failFeed(this.feed)) {
      const error = new Error("unreachable")
      this.emit("error", error)
      return Promise.reject(error)
    }
    if (this.newest(this.feed) !== undefined)
      this.emit("update-available", { version: this.newest(this.feed) })
    else if (this.upToDate && !this.failFeed(this.feed)) this.emit("update-not-available")
    if (!this.failing) return Promise.resolve()
    const error = new Error("offline")
    this.emit("error", error)
    return Promise.reject(error)
  }
}

describe("quitting with a runner that may still be running", () => {
  const keeping = (swapped = false) => {
    const updater = { autoInstallOnAppQuit: true }
    const macQuitInstall = { autoInstallOnAppQuit: true }
    const lines: string[] = []
    keepUpdateOnQuit([updater, macQuitInstall], { swapped, log: (line) => lines.push(line) })
    return { updater, macQuitInstall, lines }
  }

  it("switches off installing on quit, which electron-updater reads as the app quits", () => {
    expect(keeping().updater.autoInstallOnAppQuit).toBe(false)
  })

  it("switches off the install macOS runs itself", () => {
    expect(keeping().macQuitInstall.autoInstallOnAppQuit).toBe(false)
  })

  it("says once that nothing installs or opens", () => {
    expect(keeping().lines).toEqual([
      "The runner may still be running, so nothing installs or opens on this quit.",
    ])
  })

  context("when the quit already swapped the AppImage", () => {
    it("says that only the opening is dropped, as the update is in place", () => {
      expect(keeping(true).lines).toEqual([
        "The runner may still be running, so nothing opens; the update starts at the next launch.",
      ])
    })
  })

  context("in a build that does not update", () => {
    it("has only the macOS switch to turn off", () => {
      const macQuitInstall = { autoInstallOnAppQuit: true }
      keepUpdateOnQuit([undefined, macQuitInstall], { swapped: false, log: () => {} })
      expect(macQuitInstall.autoInstallOnAppQuit).toBe(false)
    })
  })
})

describe("checking for updates", () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  const checking = (
    options: {
      mode?: UpdateMode
      channel?: UpdateChannel
      prepare?: (update: { readonly version: string; readonly file: string }) => Promise<void>
      rejected?: (error: unknown) => boolean
      failedVersion?: string
      allow?: boolean
      feed?: Parameters<typeof checkForUpdates>[1]["feed"]
      runAfterInstall?: () => boolean
      exists?: (file: string) => boolean
    } = {},
  ) => {
    const updater = new FakeUpdater()
    const offered: [string, string, number?][] = []
    const failed: string[] = []
    const started: string[] = []
    const returned: boolean[] = []
    const logged: string[] = []
    const allowed: boolean[] = []
    const checks = checkForUpdates(updater as unknown as Updater, {
      mode: options.mode ?? "install",
      channel: options.channel ?? "stable",
      failedVersion: options.failedVersion,
      allow: options.allow,
      feed: options.feed,
      prepare: options.prepare,
      rejected: options.rejected,
      offer: (offer) => {
        if (offer.kind === "available") allowed.push(offer.allow === true)
        offered.push(
          offer.kind === "downloading"
            ? [offer.kind, offer.version, offer.percent]
            : [offer.kind, offer.version],
        )
      },
      installStarted: (version) => void started.push(version),
      installReturned: (ran) => void returned.push(ran),
      runAfterInstall: options.runAfterInstall,
      installFailed: (version) => void failed.push(version),
      log: (message) => void logged.push(message),
      exists: options.exists,
    })
    return { updater, offered, failed, started, returned, logged, allowed, ...checks }
  }

  // A macOS `prepare` the test settles, which hears each download it is given.
  const preparing = () => {
    const given: {
      version: string
      file: string
      settle: ReturnType<typeof deferred<void>>
    }[] = []
    return {
      given,
      prepare: (update: { readonly version: string; readonly file: string }) => {
        const settle = deferred<void>()
        given.push({ ...update, settle })
        return settle.promise
      },
    }
  }

  it("installs on quitting in install mode, and asks for each download itself", () => {
    const { updater } = checking()
    expect(updater).toMatchObject({
      autoDownload: false,
      autoInstallOnAppQuit: true,
    })
  })

  it("downloads and installs nothing in tell mode", () => {
    const { updater } = checking({ mode: "tell" })
    expect(updater).toMatchObject({
      autoDownload: false,
      autoInstallOnAppQuit: false,
    })
  })

  it("follows only releases that are not prereleases on the stable channel, and every release on experimental", () => {
    expect(checking({ channel: "stable" }).updater.allowPrerelease).toBe(false)
    expect(checking({ channel: "experimental" }).updater.allowPrerelease).toBe(true)
  })

  it("checks once shortly after launch, then every few hours", async () => {
    const { updater } = checking()
    await vi.advanceTimersByTimeAsync(firstCheckMs - 1)
    expect(updater.checks).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(updater.checks).toBe(1)
    await vi.advanceTimersByTimeAsync(checkIntervalMs)
    expect(updater.checks).toBe(2)
  })

  it("logs a failed check, as when stable has no release yet, and tries again at the next one", async () => {
    const { updater, logged, offered } = checking()
    updater.failing = true
    await vi.advanceTimersByTimeAsync(firstCheckMs)
    expect(logged).toEqual(["The update check failed."])
    expect(offered).toEqual([])
    updater.failing = false
    await vi.advanceTimersByTimeAsync(checkIntervalMs)
    expect(updater.checks).toBe(2)
  })

  context("in install mode", () => {
    it("offers the update as ready once downloaded", () => {
      const { updater, offered } = checking()
      const info = { version: "1.2.3" }
      updater.emit("update-available", info)
      updater.emit("download-progress", { percent: 0 })
      expect(offered).toEqual([["downloading", "1.2.3", 0]])
      updater.emit("update-downloaded", info)
      expect(offered).toEqual([
        ["downloading", "1.2.3", 0],
        ["ready", "1.2.3"],
      ])
    })

    it("offers a download already on disk from an earlier launch as ready, without progress", () => {
      const { updater, offered } = checking()
      updater.emit("update-available", { version: "1.2.3" })
      expect(offered).toEqual([])
      updater.emit("update-downloaded", { version: "1.2.3" })
      expect(offered).toEqual([["ready", "1.2.3"]])
    })

    context("on macOS, where the app puts the update in place itself", () => {
      const downloaded = {
        version: "1.2.3",
        downloadedFile: "/cache/update.zip",
      }

      it("hands no download to Squirrel.Mac, which installs only while this is on", () => {
        expect(checking({ prepare: preparing().prepare }).updater.autoInstallOnAppQuit).toBe(false)
      })

      it("offers the update as ready only once prepared, downloading until then", async () => {
        const { given, prepare } = preparing()
        const { updater, offered } = checking({ prepare })
        updater.emit("update-available", { version: "1.2.3" })
        updater.emit("download-progress", { percent: 99.6 })
        updater.emit("update-downloaded", downloaded)
        expect(given.map(({ version, file }) => [version, file])).toEqual([
          ["1.2.3", "/cache/update.zip"],
        ])
        expect(offered).toEqual([["downloading", "1.2.3", 99]])
        given[0]?.settle.resolve()
        await vi.advanceTimersByTimeAsync(0)
        expect(offered.at(-1)).toEqual(["ready", "1.2.3"])
      })

      it("counts a download it could not prepare as a failed install, told of from then on", async () => {
        const { given, prepare } = preparing()
        const { updater, offered, failed, logged } = checking({ prepare })
        updater.emit("update-downloaded", downloaded)
        given[0]?.settle.reject(new Error("Not signed by the same team."))
        await vi.advanceTimersByTimeAsync(0)
        expect(failed).toEqual(["1.2.3"])
        expect(offered).toEqual([["available", "1.2.3"]])
        expect(logged).toEqual(["Preparing the update failed."])
      })

      it("does not download a release it rejected again in the same run", async () => {
        const { given, prepare } = preparing()
        const { updater } = checking({ prepare })
        updater.emit("update-available", { version: "1.2.3" })
        updater.emit("update-downloaded", downloaded)
        given[0]?.settle.reject(new Error("Not signed by the same team."))
        await vi.advanceTimersByTimeAsync(0)
        updater.emit("update-available", { version: "1.2.3" })
        expect(updater.downloads).toHaveLength(1)
      })

      it("tries a download it could not prepare for another reason again, marking nothing", async () => {
        const { given, prepare } = preparing()
        const { updater, offered, failed } = checking({
          prepare,
          rejected: () => false,
        })
        await vi.advanceTimersByTimeAsync(firstCheckMs)
        updater.emit("update-available", { version: "1.2.3" })
        updater.emit("update-downloaded", downloaded)
        given[0]?.settle.reject(new Error("No space left on the disk."))
        await vi.advanceTimersByTimeAsync(0)
        expect(failed).toEqual([])
        expect(offered.at(-1)).toEqual(["retrying", "1.2.3"])
        await vi.advanceTimersByTimeAsync(retryCheckMs)
        expect(updater.checks).toBe(2)
        updater.emit("update-available", { version: "1.2.3" })
        expect(updater.downloads).toHaveLength(2)
        // Failing again, it is told of, for the person to fetch.
        updater.emit("update-downloaded", downloaded)
        given[1]?.settle.reject(new Error("No space left on the disk."))
        await vi.advanceTimersByTimeAsync(0)
        expect(offered.at(-1)).toEqual(["available", "1.2.3"])
        expect(failed).toEqual([])
      })

      it("fails to prepare a download that names no file", async () => {
        const { prepare } = preparing()
        const { updater, failed } = checking({ prepare })
        updater.emit("update-downloaded", { version: "1.2.3" })
        await vi.advanceTimersByTimeAsync(0)
        expect(failed).toEqual(["1.2.3"])
      })

      it("does not download the release it is preparing again", () => {
        const { prepare } = preparing()
        const { updater } = checking({ prepare })
        updater.emit("update-available", { version: "1.2.3" })
        updater.emit("update-downloaded", downloaded)
        updater.emit("update-available", { version: "1.2.3" })
        expect(updater.downloads).toHaveLength(1)
      })

      it("lets a download go that a newer one replaced while it was prepared", async () => {
        const { given, prepare } = preparing()
        const { updater, offered } = checking({ prepare })
        updater.emit("update-downloaded", downloaded)
        updater.emit("update-downloaded", {
          version: "1.3.0",
          downloadedFile: "/cache/update.zip",
        })
        given[0]?.settle.resolve()
        given[1]?.settle.resolve()
        await vi.advanceTimersByTimeAsync(0)
        expect(offered).toEqual([["ready", "1.3.0"]])
      })

      it("keeps checking once an update is ready, so a newer release replaces it", async () => {
        const { given, prepare } = preparing()
        const { updater } = checking({ prepare })
        await vi.advanceTimersByTimeAsync(firstCheckMs)
        updater.emit("update-downloaded", downloaded)
        given[0]?.settle.resolve()
        await vi.advanceTimersByTimeAsync(checkIntervalMs)
        expect(updater.checks).toBe(2)
        updater.emit("update-available", { version: "1.3.0" })
        expect(updater.downloads).toHaveLength(1)
      })
    })

    context("while it downloads", () => {
      it("offers each whole percent of progress once, as it changes", () => {
        const { updater, offered } = checking()
        updater.emit("update-available", { version: "1.2.3" })
        for (const percent of [0.4, 0.9, 1, 1.5, 1.99, 2, 57.3, 100])
          updater.emit("download-progress", { percent })
        expect(offered.map(([, , percent]) => percent)).toEqual([0, 1, 2, 57, 100])
        expect(offered.every(([kind]) => kind === "downloading")).toBe(true)
      })

      it("ignores progress when no download of ours is under way", async () => {
        const { updater, offered } = checking()
        updater.emit("download-progress", { percent: 30 })
        expect(offered).toEqual([])
        updater.emit("update-available", { version: "1.2.3" })
        updater.emit("download-progress", { percent: 10 })
        updater.emit("update-downloaded", { version: "1.2.3" })
        await vi.advanceTimersByTimeAsync(0)
        updater.emit("download-progress", { percent: 50 })
        expect(offered).toEqual([
          ["downloading", "1.2.3", 10],
          ["ready", "1.2.3"],
        ])
      })

      it("offers it as retrying when the first download fails partway, which the error event logs", async () => {
        const { updater, offered, failed, logged } = checking()
        const download = deferred<unknown>()
        updater.downloadResult = () => download.promise
        updater.emit("update-available", { version: "1.2.3" })
        updater.emit("download-progress", { percent: 30 })
        updater.emit("error", new Error("download failed"))
        download.reject(new Error("download failed"))
        await vi.advanceTimersByTimeAsync(0)
        expect(offered).toEqual([
          ["downloading", "1.2.3", 30],
          ["retrying", "1.2.3"],
        ])
        expect(logged).toEqual(["The update check failed."])
        expect(failed).toEqual([])
        updater.emit("download-progress", { percent: 80 })
        expect(offered).toHaveLength(2)
      })

      it("tells nothing of a download that fails before any progress, as of a failed check", async () => {
        const { updater, offered } = checking()
        updater.downloadResult = () => Promise.reject(new Error("download failed"))
        updater.emit("update-available", { version: "1.2.3" })
        await vi.advanceTimersByTimeAsync(0)
        expect(offered).toEqual([])
      })

      it("tries a failed download again a few minutes later, and then as usual", async () => {
        const { updater } = checking()
        await vi.advanceTimersByTimeAsync(firstCheckMs)
        updater.downloadResult = () => Promise.reject(new Error("download failed"))
        updater.emit("update-available", { version: "1.2.3" })
        await vi.advanceTimersByTimeAsync(retryCheckMs - 1)
        expect(updater.checks).toBe(1)
        await vi.advanceTimersByTimeAsync(1)
        expect(updater.checks).toBe(2)
        await vi.advanceTimersByTimeAsync(checkIntervalMs - retryCheckMs - firstCheckMs)
        expect(updater.checks).toBe(3)
      })

      it("tries a release again early only once in a run", async () => {
        const { updater } = checking()
        updater.downloadResult = () => Promise.reject(new Error("download failed"))
        updater.emit("update-available", { version: "1.2.3" })
        // The first check after launch, then the retry.
        await vi.advanceTimersByTimeAsync(retryCheckMs)
        expect(updater.checks).toBe(2)
        updater.emit("update-available", { version: "1.2.3" })
        await vi.advanceTimersByTimeAsync(retryCheckMs * 3)
        expect(updater.checks).toBe(2)
        expect(updater.downloads).toHaveLength(2)
      })

      it("offers it as available once the early retry fails too, and as downloading again when one gets going", async () => {
        const { updater, offered } = checking()
        updater.downloadResult = () => Promise.reject(new Error("download failed"))
        updater.emit("update-available", { version: "1.2.3" })
        await vi.advanceTimersByTimeAsync(retryCheckMs)
        expect(offered).toEqual([])
        updater.emit("update-available", { version: "1.2.3" })
        await vi.advanceTimersByTimeAsync(0)
        expect(offered).toEqual([["available", "1.2.3"]])
        updater.downloadResult = () => new Promise(() => {})
        updater.emit("update-available", { version: "1.2.3" })
        updater.emit("download-progress", { percent: 5 })
        expect(offered.at(-1)).toEqual(["downloading", "1.2.3", 5])
      })

      it("keeps a channel switch's check soon while a retry waits", async () => {
        const checks = checking()
        checks.updater.downloadResult = () => Promise.reject(new Error("download failed"))
        checks.setChannel("experimental")
        checks.updater.emit("update-available", { version: "1.2.3" })
        await vi.advanceTimersByTimeAsync(switchCheckMs)
        expect(checks.updater.checks).toBe(1)
      })

      it("does not try again once stopped", async () => {
        const { updater, stop } = checking()
        updater.downloadResult = () => Promise.reject(new Error("download failed"))
        updater.emit("update-available", { version: "1.2.3" })
        stop()
        await vi.advanceTimersByTimeAsync(retryCheckMs * 2)
        expect(updater.checks).toBe(0)
      })

      it("keeps a download ready that fails only after it was reported in", async () => {
        const { updater, offered } = checking()
        const download = deferred<unknown>()
        updater.downloadResult = () => download.promise
        updater.emit("update-available", { version: "1.2.3" })
        updater.emit("update-downloaded", { version: "1.2.3" })
        download.reject(new Error("the blockmap could not be copied"))
        await vi.advanceTimersByTimeAsync(0)
        expect(offered.at(-1)).toEqual(["ready", "1.2.3"])
      })

      it("leaves a release found meanwhile to a later check", () => {
        const { updater } = checking()
        updater.downloadResult = () => new Promise(() => {})
        updater.emit("update-available", { version: "1.2.3" })
        updater.emit("update-available", { version: "1.3.0" })
        expect(updater.downloads).toHaveLength(1)
      })
    })

    it("keeps checking once an update has downloaded, so a newer release is found", async () => {
      const { updater } = checking()
      await vi.advanceTimersByTimeAsync(firstCheckMs)
      updater.emit("update-downloaded", { version: "1.2.3" })
      await vi.advanceTimersByTimeAsync(checkIntervalMs * 3)
      expect(updater.checks).toBe(4)
    })

    it("does not download the update it has again", () => {
      const { updater } = checking()
      updater.emit("update-available", { version: "1.2.3" })
      expect(updater.downloads).toHaveLength(1)
      updater.emit("update-downloaded", { version: "1.2.3" })
      updater.emit("update-available", { version: "1.2.3" })
      expect(updater.downloads).toHaveLength(1)
    })

    context("when a newer release comes out while an update waits", () => {
      const waiting = () => {
        const checks = checking()
        checks.updater.emit("update-downloaded", { version: "1.2.3" })
        const download = deferred<unknown>()
        checks.updater.downloadResult = () => download.promise
        checks.updater.emit("update-available", { version: "1.3.0" })
        return { ...checks, download }
      }

      it("downloads it in place of the waiting one, showing its progress until it is in, and offers it as ready", async () => {
        const { updater, offered, download } = waiting()
        expect(updater.downloads).toHaveLength(1)
        expect(offered).toEqual([["ready", "1.2.3"]])
        updater.emit("download-progress", { percent: 0 })
        updater.emit("download-progress", { percent: 40.2 })
        updater.emit("update-downloaded", { version: "1.3.0" })
        download.resolve(undefined)
        await vi.advanceTimersByTimeAsync(0)
        expect(offered).toEqual([
          ["ready", "1.2.3"],
          ["downloading", "1.3.0", 0],
          ["downloading", "1.3.0", 40],
          ["ready", "1.3.0"],
        ])
      })

      it("still installs the waiting one on quit until it is in", () => {
        const { updater } = waiting()
        expect(updater.autoInstallOnAppQuit).toBe(true)
      })

      it("leaves a release found meanwhile to a later check", () => {
        const { updater } = waiting()
        updater.emit("update-available", { version: "1.4.0" })
        updater.emit("update-available", { version: "1.3.0" })
        expect(updater.downloads).toHaveLength(1)
      })

      it("offers it as retrying when its download fails, and downloads it at a later check", async () => {
        const { updater, offered, failed, logged, download } = waiting()
        // electron-updater reports the failure through the error event before it rejects.
        updater.emit("error", new Error("download failed"))
        download.reject(new Error("download failed"))
        await vi.advanceTimersByTimeAsync(0)
        // The ready update is likely gone, so the page hears even without any progress.
        expect(offered).toEqual([
          ["ready", "1.2.3"],
          ["retrying", "1.3.0"],
        ])
        expect(logged).toEqual(["The update check failed."])
        expect(failed).toEqual([])
        updater.downloadResult = undefined
        updater.emit("update-available", { version: "1.3.0" })
        expect(updater.downloads).toHaveLength(2)
        updater.emit("update-downloaded", { version: "1.3.0" })
        expect(offered.at(-1)).toEqual(["ready", "1.3.0"])
      })
    })

    it("downloads nothing once stopped", () => {
      const { updater, stop } = checking()
      stop()
      updater.emit("update-available", { version: "1.2.3" })
      expect(updater.downloads).toHaveLength(0)
    })

    context("after an install failed on a version", () => {
      it("only tells of that version, without downloading it again", () => {
        const { updater, offered } = checking({ failedVersion: "1.2.3" })
        updater.emit("update-available", {
          version: "1.2.3",
        })
        expect(updater.downloads).toHaveLength(0)
        expect(offered).toEqual([["available", "1.2.3"]])
      })

      it("installs a newer release as usual", () => {
        const { updater, offered } = checking({ failedVersion: "1.2.3" })
        updater.emit("update-available", { version: "1.3.0" })
        expect(updater.downloads).toHaveLength(1)
        updater.emit("update-downloaded", { version: "1.3.0" })
        expect(offered.at(-1)).toEqual(["ready", "1.3.0"])
        expect(updater.autoInstallOnAppQuit).toBe(true)
      })

      it("does not let a late check replace a ready update with the failed one", () => {
        const { updater, offered } = checking({ failedVersion: "1.2.3" })
        updater.emit("update-downloaded", { version: "1.3.0" })
        updater.emit("update-available", { version: "1.2.3" })
        expect(offered).toEqual([["ready", "1.3.0"]])
      })

      it("keeps checking, so a newer release is found", async () => {
        const { updater } = checking({ failedVersion: "1.2.3" })
        updater.emit("update-available", { version: "1.2.3" })
        await vi.advanceTimersByTimeAsync(firstCheckMs + checkIntervalMs)
        expect(updater.checks).toBe(2)
      })
    })

    it("marks an error raised while quitting installs as a failed install, stops installing on quit, and offers the update as available", () => {
      const { updater, offered, failed, logged } = checking()
      updater.emit("update-downloaded", {
        version: "1.2.3",
      })
      updater.install()
      updater.emit("error", new Error("the installer failed"))
      expect(failed).toEqual(["1.2.3"])
      expect(updater.autoInstallOnAppQuit).toBe(false)
      expect(offered).toEqual([
        ["ready", "1.2.3"],
        ["available", "1.2.3"],
      ])
      expect(logged).toEqual(["Installing the update failed."])
    })

    it("does not count an error from a check or channel switch that fails after the download", () => {
      const { updater, failed, offered, logged } = checking()
      updater.emit("update-downloaded", { version: "1.2.3" })
      updater.emit("error", new Error("offline"))
      expect(failed).toEqual([])
      expect(updater.autoInstallOnAppQuit).toBe(true)
      expect(offered).toEqual([["ready", "1.2.3"]])
      expect(logged).toEqual(["The update check failed."])
    })

    it("tells of the version an install on quitting begins to put in place", () => {
      const { updater, started } = checking()
      updater.emit("update-downloaded", { version: "1.2.3" })
      updater.install()
      expect(started).toEqual(["1.2.3"])
      expect(updater.installed).toBe(1)
    })

    it("tells whether the install call began, as the Windows restart reads it", () => {
      const ran = checking()
      ran.updater.emit("update-downloaded", { version: "1.2.3" })
      expect(ran.updater.install(true, false)).toBe(true)
      expect(ran.returned).toEqual([true])

      // As when downloadedFileInfo is missing, or doInstall throws and answers false.
      const refused = checking()
      refused.updater.emit("update-downloaded", { version: "1.2.3" })
      refused.updater.installError = new Error("no file")
      expect(refused.updater.install(true, false)).toBe(false)
      expect(refused.returned).toEqual([false])

      // A file gone never reaches the install: no answer is given at all.
      const gone = checking({ exists: () => false })
      gone.updater.emit("update-downloaded", { version: "1.2.3", downloadedFile: "/x" })
      expect(gone.updater.install(true, false)).toBe(false)
      expect(gone.returned).toEqual([])
    })

    context("a download whose file is gone by the time it installs", () => {
      // As when the person, or a cleaner, emptied ~/.cache while the update waited.
      const gone = () => checking({ exists: (file) => file !== "/cache/novadeck.AppImage" })

      it("installs nothing and marks nothing, so the next launch downloads it again", () => {
        const { updater, failed, started, offered, logged } = gone()
        updater.emit("update-downloaded", {
          version: "1.2.3",
          downloadedFile: "/cache/novadeck.AppImage",
        })
        expect(updater.install(true, false)).toBe(false)
        expect(updater.installed).toBe(0)
        expect(failed).toEqual([])
        expect(started).toEqual([])
        expect(updater.autoInstallOnAppQuit).toBe(false)
        expect(offered).toEqual([
          ["ready", "1.2.3"],
          ["retrying", "1.2.3"],
        ])
        expect(logged).toEqual(["1.2.3 was no longer ready to install; it downloads again."])
      })

      it("leaves nothing to install as the quit begins, or on the quit after it", () => {
        const { updater, failed, installNow, logged } = gone()
        updater.emit("update-downloaded", {
          version: "1.2.3",
          downloadedFile: "/cache/novadeck.AppImage",
        })
        expect(installNow()).toBe(false)
        expect(installNow()).toBe(false)
        expect(updater.installed).toBe(0)
        expect(failed).toEqual([])
        expect(logged).toHaveLength(1)
      })

      it("lets go of a download the updater itself let go of, as a newer one's failure does", () => {
        const { updater, failed, offered } = checking()
        updater.emit("update-downloaded", { version: "1.2.3", downloadedFile: "/cache/x" })
        Object.assign(updater, { installerPath: null })
        expect(updater.install(true, false)).toBe(false)
        expect(updater.installed).toBe(0)
        expect(failed).toEqual([])
        expect(offered.at(-1)).toEqual(["retrying", "1.2.3"])
      })

      it("installs a download whose file is there as before", () => {
        const { updater, started } = gone()
        updater.emit("update-downloaded", {
          version: "1.2.3",
          downloadedFile: "/cache/other.AppImage",
        })
        expect(updater.install(true, false)).toBe(true)
        expect(started).toEqual(["1.2.3"])
      })
    })

    context("putting the update in place as the quit begins", () => {
      it("installs a waiting update at once, and only that once", () => {
        const { updater, started, installNow } = checking()
        updater.emit("update-downloaded", { version: "1.2.3" })
        expect(installNow()).toBe(true)
        expect(installNow()).toBe(false)
        expect(updater.installs).toEqual([[true, false]])
        expect(started).toEqual(["1.2.3"])
      })

      it("installs nothing when no update has downloaded", () => {
        const { updater, installNow } = checking()
        expect(installNow()).toBe(false)
        expect(updater.installed).toBe(0)
      })

      it("installs nothing in tell mode, or once installing on quit is switched off", () => {
        const told = checking({ mode: "tell" })
        told.updater.emit("update-downloaded", { version: "1.2.3" })
        expect(told.installNow()).toBe(false)
        const off = checking()
        off.updater.emit("update-downloaded", { version: "1.2.3" })
        off.updater.autoInstallOnAppQuit = false
        expect(off.installNow()).toBe(false)
        expect(told.updater.installed + off.updater.installed).toBe(0)
      })

      it("marks an error the install itself raises as a failed install", () => {
        const { updater, failed, installNow } = checking()
        updater.emit("update-downloaded", { version: "1.2.3" })
        updater.installError = new Error("the folder is read-only")
        expect(installNow()).toBe(false)
        expect(failed).toEqual(["1.2.3"])
      })

      it("does not mark a check or download that fails once the update is in place", () => {
        const { updater, failed, offered, logged, installNow } = checking()
        updater.emit("update-downloaded", { version: "1.2.3" })
        expect(installNow()).toBe(true)
        updater.emit("error", new Error("offline"))
        updater.emit("error", new Error("the newer download was aborted"))
        expect(failed).toEqual([])
        expect(offered).toEqual([["ready", "1.2.3"]])
        expect(logged).toEqual(["The update check failed.", "The update check failed."])
        expect(updater.autoInstallOnAppQuit).toBe(true)
      })
    })

    context("a launch that arrived while quitting into the update", () => {
      it("has the installer start the app when it is done", () => {
        const { updater } = checking({ runAfterInstall: () => true })
        updater.emit("update-downloaded", { version: "1.2.3" })
        updater.install(true, false)
        expect(updater.installs).toEqual([[true, true]])
      })

      it("leaves the app closed on a plain quit", () => {
        const { updater } = checking({ runAfterInstall: () => false })
        updater.emit("update-downloaded", { version: "1.2.3" })
        updater.install(true, false)
        expect(updater.installs).toEqual([[true, false]])
      })
    })

    it("counts a failed install once, though more errors follow", () => {
      const { updater, failed, logged } = checking()
      updater.emit("update-downloaded", { version: "1.2.3" })
      updater.install()
      updater.emit("error", new Error("could not install"))
      updater.emit("error", new Error("could not install"))
      expect(failed).toEqual(["1.2.3"])
      expect(logged).toEqual(["Installing the update failed."])
    })

    it("does not mark a failed check as a failed install", () => {
      const { updater, failed } = checking()
      updater.emit("error", new Error("offline"))
      expect(failed).toEqual([])
      expect(updater.autoInstallOnAppQuit).toBe(true)
    })

    it("catches a download that fails, which the error event has logged", async () => {
      const { updater } = checking()
      updater.downloadResult = () => Promise.reject(new Error("download failed"))
      updater.emit("update-available", { version: "1.2.3" })
      await vi.advanceTimersByTimeAsync(0)
      expect(updater.downloads).toHaveLength(1)
    })
  })

  context("in tell mode", () => {
    it("offers each release newer than the build as available, ", () => {
      const { updater, offered } = checking({ mode: "tell" })
      updater.emit("update-available", {
        version: "1.2.3",
      })
      updater.emit("update-available", {
        version: "1.3.0",
      })
      expect(offered).toEqual([
        ["available", "1.2.3"],
        ["available", "1.3.0"],
      ])
    })

    it("says an administrator can let the copy install updates itself, where one can", () => {
      const allowing = checking({ mode: "tell", allow: true })
      allowing.updater.emit("update-available", { version: "1.2.3" })
      const plain = checking({ mode: "tell" })
      plain.updater.emit("update-available", { version: "1.2.3" })
      expect([allowing.allowed, plain.allowed]).toEqual([[true], [false]])
    })

    it("keeps checking, so a newer release replaces the offer", async () => {
      const { updater } = checking({ mode: "tell" })
      await vi.advanceTimersByTimeAsync(firstCheckMs)
      updater.emit("update-available", { version: "1.2.3" })
      await vi.advanceTimersByTimeAsync(checkIntervalMs * 2)
      expect(updater.checks).toBe(3)
    })
  })

  context("when the channel is switched", () => {
    it("follows the new channel and checks soon, in place of the first check", async () => {
      const checks = checking()
      checks.setChannel("experimental")
      expect(checks.updater.allowPrerelease).toBe(true)
      await vi.advanceTimersByTimeAsync(switchCheckMs - 1)
      expect(checks.updater.checks).toBe(0)
      await vi.advanceTimersByTimeAsync(1)
      expect(checks.updater.checks).toBe(1)
      checks.setChannel("stable")
      expect(checks.updater.allowPrerelease).toBe(false)
      await vi.advanceTimersByTimeAsync(switchCheckMs)
      expect(checks.updater.checks).toBe(2)
    })

    it("makes one check for a few switches in a row", async () => {
      const checks = checking()
      checks.setChannel("experimental")
      await vi.advanceTimersByTimeAsync(switchCheckMs - 1)
      checks.setChannel("stable")
      checks.setChannel("experimental")
      await vi.advanceTimersByTimeAsync(switchCheckMs * 2)
      expect(checks.updater.checks).toBe(1)
    })

    it("checks soon after an update has downloaded too, as a newer release replaces it", async () => {
      const checks = checking()
      checks.updater.emit("update-downloaded", { version: "1.2.3" })
      checks.setChannel("experimental")
      await vi.advanceTimersByTimeAsync(switchCheckMs)
      expect(checks.updater.checks).toBe(1)
    })

    it("applies from the next launch once the schedule has ended", async () => {
      const checks = checking()
      checks.stop()
      checks.setChannel("experimental")
      expect(checks.updater.allowPrerelease).toBe(true)
      await vi.advanceTimersByTimeAsync(checkIntervalMs)
      expect(checks.updater.checks).toBe(0)
    })
  })

  it("stops checking once stopped", async () => {
    const { updater, stop } = checking()
    stop()
    await vi.advanceTimersByTimeAsync(checkIntervalMs * 2)
    expect(updater.checks).toBe(0)
  })
})

const quitting = (orderly: boolean) => {
  const updater = { autoInstallOnAppQuit: true }
  installOnlyOnOrderlyQuit(
    () => updater,
    () => orderly,
  )()
  return updater
}

describe("quitting by a signal", () => {
  it("installs nothing, as a logout or kill delivers SIGTERM and Electron quits normally", () => {
    expect(quitting(false).autoInstallOnAppQuit).toBe(false)
  })

  it("still installs on closing the last window or restarting into an installed copy", () => {
    expect(quitting(true).autoInstallOnAppQuit).toBe(true)
  })

  it("does nothing in a build that does not update", () => {
    expect(() =>
      installOnlyOnOrderlyQuit(
        () => undefined,
        () => false,
      )(),
    ).not.toThrow()
  })
})

// What the download folder test uses of electron-updater's internals.
type DownloadHelper = { readonly file: string | null; clear(): Promise<void> }
type Download = {
  readonly fileInfo: {
    readonly url: URL
    readonly info: { url: string; sha512: string }
  }
  readonly fileExtension: string
  readonly downloadUpdateOptions: unknown
  readonly task: (temp: string) => Promise<void>
  readonly done: () => Promise<void>
}

describe("electron-updater's download folder", () => {
  // checkForUpdates leaves installing on quit on while a newer release replaces the waiting
  // update. That holds while electron-updater keeps the waiting file, and goes on naming
  // it, until the newer one is renamed over it, which it does when both have one name, as
  // no release file carries a version (electron-builder.yml); and while a failed download
  // stops naming the file before it deletes it. Otherwise quitting would delete the running
  // AppImage and install nothing.
  const downloading = async (fails: boolean) => {
    const require = createRequire(import.meta.url)
    const out = dirname(require.resolve("electron-updater"))
    const { AppUpdater } = require(join(out, "AppUpdater.js")) as {
      AppUpdater: {
        prototype: {
          executeDownload(this: unknown, download: Download): Promise<unknown>
        }
      }
    }
    const { DownloadedUpdateHelper } = require(join(out, "DownloadedUpdateHelper.js")) as {
      DownloadedUpdateHelper: new (folder: string) => DownloadHelper
    }
    const folder = await mkdtemp(join(tmpdir(), "novadeck-updater-"))
    const helper = new DownloadedUpdateHelper(folder)
    // What clearing finds as it begins: whether the file is still named, and still there.
    const clearing: { file: string | null; there: boolean }[] = []
    let waiting: string | null = null
    const clear = helper.clear.bind(helper)
    helper.clear = () => {
      const cleared = clear()
      clearing.push({
        file: helper.file,
        there: waiting !== null && existsSync(waiting),
      })
      return cleared
    }
    const updater = {
      listenerCount: () => 0,
      emit: () => false,
      _logger: { info: () => {}, warn: () => {}, error: () => {} },
      getOrCreateDownloadHelper: () => Promise.resolve(helper),
    }
    const name = "novadeck-linux-x86_64.AppImage"
    const download = (version: string, task: (temp: string) => Promise<void>): Download => ({
      fileInfo: {
        url: new URL(
          `https://github.com/novadeck-org/novadeck/releases/download/v${version}/${name}`,
        ),
        info: { url: name, sha512: version },
      },
      fileExtension: "AppImage",
      downloadUpdateOptions: {
        requestHeaders: {},
        updateInfoAndProvider: { info: { version, files: [] } },
      },
      task,
      done: () => Promise.resolve(),
    })
    const run = (version: string, task: (temp: string) => Promise<void>) =>
      AppUpdater.prototype.executeDownload.call(updater, download(version, task))
    try {
      await run("1.2.3", (temp) => writeFile(temp, "1.2.3"))
      waiting = helper.file
      const during: { file: string | null; content: string }[] = []
      const newer = run("1.3.0", async (temp) => {
        during.push({
          file: helper.file,
          content: await readFile(waiting!, "utf8"),
        })
        await writeFile(temp, "1.3.0")
        if (fails) throw new Error("download failed")
      })
      const failure = await newer.then(
        () => undefined,
        (error: unknown) => error,
      )
      return {
        waiting,
        during,
        clearing,
        failure,
        after: helper.file,
        content: await readFile(waiting!, "utf8").catch(() => undefined),
      }
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  }

  it("keeps naming the waiting file, unchanged, while a newer release downloads in its place; re-check replacing in checkForUpdates if this fails", async () => {
    const { waiting, during, failure, after, content } = await downloading(false)
    expect(waiting).toMatch(/novadeck-linux-x86_64\.AppImage$/u)
    expect(during).toEqual([{ file: waiting, content: "1.2.3" }])
    expect(failure).toBeUndefined()
    expect(after).toBe(waiting)
    expect(content).toBe("1.3.0")
  })

  it("stops naming the waiting file before deleting it when that download fails; re-check replacing in checkForUpdates if this fails", async () => {
    const { failure, clearing, after, content } = await downloading(true)
    expect(failure).toBeInstanceOf(Error)
    expect(clearing).toEqual([{ file: null, there: true }])
    expect(after).toBeNull()
    expect(content).toBeUndefined()
  })

  it("is fed release files that carry no version in their names", async () => {
    const config = await readFile(
      join(import.meta.dirname, "../../../electron-builder.yml"),
      "utf8",
    )
    // Without a name of its own a build takes electron-builder's default, which has one.
    expect(config).toMatch(/^artifactName: \S/mu)
    const names = [...config.matchAll(/artifactName:(.*)$/gmu)].map(([, name]) => name!.trim())
    for (const name of names) {
      expect(name, "a name on one line").toMatch(/^[^>|]/u)
      expect(name).not.toMatch(/version/iu)
    }
  })
})

const facts: CheckFacts = {
  version: "1.4.0",
  build: "installed",
}
const repository = { owner: "novadeck-org", repo: "novadeck" }
const github = { provider: "github", ...repository }
// How a check through novadeck.dev is set up: no multipart ranges, as the website sends the
// files on to GitHub, which does not serve them.
const generic = (url: string) => ({
  provider: "generic",
  url,
  useMultipleRangeRequest: false,
})

describe("the update feed", () => {
  it("is the channel's address on novadeck.dev, or on the site NOVADECK_UPDATE_URL names", () => {
    expect(feedUrl("stable")).toBe("https://novadeck.dev/update/stable/")
    expect(feedUrl("experimental")).toBe("https://novadeck.dev/update/experimental/")
    expect(feedUrl("experimental", "http://127.0.0.1:8787/ignored")).toBe(
      "http://127.0.0.1:8787/update/experimental/",
    )
    expect(feedUrl("stable", "file:///tmp/updates")).toBe("https://novadeck.dev/update/stable/")
    expect(feedUrl("stable", "https://localhost:8787")).toBe(
      "https://localhost:8787/update/stable/",
    )
    expect(feedUrl("stable", "https://example.test")).toBe("https://novadeck.dev/update/stable/")
    expect(feedUrl("stable", "http://localhost:8787")).toBe("http://localhost:8787/update/stable/")
    expect(feedUrl("stable", "http://[::1]:8787")).toBe("http://[::1]:8787/update/stable/")
    expect(feedUrl("stable", "http://example.test")).toBe("https://novadeck.dev/update/stable/")
    expect(feedUrl("stable", "not an address")).toBe("https://novadeck.dev/update/stable/")
  })

  it("says why the check runs and what copy makes it, and nothing else", () => {
    expect(checkHeaders("launch", facts)).toEqual({
      "x-novadeck-check": "launch",
      "x-novadeck-version": "1.4.0",
      "x-novadeck-build": "installed",
    })
  })

  it("adds the copy's age and setup to a launch check, given them", () => {
    expect(checkHeaders("launch", facts, { age: "2-7", setup: "found" })).toEqual({
      "x-novadeck-check": "launch",
      "x-novadeck-version": "1.4.0",
      "x-novadeck-build": "installed",
      "x-novadeck-age": "2-7",
      "x-novadeck-setup": "found",
    })
  })

  it("leaves the setup out where the runner never said it, and both off other checks", () => {
    expect(checkHeaders("launch", facts, { age: "old", setup: undefined })).toEqual(
      expect.objectContaining({ "x-novadeck-age": "old" }),
    )
    expect(checkHeaders("launch", facts, { age: "old", setup: undefined })).not.toHaveProperty(
      "x-novadeck-setup",
    )
    for (const reason of ["interval", "switch", "retry"] as const)
      expect(Object.keys(checkHeaders(reason, facts, { age: "0", setup: "none" }))).toEqual([
        "x-novadeck-check",
        "x-novadeck-version",
        "x-novadeck-build",
      ])
  })

  it("leaves out a version that is not plain text", () => {
    expect(checkHeaders("retry", { ...facts, version: "1.4.0\ny" })).toEqual({
      "x-novadeck-check": "retry",
      "x-novadeck-build": "installed",
    })
  })

  // The library's own per-copy ID is kept off by a patch to it; the real, patched library
  // is asked, so a new version without the patch fails here rather than sending the ID.
  it("sends the update library's per-copy ID with no check, the website's or GitHub's", async () => {
    const require = createRequire(import.meta.url)
    const out = dirname(require.resolve("electron-updater"))
    const { AppUpdater } = require(join(out, "AppUpdater.js")) as {
      AppUpdater: {
        prototype: {
          computeFinalHeaders(this: unknown, headers: Record<string, string>): unknown
          getUpdateInfoAndProvider(this: unknown): Promise<unknown>
        }
      }
    }
    const sent = async (requestHeaders: Record<string, string> | null) => {
      let headers: unknown
      const client = {
        setRequestHeaders: (value: unknown) => void (headers = value),
        getLatestVersion: () => Promise.resolve({ version: "1.5.0" }),
      }
      await AppUpdater.prototype.getUpdateInfoAndProvider.call({
        app: { whenReady: () => Promise.resolve() },
        clientPromise: Promise.resolve(client),
        stagingUserIdPromise: {
          value: Promise.resolve("6c1f5e1e-1111-4222-8333-944455556666"),
        },
        computeFinalHeaders: AppUpdater.prototype.computeFinalHeaders,
        requestHeaders,
      })
      return headers
    }

    expect(await sent(checkHeaders("launch", facts))).toEqual(checkHeaders("launch", facts))
    expect(await sent(null)).toEqual({})
    // Nor does the header appear anywhere else in the library, to be sent by another path.
    const files = readdirSync(out, {
      recursive: true,
      encoding: "utf8",
    }).filter((file) => file.endsWith(".js"))
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      expect(readFileSync(join(out, file), "utf8"), file).not.toContain("x-user-staging-id")
    }
  })
})

describe("electron-updater's requests going quiet", () => {
  // Electron's `net` requests have no "socket" event, which the library's own timeout waits
  // for, so a patch gives its Electron executor one that runs on the request's events. The
  // real, patched executor is asked, with requests standing in for Electron's.
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  class Request extends EventEmitter {
    aborted = false
    abort(): void {
      this.aborted = true
      this.emit("abort")
    }
    end(): void {}
  }

  type Executor = {
    createRequest: () => Request
    download(
      url: URL,
      destination: string,
      options: { cancellationToken: unknown },
    ): Promise<string>
    addTimeOutHandler(request: Request, callback: (error: Error) => void, timeout: number): void
  }

  const executor = (): { executor: Executor; token: () => unknown; requests: Request[] } => {
    const require = createRequire(import.meta.url)
    const out = dirname(require.resolve("electron-updater"))
    const { ElectronHttpExecutor } = require(join(out, "electronHttpExecutor.js")) as {
      ElectronHttpExecutor: new () => Executor
    }
    const { CancellationToken } = createRequire(join(out, "index.js"))("builder-util-runtime") as {
      CancellationToken: new () => unknown
    }
    const requests: Request[] = []
    const made = new ElectronHttpExecutor()
    made.createRequest = () => {
      const request = new Request()
      requests.push(request)
      return request
    }
    return { executor: made, token: () => new CancellationToken(), requests }
  }

  context("when a download hears nothing back", () => {
    it("fails it after a minute and aborts its request", async () => {
      const { executor: made, token, requests } = executor()
      let outcome: string | undefined
      void made
        .download(
          new URL("https://github.com/owner/repo/releases/download/v1.7.28/Novadeck.zip"),
          join(tmpdir(), "novadeck-never-written.zip"),
          { cancellationToken: token() },
        )
        .then(
          () => (outcome = "downloaded"),
          (error: Error) => (outcome = error.message),
        )

      await vi.advanceTimersByTimeAsync(59_000)
      expect(outcome).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(outcome).toBe("Request timed out")
      expect(requests.map((request) => request.aborted)).toEqual([true])
    })
  })

  context("when the body stops coming", () => {
    it("lets a slow body run, and fails one quiet for a minute", () => {
      const { executor: made } = executor()
      const request = new Request()
      const failures: Error[] = []
      made.addTimeOutHandler(request, (error) => failures.push(error), 60_000)
      const response = new EventEmitter()
      request.emit("response", response)

      // A byte every 50 seconds, for over four minutes, is slow but alive.
      for (let chunk = 0; chunk < 5; chunk += 1) {
        vi.advanceTimersByTime(50_000)
        response.emit("data", Buffer.alloc(1))
      }
      expect(failures).toEqual([])
      vi.advanceTimersByTime(60_000)
      expect(failures.map((error) => error.message)).toEqual(["Request timed out"])
      expect(request.aborted).toBe(true)
    })
  })

  context("when the request finished or was aborted", () => {
    it("leaves it alone", () => {
      const { executor: made } = executor()
      const finished = new Request()
      const aborted = new Request()
      const failures: Error[] = []
      for (const request of [finished, aborted])
        made.addTimeOutHandler(request, (error) => failures.push(error), 60_000)
      const response = new EventEmitter()
      finished.emit("response", response)
      response.emit("end")
      // As a redirect does, to make a new request in its place.
      aborted.abort()

      vi.advanceTimersByTime(10 * 60_000)
      expect(failures).toEqual([])
    })
  })
})

describe("checking through novadeck.dev", () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  const checking = (
    options: {
      channel?: UpdateChannel
      mode?: UpdateMode
      build?: CheckFacts["build"]
      failedVersion?: string
      site?: string
      launch?: CheckFacts["launch"]
    } = {},
  ) => {
    const updater = new FakeUpdater()
    const logged: string[] = []
    const offered: string[] = []
    const checks = checkForUpdates(updater as unknown as Updater, {
      mode: options.mode ?? "install",
      channel: options.channel ?? "stable",
      feed: {
        repository,
        facts: { ...facts, build: options.build ?? "installed", launch: options.launch },
        site: options.site,
      },
      failedVersion: options.failedVersion,
      offer: (offer) => void offered.push(`${offer.kind} ${offer.version}`),
      installFailed: () => {},
      log: (message) => void logged.push(message),
    })
    return { updater, logged, offered, ...checks }
  }

  it("checks the channel's address, saying it is the launch's check", async () => {
    const { updater } = checking({ channel: "experimental" })
    await vi.advanceTimersByTimeAsync(firstCheckMs)
    expect(updater.seen).toEqual([
      {
        feed: generic("https://novadeck.dev/update/experimental/"),
        headers: expect.objectContaining({ "x-novadeck-check": "launch" }),
      },
    ])
  })

  context("the day's first launch check", () => {
    // What the launch's facts give each check, and the days marked as told.
    const day = (answer: { setupMs?: number } = {}) => {
      const sent: string[] = []
      const told: LaunchFacts = {
        age: "1",
        setup: "found",
        sent: () => void sent.push("2026-12-02"),
      }
      const launch = () =>
        answer.setupMs === undefined
          ? Promise.resolve(told)
          : new Promise<LaunchFacts>((resolve) => setTimeout(() => resolve(told), answer.setupMs))
      return { sent, launch }
    }

    it("tells the copy's age and setup, and marks the day once novadeck.dev answered", async () => {
      const { sent, launch } = day()
      const { updater } = checking({ launch })
      await vi.advanceTimersByTimeAsync(firstCheckMs)
      expect(updater.seen[0]?.headers).toEqual(
        expect.objectContaining({
          "x-novadeck-check": "launch",
          "x-novadeck-age": "1",
          "x-novadeck-setup": "found",
        }),
      )
      expect(sent).toEqual(["2026-12-02"])
    })

    it("waits for the runner's look before checking", async () => {
      const { launch } = day({ setupMs: 3_000 })
      const { updater } = checking({ launch })
      await vi.advanceTimersByTimeAsync(firstCheckMs)
      expect(updater.seen).toEqual([])
      await vi.advanceTimersByTimeAsync(3_000)
      expect(updater.seen[0]?.headers).toEqual(
        expect.objectContaining({ "x-novadeck-setup": "found" }),
      )
    })

    it("adds nothing on a day already told", async () => {
      const { updater } = checking({ launch: () => Promise.resolve(undefined) })
      await vi.advanceTimersByTimeAsync(firstCheckMs)
      expect(updater.seen[0]?.headers).not.toHaveProperty("x-novadeck-age")
      expect(updater.seen[0]?.headers).not.toHaveProperty("x-novadeck-setup")
    })

    it("leaves the day untold when novadeck.dev failed, and tells GitHub nothing", async () => {
      const { sent, launch } = day()
      const { updater } = checking({ launch })
      updater.failFeed = (feed) => feed?.provider === "generic"
      await vi.advanceTimersByTimeAsync(firstCheckMs)
      expect(updater.seen.map(({ feed }) => feed)).toEqual([
        generic("https://novadeck.dev/update/stable/"),
        github,
      ])
      expect(updater.seen[1]?.headers).toBeNull()
      expect(sent).toEqual([])
    })

    it("stays the launch's check when the channel is switched before it", async () => {
      const { sent, launch } = day()
      const { updater, setChannel } = checking({ launch })
      setChannel("experimental")
      await vi.advanceTimersByTimeAsync(switchCheckMs)
      expect(updater.seen[0]?.headers).toEqual(
        expect.objectContaining({ "x-novadeck-check": "launch", "x-novadeck-age": "1" }),
      )
      expect(sent).toEqual(["2026-12-02"])
      // The launch's timer was replaced: no second launch check follows.
      await vi.advanceTimersByTimeAsync(firstCheckMs)
      expect(updater.seen).toHaveLength(1)
      setChannel("stable")
      await vi.advanceTimersByTimeAsync(switchCheckMs)
      expect(updater.seen[1]?.headers).toEqual(
        expect.objectContaining({ "x-novadeck-check": "switch" }),
      )
      expect(updater.seen[1]?.headers).not.toHaveProperty("x-novadeck-age")
    })

    it("asks nothing of the launch's facts for the schedule's checks", async () => {
      let asked = 0
      const launch = () => {
        asked += 1
        return Promise.resolve(undefined)
      }
      const { updater } = checking({ launch })
      await vi.advanceTimersByTimeAsync(firstCheckMs + checkIntervalMs)
      expect(updater.seen).toHaveLength(2)
      expect(asked).toBe(1)
    })

    it("checks all the same when the launch's facts fail", async () => {
      const { updater } = checking({ launch: () => Promise.reject(new Error("broken")) })
      await vi.advanceTimersByTimeAsync(firstCheckMs)
      expect(updater.seen[0]?.headers).toEqual(
        expect.objectContaining({ "x-novadeck-check": "launch" }),
      )
    })
  })

  context("the files an update names", () => {
    const downloads = "https://github.com/novadeck-org/novadeck/releases/download/v1.5.0/"
    // Both the website and GitHub answer a check with these files.
    const found = async (files: unknown, options: { site?: string } = {}) => {
      const run = checking(options)
      run.updater.newest = () => "1.5.0"
      const emit = run.updater.emit.bind(run.updater)
      run.updater.emit = (event: string | symbol, ...args: unknown[]) =>
        emit(event, ...(event === "update-available" ? [{ version: "1.5.0", files }] : args))
      await vi.advanceTimersByTimeAsync(firstCheckMs)
      return run
    }

    it("downloads files at GitHub's release downloads", async () => {
      const { updater, logged } = await found([
        { url: `${downloads}novadeck-linux-x86_64.AppImage` },
        { url: `${downloads}novadeck-win-x64-setup.exe` },
      ])
      expect(updater.downloads).toHaveLength(1)
      expect(logged).toEqual([])
    })

    it("refuses a file anywhere else, and offers the release page instead", async () => {
      const urls = [
        "https://novadeck.dev/update/stable/novadeck.AppImage",
        "https://github.com/evil/novadeck/releases/download/v1.5.0/x.AppImage",
        "https://github.com/novadeck-org/novadeck/releases/latest/download/x.AppImage",
        "https://github.com.evil.test/novadeck-org/novadeck/releases/download/v1/x",
        "http://github.com/novadeck-org/novadeck/releases/download/v1.5.0/x",
        "https://github.com/novadeck-org/novadeck/releases/download/../../../evil/x",
        "https://user@github.com/novadeck-org/novadeck/releases/download/v1.5.0/x",
      ]
      await Promise.all(
        urls.map(async (url) => {
          const { updater, offered, logged } = await found([{ url: `${downloads}ok.exe` }, { url }])
          expect(updater.downloads, url).toHaveLength(0)
          expect(offered, url).toEqual(["available 1.5.0"])
          expect(logged, url).toContain(
            "The update to 1.5.0 names a file outside GitHub's release downloads.",
          )
        }),
      )
    })

    it("refuses an answer that names no usable file", async () => {
      // The fake adds GitHub's file to an answer without a `files` key only.
      await Promise.all(
        [[], undefined, "x", [{}], [{ url: 3 }], [null]].map(async (files) => {
          const run = await found(files)
          expect(run.updater.downloads, JSON.stringify(files)).toHaveLength(0)
        }),
      )
    })

    it("asks GitHub itself at once when the website's answer is refused", async () => {
      const run = checking()
      run.updater.newest = () => "1.5.0"
      // The website's answer names a relative file; GitHub's is the default, on its own.
      const emit = run.updater.emit.bind(run.updater)
      run.updater.emit = (event: string | symbol, ...args: unknown[]) =>
        emit(
          event,
          ...(run.updater.feed?.provider === "generic" && event === "update-available"
            ? [{ version: "1.5.0", files: [{ url: "novadeck.AppImage" }] }]
            : args),
        )
      await vi.advanceTimersByTimeAsync(firstCheckMs)
      expect(run.updater.seen.map(({ feed }) => feed?.provider)).toEqual(["generic", "github"])
      expect(run.updater.downloads).toHaveLength(1)
      expect(run.offered).toEqual([])
    })

    it("offers the release page when GitHub's answer is refused too", async () => {
      const run = checking()
      run.updater.newest = () => "1.5.0"
      const emit = run.updater.emit.bind(run.updater)
      run.updater.emit = (event: string | symbol) =>
        emit(event, { version: "1.5.0", files: [{ url: "https://example.test/x.AppImage" }] })
      await vi.advanceTimersByTimeAsync(firstCheckMs)
      expect(run.updater.seen.map(({ feed }) => feed?.provider)).toEqual(["generic", "github"])
      expect(run.updater.downloads).toHaveLength(0)
      expect(run.offered).toEqual(["available 1.5.0"])
    })

    it("compares the owner and repository without regard to case", async () => {
      const run = await found([
        { url: "https://github.com/Novadeck-Org/NovaDeck/releases/download/v1.5.0/x.AppImage" },
      ])
      expect(run.updater.downloads).toHaveLength(1)
    })

    it("takes a file at the address of NOVADECK_UPDATE_URL only on this computer", async () => {
      const site = "http://127.0.0.1:8787"
      const local = [{ url: "http://127.0.0.1:8787/update/stable/novadeck.AppImage" }]
      expect((await found(local, { site })).updater.downloads).toHaveLength(1)
      expect((await found(local)).updater.downloads).toHaveLength(0)
      const offsite = [{ url: "https://example.test/novadeck.AppImage" }]
      expect((await found(offsite, { site })).updater.downloads).toHaveLength(0)
    })

    it("resolves a bare name against the release when GitHub answered", async () => {
      const run = checking()
      run.updater.failFeed = (feed) => feed?.provider === "generic"
      await vi.advanceTimersByTimeAsync(firstCheckMs)
      run.updater.emit("update-available", {
        version: "1.5.0",
        files: [{ url: "novadeck-linux-x86_64.AppImage" }],
      })
      expect(run.updater.downloads).toHaveLength(1)
    })
  })

  it("names the trigger of each check: launch, schedule and channel switch", async () => {
    const { updater, setChannel } = checking()
    const reasons = (): (string | undefined)[] =>
      updater.seen.map(
        ({ headers }) => (headers as Record<string, string> | null)?.["x-novadeck-check"],
      )
    await vi.advanceTimersByTimeAsync(firstCheckMs)
    await vi.advanceTimersByTimeAsync(checkIntervalMs)
    setChannel("experimental")
    await vi.advanceTimersByTimeAsync(switchCheckMs)
    updater.downloadResult = () => Promise.reject(new Error("disk full"))
    updater.emit("update-available", { version: "1.5.0" })
    await vi.advanceTimersByTimeAsync(retryCheckMs)
    // The retry is for a download from novadeck.dev, so it goes to GitHub, without headers.
    expect(reasons()).toEqual(["launch", "interval", "switch", undefined])
  })

  it("follows a channel switch with the new channel's address", async () => {
    const { updater, setChannel } = checking()
    await vi.advanceTimersByTimeAsync(firstCheckMs)
    setChannel("experimental")
    await vi.advanceTimersByTimeAsync(switchCheckMs)
    setChannel("stable")
    await vi.advanceTimersByTimeAsync(switchCheckMs)
    expect(updater.seen.map(({ feed }) => feed)).toEqual([
      generic("https://novadeck.dev/update/stable/"),
      generic("https://novadeck.dev/update/experimental/"),
      generic("https://novadeck.dev/update/stable/"),
    ])
  })

  it("checks a portable copy the same way, saying it is portable", async () => {
    const { updater } = checking({ mode: "tell", build: "portable" })
    await vi.advanceTimersByTimeAsync(firstCheckMs)
    expect(updater.seen).toHaveLength(1)
    expect(updater.seen[0]?.headers).toEqual(
      expect.objectContaining({ "x-novadeck-build": "portable" }),
    )
  })

  it("sends only its own three headers", async () => {
    const { updater } = checking()
    await vi.advanceTimersByTimeAsync(firstCheckMs)
    expect(Object.keys(updater.seen[0]?.headers as object).toSorted()).toEqual([
      "x-novadeck-build",
      "x-novadeck-check",
      "x-novadeck-version",
    ])
  })

  it("starts no GitHub check when the schedule ended during the novadeck.dev one", async () => {
    const { updater, stop, logged } = checking()
    updater.failFeed = (feed) => feed?.provider === "generic"
    updater.checkForUpdates = () => {
      updater.checks += 1
      stop()
      updater.emit("error", new Error("unreachable"))
      return Promise.reject(new Error("unreachable"))
    }
    await vi.advanceTimersByTimeAsync(firstCheckMs)
    expect(updater.checks).toBe(1)
    expect(logged).not.toContain("The update check through novadeck.dev failed; trying GitHub.")
  })

  it("logs the error of a download under way, not taking it for the check's", async () => {
    const { updater, logged } = checking()
    await vi.advanceTimersByTimeAsync(firstCheckMs)
    updater.downloadResult = () => new Promise(() => {})
    updater.emit("update-available", { version: "1.5.0" })
    let finish: () => void = () => {}
    updater.checkForUpdates = () => new Promise<void>((resolve) => (finish = resolve))
    await vi.advanceTimersByTimeAsync(checkIntervalMs)
    updater.emit("error", new Error("the download broke"))
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(logged).toEqual(["The update check failed."])
  })

  it("logs only the fallback line when a check through novadeck.dev fails during a download", async () => {
    const { updater, logged } = checking()
    await vi.advanceTimersByTimeAsync(firstCheckMs)
    updater.downloadResult = () => new Promise(() => {})
    updater.emit("update-available", { version: "1.5.0" })
    updater.failFeed = (feed) => feed?.provider === "generic"
    await vi.advanceTimersByTimeAsync(checkIntervalMs)
    expect(logged).toEqual(["The update check through novadeck.dev failed; trying GitHub."])
  })

  it("checks the new channel at once when it was switched to during a check", async () => {
    const { updater, offered, setChannel } = checking({
      mode: "tell",
      channel: "stable",
    })
    updater.checkForUpdates = () => {
      updater.checks += 1
      const experimental = updater.allowPrerelease
      return new Promise((resolve) =>
        setTimeout(() => {
          updater.emit("update-available", {
            version: experimental ? "1.6.0" : "1.5.0",
          })
          resolve(undefined)
        }, 3000),
      )
    }
    await vi.advanceTimersByTimeAsync(firstCheckMs + 100)
    setChannel("experimental")
    await vi.advanceTimersByTimeAsync(10_000)
    expect(offered).toEqual(["available 1.6.0"])
    expect(updater.checks).toBe(2)
  })

  it("sends only the first retry of a version to GitHub, then checks through the website again", async () => {
    const { updater } = checking()
    updater.downloadResult = () => Promise.reject(new Error("offline"))
    updater.newest = () => "1.5.0"
    await vi.advanceTimersByTimeAsync(firstCheckMs)
    await vi.advanceTimersByTimeAsync(retryCheckMs)
    const site = generic("https://novadeck.dev/update/stable/")
    // The second failure of the version is not pinned to GitHub: the schedule uses the website.
    await vi.advanceTimersByTimeAsync(checkIntervalMs * 2)
    expect(updater.seen.map(({ feed }) => feed)).toEqual([site, github, site, site])
  })

  context("when the website's answer lags GitHub's", () => {
    // The website names 1.5.0 while GitHub already has 1.6.0.
    const lagging = (feed: Parameters<Updater["setFeedURL"]>[0] | undefined): string =>
      feed?.provider === "generic" ? "1.5.0" : "1.6.0"

    it("does not step back to the older release after taking GitHub's", async () => {
      const { updater } = checking({ channel: "experimental" })
      const taken: (string | undefined)[] = []
      updater.downloadResult = () => {
        taken.push(updater.newest(updater.feed))
        return Promise.resolve()
      }
      updater.newest = lagging
      updater.failFeed = (feed) => feed?.provider === "generic" && updater.checks === 1
      await vi.advanceTimersByTimeAsync(firstCheckMs)
      await vi.advanceTimersByTimeAsync(checkIntervalMs * 3)
      expect(taken).toEqual(["1.6.0"])
    })

    it("does not offer the older release again in tell mode", async () => {
      const { updater, offered } = checking({
        mode: "tell",
        channel: "experimental",
      })
      updater.newest = lagging
      updater.failFeed = (feed) => feed?.provider === "generic" && updater.checks === 1
      await vi.advanceTimersByTimeAsync(firstCheckMs)
      await vi.advanceTimersByTimeAsync(checkIntervalMs * 2)
      expect(offered).toEqual(["available 1.6.0"])
    })

    it("leaves the newer download alone when the older release was withdrawn", async () => {
      const { updater, offered } = checking({ channel: "experimental" })
      const downloads: (string | undefined)[] = []
      updater.downloadResult = () => {
        const version = updater.newest(updater.feed)
        downloads.push(version)
        return version === "1.5.0" ? Promise.reject(new Error("404")) : Promise.resolve()
      }
      updater.newest = lagging
      await vi.advanceTimersByTimeAsync(firstCheckMs)
      await vi.advanceTimersByTimeAsync(retryCheckMs)
      await vi.advanceTimersByTimeAsync(checkIntervalMs * 3)
      expect(downloads).toEqual(["1.5.0", "1.6.0"])
      expect(offered.filter((offer) => offer.endsWith(" 1.5.0"))).toEqual([])
    })

    it("takes an older answer from the stable site, which relays GitHub's file live", async () => {
      const { updater } = checking()
      const taken: (string | undefined)[] = []
      updater.downloadResult = () => {
        taken.push(updater.newest(updater.feed))
        return Promise.resolve()
      }
      let version = "1.6.0"
      updater.newest = () => version
      await vi.advanceTimersByTimeAsync(firstCheckMs)
      version = "1.5.0"
      await vi.advanceTimersByTimeAsync(checkIntervalMs)
      expect(taken).toEqual(["1.6.0", "1.5.0"])
    })

    it("takes an older answer from GitHub, as a withdrawn release leaves it", async () => {
      const { updater } = checking({ channel: "experimental" })
      const taken: (string | undefined)[] = []
      updater.downloadResult = () => {
        taken.push(updater.newest(updater.feed))
        return Promise.resolve()
      }
      let version = "1.6.0"
      updater.newest = () => version
      await vi.advanceTimersByTimeAsync(firstCheckMs)
      version = "1.5.0"
      updater.failFeed = (feed) => feed?.provider === "generic"
      await vi.advanceTimersByTimeAsync(checkIntervalMs)
      expect(taken).toEqual(["1.6.0", "1.5.0"])
    })

    it("takes the site's older experimental answer once its trust window has passed", async () => {
      const { updater } = checking({ channel: "experimental" })
      const taken: (string | undefined)[] = []
      updater.downloadResult = () => {
        taken.push(updater.newest(updater.feed))
        return Promise.resolve()
      }
      let version = "1.6.0"
      updater.newest = () => version
      await vi.advanceTimersByTimeAsync(firstCheckMs)
      version = "1.5.0"
      await vi.advanceTimersByTimeAsync(experimentalTrustMs - checkIntervalMs * 2)
      expect(taken).toEqual(["1.6.0"])
      await vi.advanceTimersByTimeAsync(checkIntervalMs * 3)
      expect(taken).toEqual(["1.6.0", "1.5.0"])
    })

    it("drops the answer of a check made for a channel left meanwhile", async () => {
      const { updater, offered, setChannel } = checking({
        mode: "tell",
        channel: "experimental",
      })
      updater.checkForUpdates = () => {
        updater.checks += 1
        const experimental = updater.allowPrerelease
        return new Promise((resolve) =>
          setTimeout(() => {
            updater.emit("update-available", {
              version: experimental ? "1.6.0" : "1.5.0",
            })
            resolve(undefined)
          }, 1000),
        )
      }
      await vi.advanceTimersByTimeAsync(firstCheckMs + 500)
      setChannel("stable")
      await vi.advanceTimersByTimeAsync(500)
      expect(offered).toEqual([])
    })

    it("takes the older release of the other channel after a switch", async () => {
      const { updater, setChannel } = checking({ channel: "experimental" })
      const taken: (string | undefined)[] = []
      updater.downloadResult = () => {
        taken.push(updater.newest(updater.feed))
        return Promise.resolve()
      }
      updater.newest = (feed) =>
        feed === undefined ? undefined : updater.allowPrerelease ? "1.6.0" : "1.5.0"
      await vi.advanceTimersByTimeAsync(firstCheckMs)
      setChannel("stable")
      await vi.advanceTimersByTimeAsync(switchCheckMs)
      expect(taken).toEqual(["1.6.0", "1.5.0"])
    })
  })

  it("makes a retry for a release that could not be prepared through the website, saying so", async () => {
    const updater = new FakeUpdater()
    checkForUpdates(updater as unknown as Updater, {
      mode: "install",
      channel: "stable",
      feed: { repository, facts },
      prepare: () => Promise.reject(new Error("no space")),
      rejected: () => false,
      offer: () => {},
      installFailed: () => {},
      log: () => {},
    })
    await vi.advanceTimersByTimeAsync(firstCheckMs)
    updater.emit("update-downloaded", {
      version: "1.5.0",
      downloadedFile: "/tmp/update.zip",
    })
    await vi.advanceTimersByTimeAsync(retryCheckMs)
    expect(updater.seen.at(-1)?.feed).toEqual(generic("https://novadeck.dev/update/stable/"))
    expect(updater.seen.at(-1)?.headers).toEqual(
      expect.objectContaining({ "x-novadeck-check": "retry" }),
    )
  })

  it("logs a failed novadeck.dev check once, as it falls back", async () => {
    const { updater, logged } = checking()
    updater.failFeed = (feed) => feed?.provider === "generic"
    await vi.advanceTimersByTimeAsync(firstCheckMs)
    expect(logged).toEqual(["The update check through novadeck.dev failed; trying GitHub."])
  })

  it("makes the same check against GitHub at once when novadeck.dev fails, then returns", async () => {
    const { updater, logged } = checking({ channel: "experimental" })
    updater.failFeed = (feed) => feed?.provider === "generic"
    await vi.advanceTimersByTimeAsync(firstCheckMs)
    expect(updater.seen.map(({ feed }) => feed)).toEqual([
      generic("https://novadeck.dev/update/experimental/"),
      github,
    ])
    expect(updater.seen[1]?.headers).toBeNull()
    expect(updater.allowPrerelease).toBe(true)
    expect(logged).toContain("The update check through novadeck.dev failed; trying GitHub.")
    updater.failFeed = () => false
    await vi.advanceTimersByTimeAsync(checkIntervalMs)
    expect(updater.seen.map(({ feed }) => feed).slice(2)).toEqual([
      generic("https://novadeck.dev/update/experimental/"),
    ])
  })

  it("keeps no headers on the updater once a check is done", async () => {
    const { updater } = checking()
    await vi.advanceTimersByTimeAsync(firstCheckMs)
    expect(updater.requestHeaders).toBeNull()
  })

  it("sends a download's headers to no one", async () => {
    const { updater } = checking()
    let headers: unknown = "unset"
    updater.downloadResult = () => {
      headers = updater.requestHeaders
      return Promise.resolve()
    }
    updater.checkForUpdates = () => {
      updater.emit("update-available", { version: "1.5.0" })
      return Promise.resolve()
    }
    await vi.advanceTimersByTimeAsync(firstCheckMs)
    expect(headers).toBeNull()
  })

  it("retries a download that failed from novadeck.dev against GitHub, then returns", async () => {
    const { updater } = checking()
    await vi.advanceTimersByTimeAsync(firstCheckMs)
    updater.downloadResult = () => Promise.reject(new Error("redirect broke"))
    updater.emit("update-available", { version: "1.5.0" })
    await vi.advanceTimersByTimeAsync(retryCheckMs)
    expect(updater.seen.map(({ feed }) => feed)).toEqual([
      generic("https://novadeck.dev/update/stable/"),
      github,
    ])
    await vi.advanceTimersByTimeAsync(checkIntervalMs)
    expect(updater.seen[2]?.feed).toEqual(generic("https://novadeck.dev/update/stable/"))
  })

  it("makes only one check at a time", async () => {
    const { updater } = checking()
    let finish: () => void = () => {}
    updater.checkForUpdates = () => {
      updater.checks += 1
      return new Promise<void>((resolve) => (finish = resolve))
    }
    await vi.advanceTimersByTimeAsync(firstCheckMs + checkIntervalMs)
    expect(updater.checks).toBe(1)
    finish()
  })
})
