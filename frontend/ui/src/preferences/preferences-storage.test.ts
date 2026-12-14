import { afterEach } from "vitest"

import { describe, expect, it } from "../test"
import {
  preferencesFrom,
  preferencesStorageKey,
  readPreferences,
  writePreferences,
} from "./preferences-storage"

afterEach(() => localStorage.removeItem(preferencesStorageKey))

const save = (theme: unknown): void =>
  localStorage.setItem(
    preferencesStorageKey,
    JSON.stringify({ appearance: { theme, scheme: "dark" } }),
  )

describe("readPreferences", () => {
  it("keeps the id of a theme the app does not know through a read and a save", () => {
    save("ember")

    writePreferences({ ...readPreferences(), fontSize: 15 })

    const saved = JSON.parse(localStorage.getItem(preferencesStorageKey)!)
    expect(saved.appearance).toEqual({ theme: "ember", scheme: "dark" })
    expect(readPreferences().appearance.theme).toBe("ember")
  })

  it("gives a malformed theme id the default theme", () => {
    for (const theme of ["Ember", "ember!", "", 3, null]) {
      save(theme)

      expect(readPreferences().appearance).toEqual({ theme: "coolant", scheme: "dark" })
    }
  })

  it("reads preferences saved with the old Project windows switch, and leaves the switch out", () => {
    localStorage.setItem(
      preferencesStorageKey,
      JSON.stringify({ fontSize: 14, sound: false, projectWindows: true }),
    )

    expect(readPreferences()).toMatchObject({ fontSize: 14, sound: false })
    expect(readPreferences()).not.toHaveProperty("projectWindows")
  })

  it("reads the sound setting, and keeps a volume within 0 and 1", () => {
    expect(readPreferences()).toMatchObject({ sound: true, soundVolume: 0.6 })
    for (const [saved, volume] of [
      [0.25, 0.25],
      [3, 1],
      [-1, 0],
      ["loud", 0.6],
      [null, 0.6],
    ] as const) {
      localStorage.setItem(
        preferencesStorageKey,
        JSON.stringify({ sound: false, soundVolume: saved }),
      )

      expect(readPreferences()).toMatchObject({ sound: false, soundVolume: volume })
    }
  })

  it("keeps a saved text size in range, brings one out of range to the nearest, and defaults a non-number", () => {
    expect(readPreferences().fontSize).toBe(13)
    for (const [saved, size] of [
      [12, 12],
      [13, 13],
      [15, 15],
      [10, 10],
      [32, 32],
      [9, 10],
      [-4, 10],
      [33, 32],
      [500, 32],
      [14.4, 14],
      ["20", 13],
      [null, 13],
    ] as const) {
      localStorage.setItem(preferencesStorageKey, JSON.stringify({ fontSize: saved }))

      expect(readPreferences().fontSize).toBe(size)
    }
  })

  it("keeps a saved terminal font family, and reads anything else as the bundled font", () => {
    expect(readPreferences().fontFamily).toBe("")
    for (const [saved, family] of [
      ["Fira Code", "Fira Code"],
      ["  Menlo  ", "Menlo"],
      ["", ""],
      ["Bad\nName", ""],
      ["x".repeat(201), ""],
      [3, ""],
      [null, ""],
    ] as const) {
      localStorage.setItem(preferencesStorageKey, JSON.stringify({ fontFamily: saved }))

      expect(readPreferences().fontFamily).toBe(family)
    }
  })

  it("keeps a line width the person picked, and fills the pane for anyone who never did", () => {
    expect(readPreferences().terminalWidth).toBeUndefined()
    for (const [saved, width] of [
      [{ terminalWidth: 80 }, 80],
      [{ terminalWidth: 120 }, 120],
      [{ terminalWidth: "fill" }, "fill"],
      [{ terminalWidth: 121 }, undefined],
      [{ terminalWidth: "80" }, undefined],
      // The first build saved its default, 120, with any change: no pick. Any other was one.
      [{ terminalColumns: 120 }, undefined],
      [{ terminalColumns: 160 }, 160],
      [{ terminalColumns: "fill" }, "fill"],
      [{ terminalColumns: 160, terminalWidth: 120 }, 120],
    ] as const) {
      localStorage.setItem(preferencesStorageKey, JSON.stringify(saved))

      expect(readPreferences().terminalWidth).toBe(width)
    }
  })

  it("saves no line width until the person picks one, and none under the first build's name", () => {
    localStorage.setItem(preferencesStorageKey, JSON.stringify({ terminalColumns: 120 }))
    writePreferences(readPreferences())

    const saved = JSON.parse(localStorage.getItem(preferencesStorageKey)!) as object
    expect(saved).not.toHaveProperty("terminalWidth")
    expect(saved).not.toHaveProperty("terminalColumns")
  })

  it("follows the theme's sound unless a sound the app has is saved", () => {
    expect(readPreferences().soundChoice).toBe("theme")
    for (const [saved, choice] of [
      ["beam", "beam"],
      ["theme", "theme"],
      ["removed", "theme"],
      [3, "theme"],
      [null, "theme"],
    ] as const) {
      localStorage.setItem(preferencesStorageKey, JSON.stringify({ soundChoice: saved }))

      expect(readPreferences().soundChoice).toBe(choice)
    }
  })

  it("keeps agent avatars off unless they were switched on", () => {
    expect(readPreferences().agentAvatars).toBe(false)
    localStorage.setItem(preferencesStorageKey, JSON.stringify({ agentAvatars: "yes" }))
    expect(readPreferences().agentAvatars).toBe(false)
    localStorage.setItem(preferencesStorageKey, JSON.stringify({ agentAvatars: true }))
    expect(readPreferences().agentAvatars).toBe(true)
  })

  it("opens toasts beside their tab unless that was turned off, for people who never chose", () => {
    expect(readPreferences().toastBeside).toBe(true)
    localStorage.setItem(preferencesStorageKey, JSON.stringify({ notifyNeeds: true }))
    expect(readPreferences().toastBeside).toBe(true)
    localStorage.setItem(preferencesStorageKey, JSON.stringify({ toastBeside: "no" }))
    expect(readPreferences().toastBeside).toBe(true)
    localStorage.setItem(preferencesStorageKey, JSON.stringify({ toastBeside: false }))
    expect(readPreferences().toastBeside).toBe(false)
  })

  it("keeps Keep awake off unless it was turned on", () => {
    expect(readPreferences().stayAwake).toBe(false)
    localStorage.setItem(preferencesStorageKey, JSON.stringify({ stayAwake: "yes" }))
    expect(readPreferences().stayAwake).toBe(false)
    localStorage.setItem(preferencesStorageKey, JSON.stringify({ stayAwake: true }))
    expect(readPreferences().stayAwake).toBe(true)
  })

  describe("the cup's choice", () => {
    const now = 1_700_000_000_000
    const read = (saved: unknown, stayAwake = true) =>
      preferencesFrom({ stayAwake, stayAwakeFor: saved } as never, now).stayAwakeFor

    it("is none by default, that is, while agents work", () => {
      expect(readPreferences().stayAwakeFor).toBeNull()
    })

    it("keeps a time still ahead, with the hours it was picked for", () => {
      expect(read({ until: now + 1 })).toEqual({ until: now + 1 })
      expect(read({ until: now + 3_600_000, hours: 1 })).toEqual({
        until: now + 3_600_000,
        hours: 1,
      })
      expect(read({ until: now + 3_600_000, hours: 2 })).toEqual({ until: now + 3_600_000 })
    })

    it("keeps no end, until the person turns it off", () => {
      expect(read({ until: null })).toEqual({ until: null })
      expect(read({ until: null, hours: 3 })).toEqual({ until: null })
    })

    it("reads a time that has passed as none", () => {
      expect(read({ until: now })).toBeNull()
      expect(read({ until: now - 5000, hours: 1 })).toBeNull()
    })

    it("reads anything else as none", () => {
      for (const bad of [
        undefined,
        null,
        1,
        "soon",
        [],
        {},
        { until: "5" },
        { until: Number.NaN },
        { until: Infinity },
        { until: now + 0.5 },
        { hours: 1 },
      ])
        expect(read(bad)).toBeNull()
    })

    it("is kept only while the switch is on", () => {
      expect(read({ until: null }, false)).toBeNull()
    })

    it("survives a save and a read", () => {
      const until = Date.now() + 3_600_000
      writePreferences({
        ...readPreferences(),
        stayAwake: true,
        stayAwakeFor: { until, hours: 1 },
      })
      expect(readPreferences().stayAwakeFor).toEqual({ until, hours: 1 })
    })
  })

  it("carries Keep awake forward from its Experimental days only where it was turned on there", () => {
    // Its old switch defaulted on, so nearly every page saved it on: alone, that's no choice.
    localStorage.setItem(preferencesStorageKey, JSON.stringify({ keepAwake: true }))
    expect(readPreferences().stayAwake).toBe(false)
    localStorage.setItem(
      preferencesStorageKey,
      JSON.stringify({ keepAwakeOffered: false, keepAwake: true }),
    )
    expect(readPreferences().stayAwake).toBe(false)
    localStorage.setItem(
      preferencesStorageKey,
      JSON.stringify({ keepAwakeOffered: true, keepAwake: false }),
    )
    expect(readPreferences().stayAwake).toBe(false)
    localStorage.setItem(
      preferencesStorageKey,
      JSON.stringify({ keepAwakeOffered: true, keepAwake: true }),
    )
    expect(readPreferences().stayAwake).toBe(true)
    // Once saved under its own name, that's what counts.
    localStorage.setItem(
      preferencesStorageKey,
      JSON.stringify({ keepAwakeOffered: true, keepAwake: true, stayAwake: false }),
    )
    expect(readPreferences().stayAwake).toBe(false)
    expect(readPreferences()).not.toHaveProperty("keepAwakeOffered")
    expect(readPreferences()).not.toHaveProperty("keepAwake")
  })

  it("reads screen reader support, Automatic where it was never saved or is unknown", () => {
    const saveSupport = (screenReader: unknown): void =>
      localStorage.setItem(preferencesStorageKey, JSON.stringify({ screenReader }))
    expect(readPreferences().screenReader).toBe("auto")
    for (const choice of ["auto", "on", "off"]) {
      saveSupport(choice)
      expect(readPreferences().screenReader).toBe(choice)
    }
    for (const unknown of ["always", true, 1, null]) {
      saveSupport(unknown)
      expect(readPreferences().screenReader).toBe("auto")
    }
  })
})

describe("the app's scale", () => {
  const saveScale = (appScale: unknown): void =>
    localStorage.setItem(preferencesStorageKey, JSON.stringify({ appScale }))

  it("is 100% where it was never saved", () => {
    expect(readPreferences().appScale).toBe(100)
  })

  it("reads each scale the Preferences offer, and keeps it through a save", () => {
    for (const scale of [80, 90, 100, 110, 125, 150, 175, 200]) {
      saveScale(scale)
      expect(readPreferences().appScale).toBe(scale)
    }
    saveScale(150)
    writePreferences({ ...readPreferences(), fontSize: 15 })
    expect(JSON.parse(localStorage.getItem(preferencesStorageKey)!).appScale).toBe(150)
  })

  it("clamps a scale the app doesn't offer to 100%", () => {
    for (const bad of [0, 50, 79, 105, 400, -100, "200", 1.5, null, Number.NaN, {}]) {
      saveScale(bad)
      expect(readPreferences().appScale).toBe(100)
    }
  })
})
