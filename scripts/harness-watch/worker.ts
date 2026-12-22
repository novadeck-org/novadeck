// The harness release watch's Worker (wrangler.toml): its scheduled handler, and nothing
// else. Every 15 minutes it runs one tick (watch.ts). It answers no request: it has no
// fetch handler, no route and no address. Deployed by .github/workflows/harness-watch.yml.

import { tick, type Env } from "./watch.ts"

export default {
  // Returned, not handed to waitUntil, so an error marks the cron run as failed in its events.
  scheduled: (_controller: unknown, env: Env): Promise<void> =>
    tick(env, {
      // Called as a method of the client, the Workers runtime's fetch needs its own `this`.
      fetch: ((input, init) => fetch(input, init)) satisfies typeof fetch,
      log: (line: string) => console.log(line),
    }),
}
