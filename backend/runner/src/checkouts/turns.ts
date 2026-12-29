import { setImmediate } from "node:timers"

/**
 * Starts work one to a turn of the event loop, in the order asked: at once where nothing started
 * in this turn, as a lone caller finds it. For work that starts a program: each start holds the
 * runner's thread for milliseconds, and that thread carries what the person types and what their
 * terminals show, so hundreds started in one turn would hold all of it up for seconds. Only the
 * starts wait for each other, never for what was started to end, so a slow one holds up nothing.
 */
export const oneATurn = (): (<T>(start: () => Promise<T>) => Promise<T>) => {
  const waiting: (() => void)[] = []
  let started = false
  const turn = () => {
    const next = waiting.shift()
    if (!next) {
      started = false
      return
    }
    setImmediate(turn)
    next()
  }
  return (start) => {
    if (started)
      return new Promise((resolve, reject) =>
        waiting.push(() => {
          // One that throws fails its own caller, not the turn it runs in.
          try {
            resolve(start())
          } catch (error) {
            reject(error)
          }
        }),
      )
    started = true
    setImmediate(turn)
    return start()
  }
}
