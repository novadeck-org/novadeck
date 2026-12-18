import { Copy, FolderOpen } from "lucide-react"

import type { ContextMenuAction } from "./ContextMenu"

const iconProps = { size: 14, strokeWidth: 1.75, "aria-hidden": true } as const

export const fileManagerLabel = (platform: string): string =>
  platform.startsWith("Win")
    ? "Open in Explorer"
    : platform.startsWith("Mac")
      ? "Open in Finder"
      : "Open in file manager"

// The menu acts on the path it was asked for, even when there's no preview of the file.
export const pathMenu = (
  path: string,
  kind: "file" | "folder",
  open: ((path: string, kind: "file" | "folder") => Promise<boolean>) | undefined,
  separated = false,
): ContextMenuAction[] => [
  ...(open
    ? [
        {
          value: "file-manager",
          label: fileManagerLabel(navigator.platform),
          icon: <FolderOpen {...iconProps} />,
          separated,
          onSelect: () => void open(path, kind).catch(() => {}),
        },
      ]
    : []),
  {
    value: "copy-path",
    label: "Copy path",
    icon: <Copy {...iconProps} />,
    separated: separated && !open,
    onSelect: () => void navigator.clipboard?.writeText(path).catch(() => {}),
  },
]
