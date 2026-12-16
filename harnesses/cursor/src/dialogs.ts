import type { DialogAdapter } from "@novadeck/harness-core/dialogs"

import { permission, steady } from "./permission-dialog.js"
import { questions } from "./question-dialog.js"

export const dialogs: DialogAdapter = {
  read: (rows, request) => {
    switch (request.kind) {
      case "permission":
        return permission(rows, request)
      case "question":
        return questions(rows, request)
      default:
        return undefined
    }
  },
  steady,
}
