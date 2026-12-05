// The page's other tabs on the same address: they share its cookie, so a sign-in or sign-out in
// one is every tab's. Each tells the others, so a tab waiting to sign in shows the app, and one
// signed out shows so, at once. Nothing is stored: a tab opened later reads the cookie itself.

export type TabNews = "signed-in" | "signed-out"

export type PageTabs = {
  readonly tell: (news: TabNews) => void
  readonly watch: (listener: (news: TabNews) => void) => () => void
  readonly close: () => void
}

const channelName = "novadeck.page"

const isNews = (data: unknown): data is TabNews => data === "signed-in" || data === "signed-out"

// The tabs as a `BroadcastChannel` reaches them; none where the browser has none.
export const pageTabs = (): PageTabs => {
  if (typeof BroadcastChannel === "undefined")
    return { tell: () => {}, watch: () => () => {}, close: () => {} }
  const channel = new BroadcastChannel(channelName)
  const listeners = new Set<(news: TabNews) => void>()
  channel.addEventListener("message", (event: MessageEvent) => {
    if (!isNews(event.data)) return
    for (const listener of listeners) listener(event.data)
  })
  return {
    // A BroadcastChannel reaches only this origin's tabs: it takes no target origin.
    // eslint-disable-next-line unicorn/require-post-message-target-origin
    tell: (news) => channel.postMessage(news),
    watch: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    close: () => {
      listeners.clear()
      channel.close()
    },
  }
}
