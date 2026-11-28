import type { Backend } from "@novadeck/core/port"
import { useMemo } from "react"

import { filesNews, syncFeedOf } from "../sidebar/files-sync"
import { useRepoSync } from "../sidebar/useRepoSync"

// What the open project's repositories ask of the person, in words, for the Files toggle's dot:
// main behind origin, commits to push, an install a lockfile asks for. It stays until that is done,
// as an Inbox ask does; undefined for none, and where the backend tells nothing of them. The toggle
// hides it while the Files panel shows, whose own dots say it.
export const useFilesNews = (
  backend: Pick<Backend, "files">,
  projectId: string,
): string | undefined => {
  const feed = useMemo(() => syncFeedOf(backend.files, projectId), [backend.files, projectId])
  return filesNews(useRepoSync(feed))
}
