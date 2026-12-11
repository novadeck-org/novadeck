// Shared by the probe's pages. A page reports by setting its title to "M2A:" plus JSON: the
// harness reads `WKWebView.title`, so it never has to inject or evaluate script in a page (which
// is also the rule the real computer view follows, mobile-rfc §3.1). WebKit cuts a title at 1000
// characters, so results stay small.

const M2A = {
  params: new URLSearchParams(location.search),

  timeout(promise, ms, what) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout: ${what}`)), ms)
      promise.then(
        (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        (error) => {
          clearTimeout(timer)
          reject(error)
        },
      )
    })
  },

  describe(error) {
    if (!error) return "unknown"
    return `${error.name ? `${error.name}: ` : ""}${error.message ?? String(error)}`.slice(0, 160)
  },

  report(result) {
    document.title = `M2A:${JSON.stringify(result)}`
  },

  // One message on the channel, and how it ended: "absent" (no handler in this frame), "ok:<reply>",
  // "rej:<message>" (the native side refused or dropped it), "throw:<message>" or "timeout".
  async post(tag) {
    const handler = window.webkit?.messageHandlers?.channel
    if (!handler) return "absent"
    let pending
    try {
      pending = handler.postMessage({ v: 1, t: "ping", tag })
    } catch (error) {
      return `throw:${M2A.describe(error)}`
    }
    try {
      const reply = await M2A.timeout(Promise.resolve(pending), 5000, "reply")
      return `ok:${JSON.stringify(reply)}`
    } catch (error) {
      return String(error?.message ?? error).startsWith("timeout")
        ? "timeout"
        : `rej:${M2A.describe(error)}`
    }
  },
}
