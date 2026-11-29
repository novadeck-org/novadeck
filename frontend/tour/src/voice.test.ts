import { vi } from "vitest"

import { narration } from "./steps"
import { describe, expect, it } from "./test"
import { createVoice, mutedKey, takeCapMs, takeOf, type VoiceAudio } from "./voice"

// A stand-in for the page's storage and audio elements: what was played, and what stopped.
const rig = (take: (line: string) => string | undefined = (line) => `/voice/${line}.mp3`) => {
  const kept = new Map<string, string>()
  const store = () => ({
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  })
  const played: { url: string; paused: boolean; volume: number; end: () => void }[] = []
  const audio = (url: string): VoiceAudio => {
    const heard: (() => void)[] = []
    const element: VoiceAudio = {
      addEventListener: (type, listener) => {
        if (type === "ended") heard.push(listener)
      },
      set volume(value: number) {
        each.volume = value
      },
      get volume() {
        return each.volume
      },
      play: () => {
        each.paused = false
        return Promise.resolve()
      },
      pause: () => {
        each.paused = true
      },
    }
    // Its take played to its end.
    const each = {
      url,
      paused: false,
      volume: 1,
      end: () => heard.forEach((listener) => listener()),
    }
    played.push(each)
    return element
  }
  return { voice: createVoice({ take, audio, store }), played, kept }
}

describe("Nyx's voice-over", () => {
  it("says each line as its box shows, cutting off the one before", () => {
    const { voice, played } = rig()
    voice.say("Your game's running. Go look.")
    voice.say("There. Nothing in it yet. Give it time.")
    expect(played.map(({ url, paused }) => [url, paused])).toEqual([
      ["/voice/Your game's running. Go look..mp3", true],
      ["/voice/There. Nothing in it yet. Give it time..mp3", false],
    ])
    expect(played[1]!.volume).toBeLessThan(1)
  })

  it("never starts a take stopped in the same tick, as StrictMode's second effect does", async () => {
    const { voice, played } = rig()
    voice.say("It's yours now, choomie. Don't break it.")
    voice.stop()
    voice.say("It's yours now, choomie. Don't break it.")
    await Promise.resolve()
    expect(played.map(({ paused }) => paused)).toEqual([true, false])
    voice.set(false)
    await Promise.resolve()
    expect(played.every(({ paused }) => paused)).toBe(true)
  })

  it("doesn't say a line twice when its box is drawn again", () => {
    const { voice, played } = rig()
    voice.say("They're finishing it. Almost yours.")
    voice.say("They're finishing it. Almost yours.")
    expect(played).toHaveLength(1)
  })

  it("says a line again once the tour came back to it", () => {
    const { voice, played } = rig()
    voice.say("They're finishing it. Almost yours.")
    voice.stop()
    voice.say("They're finishing it. Almost yours.")
    expect(played.map(({ paused }) => paused)).toEqual([true, false])
  })

  it("keeps quiet while turned off, stops at once, and keeps the choice", () => {
    const { voice, played, kept } = rig()
    voice.say("That's your agent. It does the work. I talk.")
    voice.set(false)
    expect(played[0]!.paused).toBe(true)
    expect(kept.get(mutedKey)).toBe("1")
    voice.say("Your call. What game? Make it a good one.")
    expect(played).toHaveLength(1)
    voice.set(true)
    expect(voice.on()).toBe(true)
    voice.say("It wants to run the game. The yes is yours.")
    expect(played).toHaveLength(2)
  })

  it("tells who listens when it's turned on or off", () => {
    const { voice } = rig()
    let told = 0
    const stop = voice.subscribe(() => (told += 1))
    voice.set(false)
    stop()
    voice.set(true)
    expect(told).toBe(1)
  })

  it("letters a line with no take and says nothing", () => {
    const { voice, played } = rig(() => undefined)
    voice.say("A line not recorded yet.")
    expect(played).toEqual([])
  })

  it("never throws where the page may not play sound yet", async () => {
    const voice = createVoice({
      take: () => "/x.mp3",
      audio: () => ({
        volume: 1,
        addEventListener: () => {},
        play: () => Promise.reject(new Error("NotAllowedError")),
        pause: () => {},
      }),
      store: () => ({ getItem: () => null, setItem: () => {}, removeItem: () => {} }),
    })
    expect(() => voice.say("Line.")).not.toThrow()
    await Promise.resolve()
    // Nothing is said, so no box waits for her.
    expect(voice.speaking()).toBeNull()
  })

  it("is saying a line till its take ends, telling who listens as she starts and ends", () => {
    const { voice, played } = rig()
    let told = 0
    voice.subscribe(() => (told += 1))
    expect(voice.speaking()).toBeNull()
    voice.say("They're talking. Go listen.")
    expect(voice.speaking()).toBe("They're talking. Go listen.")
    expect(told).toBe(1)
    played[0]!.end()
    expect(voice.speaking()).toBeNull()
    expect(told).toBe(2)
  })

  it("is quiet once stopped or turned off, and a stopped take's end changes nothing", () => {
    const { voice, played } = rig()
    voice.say("They're talking. Go listen.")
    voice.say("They're talking to each other. No meeting needed.")
    // The first take was cut off by the newer line, and ends late: she's still on the second.
    played[0]!.end()
    expect(voice.speaking()).toBe("They're talking to each other. No meeting needed.")
    voice.stop()
    expect(voice.speaking()).toBeNull()
    voice.say("Your game's done. Go open it.")
    voice.set(false)
    expect(voice.speaking()).toBeNull()
  })

  it("holds no box past her longest take, where a take's end never comes", () => {
    vi.useFakeTimers()
    try {
      const { voice, played } = rig()
      voice.say("Your game's done. Go open it.")
      vi.advanceTimersByTime(takeCapMs - 1)
      expect(voice.speaking()).toBe("Your game's done. Go open it.")
      vi.advanceTimersByTime(1)
      expect(voice.speaking()).toBeNull()
      // The take may still sound: a newer line, or turning her off, still stops it.
      voice.say("Your model's done. Go open it.")
      expect(played[0]!.paused).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  // Lines that are new or changed and wait for Nyx's take (NARRATION.md, "The story"): lettered
  // meanwhile. Recording one takes its key out of this list, and every other line must have one.
  const awaiting: string[] = ["test", "test.cue"]

  it("has a take for every line the tour says, bar the new ones still to be recorded", () => {
    const unsaid = [...narration()].filter(([, line]) => takeOf(line) === undefined)
    expect(unsaid.map(([key]) => key)).toEqual(awaiting)
  })

  it("finds no take for words the tour never says", () => {
    expect(takeOf("Not a line of the tour.")).toBeUndefined()
  })
})
