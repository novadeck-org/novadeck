import type { MessagePortMain } from "electron"

import type { MessagePortLike } from "./channel.js"

/**
 * A `MessagePortMain`, Electron's port in the main process, as the `MessagePortLike` the wire's
 * channels take: it has `on` where a DOM port has `addEventListener`.
 */
export const mainPort = (port: MessagePortMain): MessagePortLike => ({
  postMessage: (message) => port.postMessage(message),
  start: () => port.start(),
  close: () => port.close(),
  addEventListener: ((type: "message" | "close", listener: (event: { data: unknown }) => void) => {
    if (type === "message") port.on("message", (event) => listener({ data: event.data }))
    else port.on("close", () => listener({ data: undefined }))
  }) as MessagePortLike["addEventListener"],
})
