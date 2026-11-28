import { noticeText } from "../messaging/notice-format.js"
import { mention } from "./handles.js"

/** What a lead is told, in every mode, as a member reports its task done: the fact alone. */
export const memberDone = (handle: string, title: string, subject: string): string =>
  noticeText("Team", {
    facts:
      mention(handle) +
      (title ? " · " + title : "") +
      " reported its task done" +
      (subject ? `: "${subject}".` : "."),
  })
