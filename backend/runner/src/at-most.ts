/**
 * Runs work a few at a time, `limit` at most, the rest in the order asked. For work that starts
 * programs: starting one holds up the runner's thread, which also carries what the person types,
 * so a project's worth started at once would hold it for seconds.
 */
export const atMost = (limit: number): (<T>(work: () => Promise<T>) => Promise<T>) => {
  let running = 0
  const waiting: (() => void)[] = []
  return async (work) => {
    // One that ends hands its place to the next in line, so the count never passes the limit.
    if (running < limit) running += 1
    else await new Promise<void>((resolve) => waiting.push(resolve))
    try {
      return await work()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else running -= 1
    }
  }
}
