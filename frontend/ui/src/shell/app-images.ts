// Novadeck's Android app gives the page the images a person pastes from their keyboard, which a
// web page can't take from one by itself: the page asks once, and each image then arrives as its
// type and its bytes, over the app's one channel (apps/mobile's README, "Images"). Where the
// person is, it's a paste like any other, so a terminal and the chat's box take it as they do one.

type AppChannel = Pick<EventTarget, "addEventListener" | "removeEventListener"> & {
  readonly postMessage: (text: string) => void
}

const imageMessage = /^1 image (image\/[a-z]+)$/

// The desktop app's bridge is `window.novadeck` too, and is no channel (contract/protocol's bridge.ts).
const channelOf = (view: Window): AppChannel | undefined => {
  const { novadeck } = view as Window & { readonly novadeck?: Partial<AppChannel> }
  return typeof novadeck?.addEventListener === "function" ? (novadeck as AppChannel) : undefined
}

const paste = (page: Document, image: File): void => {
  const clipboardData = new DataTransfer()
  clipboardData.items.add(image)
  const into = page.activeElement ?? page.body
  into.dispatchEvent(
    new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
  )
}

// Asks the app for its keyboard's images and pastes each one; returns the undo. Elsewhere than
// in that app there is no channel, and an older app refuses, so nothing comes.
export const takeAppImages = (view: Window, into = paste): (() => void) => {
  const channel = channelOf(view)
  if (!channel) return () => {}
  let type: string | undefined
  const heard = (event: Event): void => {
    const { data } = event as MessageEvent<unknown>
    if (typeof data === "string") {
      type = imageMessage.exec(data)?.[1]
      return
    }
    if (!type || !(data instanceof ArrayBuffer)) return
    into(view.document, new File([data], "", { type }))
    type = undefined
  }
  channel.addEventListener("message", heard)
  // eslint-disable-next-line unicorn/require-post-message-target-origin -- The app's channel, not a window.
  channel.postMessage("1 images")
  return () => channel.removeEventListener("message", heard)
}
