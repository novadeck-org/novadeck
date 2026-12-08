import type { ThisPhone as Phone } from "@novadeck/core/port"
import { Smartphone } from "lucide-react"
import { useState } from "react"

import { AddonFailure, addonRowClasses } from "./addon-parts"
import { compactCardClasses, compactRowClasses, RowTile } from "./CompactRows"

// Preferences > About's "This phone", over the tunnel (architecture/tunnel-design.md, §6): the
// phone's own way out, where the Machines page, and its "This browser", aren't. Signing out tells
// the computer where it can, forgets the phone's key either way, and leaves for the pairing screen.
export const ThisPhone = ({ phone }: { readonly phone: Phone }): React.JSX.Element => {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const computer = phone.computer ?? "your computer"
  const signOut = (): void => {
    setBusy(true)
    setFailure(null)
    phone.signOut().then(
      // The page leaves for its pairing screen: nothing here to undo.
      () => {},
      (error: unknown) => {
        const reason =
          error instanceof Error && error.message.trim() ? ` ${error.message.trim()}` : ""
        setFailure(`Couldn't sign out: this phone couldn't forget its key.${reason} Try again.`)
        setBusy(false)
      },
    )
  }
  return (
    <div className={compactCardClasses}>
      {/* On a phone the button goes under the words rather than squeeze them. */}
      <div className={`${compactRowClasses} flex-wrap gap-y-2`} data-on>
        <div className="flex min-w-0 flex-[1_1_16rem] items-center gap-3">
          <RowTile icon={Smartphone} />
          <span className="flex min-w-0 flex-col">
            <span className="settings-label">{phone.name}</span>
            <span
              className="settings-description text-control leading-5"
              id="this-phone-description"
            >
              Sign out and this phone won't reach {computer} until you pair it again.
            </span>
          </span>
        </div>
        <button
          type="button"
          className="button min-h-8 shrink-0 px-3 text-control"
          aria-describedby="this-phone-description"
          disabled={busy}
          onClick={signOut}
        >
          {busy ? "Signing out…" : "Sign out this phone"}
        </button>
      </div>
      {failure && (
        <div className={addonRowClasses}>
          <AddonFailure>{failure}</AddonFailure>
        </div>
      )}
    </div>
  )
}
