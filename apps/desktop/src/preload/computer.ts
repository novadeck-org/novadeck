import type { IpcRenderer } from "electron"

import { computerChannel } from "../bridge.js"

const frames = async (ipc: IpcRenderer) => {
  let id = 0
  const painted = new Promise<void>((resolve) => {
    id = requestAnimationFrame(() => {
      id = requestAnimationFrame(() => resolve())
    })
  })
  try {
    await Promise.race([painted, ipc.invoke(computerChannel)])
  } finally {
    cancelAnimationFrame(id)
  }
}

// The first document can load during a paste. Obtain the mark before its scripts
// run, even if the window did not exist when the other pages acknowledged it.
export const computerBridge = (ipc: IpcRenderer) => {
  let acting = ipc.sendSync(computerChannel, "initial") === true
  const listeners = new Set<(value: boolean) => void>()
  const change = (value: boolean) => {
    if (acting === value) return
    acting = value
    for (const listener of listeners) listener(value)
  }
  const work = new Set<Promise<void>>()
  const drains = new Set<() => Promise<void>>()
  let refusal: string | undefined
  const refused = (reason: string) => {
    if (acting && typeof reason === "string" && reason) refusal ??= reason.slice(0, 900)
  }
  const track = (pending: Promise<void>) => {
    if (!acting) return
    const task = Promise.resolve(pending).catch(() =>
      refused("The window could not send the input."),
    )
    work.add(task)
    void task.then(() => work.delete(task))
  }
  const drain = async () => {
    // Let handlers, their microtasks and frame callbacks enqueue their writes.
    await frames(ipc)
    do {
      while (work.size) {
        // eslint-disable-next-line no-await-in-loop -- A completion can enqueue another write.
        await Promise.all(work)
      }
      // eslint-disable-next-line no-await-in-loop -- Include writes started during the round trip.
      await Promise.all(Array.from(drains, (run) => run()))
    } while (work.size)
  }
  ipc.on(computerChannel, (_event, phase, id) => {
    if (phase === "end") {
      change(false)
      refusal = undefined
    } else if (phase === "begin") {
      change(true)
      ipc.send(computerChannel, "ready", id)
    } else if (phase === "drain") {
      void drain().then(
        () => ipc.send(computerChannel, "ready", id, refusal),
        () => ipc.send(computerChannel, "failed", id),
      )
    }
  })
  return {
    computerActing: () => acting,
    onComputerActing: (listener: (value: boolean) => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    computerRefused: refused,
    trackComputer: track,
    onComputerDrain: (callback: () => Promise<void>) => {
      drains.add(callback)
      return () => {
        drains.delete(callback)
      }
    },
  }
}
