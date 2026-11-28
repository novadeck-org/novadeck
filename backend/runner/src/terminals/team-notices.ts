import type { NoticeKind } from "../messaging/notice-format.js"
import { noticeText } from "../messaging/notice-format.js"
import { mention } from "./handles.js"

/**
 * What an agent is told, in every mode, as an agent it leads (`Team`) or opened (`Terminals`)
 * reports its task done: the fact alone.
 */
export const reportedDone = (
  kind: Extract<NoticeKind, "Team" | "Terminals">,
  handle: string,
  title: string,
  subject: string,
): string =>
  noticeText(kind, {
    facts:
      mention(handle) +
      (title ? " · " + title : "") +
      " reported its task done" +
      (subject ? `: "${subject}".` : "."),
  })
