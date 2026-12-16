import type { DialogAdapter } from "@novadeck/harness-core/dialogs"

import { permission, steady } from "./permission-dialog.js"

export const dialogs: DialogAdapter = {
  read: (rows, request) => (request.kind === "permission" ? permission(rows, request) : undefined),
  steady,
}
