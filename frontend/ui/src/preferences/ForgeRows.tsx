import { forgeTitles, type ForgeName } from "@novadeck/core/forges"
import { AzureDevopsIcon } from "@novadeck/toolkit/icons/AzureDevopsIcon"
import { GithubIcon } from "@novadeck/toolkit/icons/GithubIcon"
import { GitlabIcon } from "@novadeck/toolkit/icons/GitlabIcon"
import type { ComponentType } from "react"

import {
  compactCardClasses,
  compactRowClasses,
  installedFirst,
  InstallRow,
  RowTile,
} from "./CompactRows"
import { forgeNote, forgeOn, hostLine, type ForgeRow } from "./forge-rows"

// Each forge's mark.
const icons: Readonly<Record<ForgeName, ComponentType<{ size?: number; strokeWidth?: number }>>> = {
  github: GithubIcon,
  gitlab: GitlabIcon,
  azure: AzureDevopsIcon,
}

// One compact row per forge, as the agents above have, each always on: Novadeck reads its pull
// requests with its command-line tool's sign-in. A forge whose tool is not installed and has a
// known installer offers Install, where `onInstall` is given. At an installed forge's end, each
// host it found and whether its tool is signed in there, with Sign in for one signed out, where
// `onSignIn` is given; a host whose token was refused shows the command that fixes it under the
// row. The installed forges come first.
export const ForgeRows = ({
  forges,
  onInstall,
  installing,
  onSignIn,
  signingIn,
}: {
  readonly forges: readonly ForgeRow[]
  readonly onInstall?: ((forge: ForgeName, command: string) => void) | undefined
  // The forges whose installer runs now.
  readonly installing?: ReadonlySet<ForgeName> | undefined
  // Runs a host's sign-in command in a terminal.
  readonly onSignIn?: ((forge: ForgeName, host: string, command: string) => void) | undefined
  // The hosts whose sign-in runs now, as `${forge}/${host}`.
  readonly signingIn?: ReadonlySet<string> | undefined
}): React.JSX.Element => (
  <ul className={compactCardClasses} aria-label="Forges">
    {installedFirst(forges).map((connection) => {
      const { forge, available, installer } = connection
      const label = forgeTitles[forge]
      if (!available && installer && onInstall)
        return (
          <InstallRow
            key={forge}
            id={`forge-${forge}`}
            mark="forge"
            icon={icons[forge]}
            label={label}
            command={installer}
            running={installing?.has(forge) === true}
            onInstall={() => onInstall(forge, installer)}
          />
        )
      const note = forgeNote(connection)
      const hosts = available ? connection.hosts.map(hostLine) : []
      const refused = hosts.filter(({ fix }) => fix !== undefined)
      return (
        <li
          key={forge}
          className={`${compactRowClasses} flex-wrap`}
          data-on={forgeOn(connection) || undefined}
        >
          {/* As wide as its words at least: long hosts wrap under it rather than squeeze it. */}
          <div className="flex min-w-0 flex-[1_0_auto] items-center gap-3">
            <RowTile icon={icons[forge]} missing={!available} />
            <div className="flex min-w-0 flex-col gap-1">
              <span id={`forge-${forge}`} className="settings-label">
                {label}
              </span>
              {note?.error && (
                <span
                  id={`forge-${forge}-note`}
                  className="settings-note text-control leading-5"
                  data-tone="danger"
                  role="alert"
                >
                  {note.text}
                </span>
              )}
            </div>
          </div>
          {/* A short state sits at the row's end, as an agent's beside its switch. */}
          {note && !note.error && (
            <span id={`forge-${forge}-note`} className="settings-note shrink-0 text-control">
              {note.text}
            </span>
          )}
          {hosts.length > 0 && (
            <ul
              className="m-0 ml-auto flex min-w-0 flex-col items-end gap-1 p-0"
              aria-label={`${label} hosts`}
            >
              {hosts.map((line) => {
                const running = signingIn?.has(`${forge}/${line.host}`) === true
                return (
                  <li
                    key={line.host}
                    className="settings-host settings-note flex min-w-0 flex-wrap items-center justify-end gap-x-1.5 text-control leading-5"
                    data-forge-host={line.host}
                  >
                    <span className="forge-host-name">{line.host}</span>
                    <span aria-hidden>·</span>
                    <span className="settings-host-dot" data-state={line.state} aria-hidden />
                    <span>{line.words}</span>
                    {line.signIn && onSignIn && (
                      <button
                        type="button"
                        className="button link settings-host-action ml-1 text-control"
                        aria-label={
                          running
                            ? `Signing in to ${line.host}`
                            : `Sign in to ${line.host} with ${label}`
                        }
                        data-forge-sign-in
                        aria-disabled={running || undefined}
                        aria-busy={running || undefined}
                        onClick={() => {
                          if (!running) onSignIn(forge, line.host, line.signIn!)
                        }}
                      >
                        {running ? "Signing in…" : "Sign in"}
                      </button>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
          {/* A refused token's fix, whole under the row, to read and run. */}
          {refused.length > 0 && (
            <div className="settings-row-install flex basis-full flex-col gap-2 pb-1">
              {refused.map((line) => (
                <div key={line.host} className="flex min-w-0 flex-col items-start gap-1.5">
                  <span className="settings-note text-control leading-5" data-tone="warning">
                    {line.host} refused its token. Run this to sign in again:
                  </span>
                  <code className="settings-command block w-full">{line.fix}</code>
                </div>
              ))}
            </div>
          )}
        </li>
      )
    })}
  </ul>
)
