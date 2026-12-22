import { kindRules, pathOf, type Item, type OpenInFileManager } from "@novadeck/core/items"
import { ContextMenu, type ContextMenuAction } from "@novadeck/toolkit/ContextMenu"
import { pathMenu } from "@novadeck/toolkit/path-menu"
import type { ReactElement } from "react"

export const itemPathMenu = (
  item: Item | undefined,
  open: OpenInFileManager | undefined,
): ContextMenuAction[] => {
  if (!item || (kindRules[item.kind].pointer !== "file" && item.kind !== "plan")) return []
  const path = pathOf(item)
  return path
    ? pathMenu(path, item.kind === "folder" ? "folder" : "file", item.secret ? undefined : open)
    : []
}

export const PathMenu = ({
  name,
  items,
  children,
}: {
  name: string
  items: readonly ContextMenuAction[] | undefined
  children: ReactElement
}): React.JSX.Element =>
  items?.length ? (
    <ContextMenu label={`${name} actions`} items={items} trigger={children} />
  ) : (
    children
  )
