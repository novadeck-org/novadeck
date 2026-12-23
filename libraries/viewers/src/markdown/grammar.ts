import { GFM, parser } from "@lezer/markdown"

/** Markdown with GitHub's tables, task lists and bare addresses: the one grammar every part of the viewer reads. */
export const grammar = parser.configure(GFM)
