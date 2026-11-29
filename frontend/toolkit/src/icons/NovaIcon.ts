import { createLucideIcon } from "lucide-react"

// The Nova mark drawn as an outline like the other agents' icons: the four chevrons, < > ^ v,
// around the cursor, which is a bar the chevrons' weight here (the brand mark's block is about
// as wide as its chevrons are thick). The brand mark itself, filled and coloured, is NovaLogo's
// NovaMark.
export const NovaIcon = createLucideIcon("Nova", [
  [
    "path",
    {
      d: "m18.5 8.5 3.5 3.5-3.5 3.5M5.5 8.5 2 12l3.5 3.5M8.5 5.5 12 2l3.5 3.5M8.5 18.5 12 22l3.5-3.5",
      key: "chevrons",
    },
  ],
  ["path", { d: "M12 8.5v7", key: "cursor" }],
])
