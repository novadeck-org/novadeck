import { keepMainOffWhy, type RepoSync, type SyncLanding } from "@novadeck/core/files"
import { HandleChip } from "@novadeck/toolkit/HandleChip"
import { PhaseGlyph, type GlyphPhase } from "@novadeck/toolkit/PhaseGlyph"
import { Tooltip } from "@novadeck/toolkit/Tooltip"
import { Check, Copy, ExternalLink, GitBranch, SquareTerminal, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"

import {
  agoOf,
  elapsedOf,
  asksLook,
  cardKindOf,
  checkoutOf,
  checkoutWords,
  offMain,
  landingFoot,
  lookWords,
  moveCommand,
  lockPathIn,
  newCount,
  plural,
  pullHref,
  shortSha,
  whyBehind,
  type DependencyRun,
  type SyncCardKind,
  type SyncTerminals,
  type RepoRun,
  type TerminalProgress,
  type UpdateRun,
} from "./files-sync"

// How each git repository stands against its origin's main, in the Files panel: the mark at the end
// of a repository's row (its branch, and the rail's attention dot), the row over a tree that starts
// inside one, and the card the mark opens, one for each repository, its steps in order.

export type { SyncCardKind }

// The attention dot: the rail's look (attention-dot.css), on the corner of a row's icon. Its ring
// flares as it arrives (`ring`), and `onRang` says it played, so a row drawn again doesn't flare
// it once more.
export const SyncDot = ({
  ring = false,
  onRang,
}: {
  ring?: boolean
  onRang?: () => void
}): React.JSX.Element => (
  <span className="attention-dot files-sync-dot" aria-hidden="true">
    {ring && <span className="bell-dot-ring" onAnimationEnd={onRang} />}
  </span>
)

// The mark at the end of a repository's row: its branch icon, whose name unfolds beside it under
// the pointer, as a terminal's handle does in its window's header, amber where the checkout is off
// main. Where the repository asks a look (`kind`), it is a button that opens the card, wearing the
// dot, and its tooltip says why; elsewhere it opens nothing. The row's own press folds it. It is no
// control for the keyboard or a screen reader: the tree has one Tab stop, the row's label says what
// the mark does, and the row's menu opens the card.
export const RepoMark = ({
  repo,
  kind,
  open,
  dot,
  onOpen,
}: {
  repo: RepoSync
  kind: SyncCardKind | undefined
  // Its card shows now.
  open: boolean
  // The dot, which the caller draws.
  dot: React.ReactNode
  onOpen: (repo: RepoSync, kind: SyncCardKind, anchor: HTMLElement) => void
}): React.JSX.Element => {
  const branch = checkoutOf(repo)
  const where = checkoutWords(repo)
  const inner = (
    <>
      <GitBranch size={12} strokeWidth={1.75} aria-hidden />
      {branch !== undefined && <span className="files-repo-branch">{branch}</span>}
      {dot}
    </>
  )
  if (kind === undefined)
    return (
      <Tooltip
        content={where && `${where[0]!.toUpperCase()}${where.slice(1)}`}
        disabled={!where}
        placement="right-start"
      >
        <span className="files-repo-mark" data-off={offMain(repo)} aria-hidden="true">
          {inner}
        </span>
      </Tooltip>
    )
  return (
    <Tooltip content={lookWords(repo)} placement="right-start">
      <button
        type="button"
        className="files-repo-mark"
        data-asks="true"
        data-off={offMain(repo)}
        data-sync-mark={repo.path}
        data-open={open}
        tabIndex={-1}
        aria-hidden="true"
        // A pointer's press leaves focus with the row, the tree's item, as a press on the row does,
        // so the keys go on moving through the tree.
        onMouseDown={(event) => {
          event.preventDefault()
          event.currentTarget
            .closest(".files-row")
            ?.querySelector<HTMLElement>(".files-row-select")
            ?.focus({ preventScroll: true })
        }}
        onClick={(event) => {
          // A double click's second click is no second press: the card stays open.
          if (event.detail > 1) return
          onOpen(repo, kind, event.currentTarget)
        }}
      >
        {inner}
      </button>
    </Tooltip>
  )
}

// The row over a tree that starts inside a repository, there while the repository asks a look:
// the branch, its name and the dot, drawn as the tree's rows are. A press opens its card.
export const SyncLine = ({
  repo,
  open,
  dot,
  ring,
  onRang,
  onOpen,
}: {
  repo: RepoSync | undefined
  // Its card shows now.
  open: boolean
  // Its dot shows: a look the person hasn't taken.
  dot: boolean
  ring: boolean
  onRang: () => void
  onOpen: (repo: RepoSync, kind: SyncCardKind, anchor: HTMLElement) => void
}): React.JSX.Element | null => {
  if (!repo || !asksLook(repo)) return null
  const kind = cardKindOf(repo)
  return (
    <div className="item files-row files-sync-line" data-pointed={open || undefined}>
      <button
        type="button"
        className="files-row-select"
        data-sync-mark={repo.path}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${repo.branch}, ${repo.name}, ${lookWords(repo)}`}
        onClick={(event) => kind !== undefined && onOpen(repo, kind, event.currentTarget)}
      >
        <Tooltip content={lookWords(repo)}>
          <span className="files-icon" data-repo="true" aria-hidden="true">
            <GitBranch size={14} strokeWidth={1.5} />
            {dot && <SyncDot ring={ring} onRang={onRang} />}
          </span>
        </Tooltip>
        <b className="files-sync-branch">{repo.branch}</b>
        <span className="files-name files-sync-name">{repo.name}</span>
      </button>
    </div>
  )
}

type Merge = SyncLanding["merges"][number]

// How many merges a card lists before it says how many more there are.
const listed = 5

// A line of the card's log: it comes in after the lines above it, so the log reads in top to
// bottom as the card opens (files.css holds it still under reduced motion).
const Line = ({
  at,
  className = "",
  children,
  ref,
  ...rest
}: {
  at: number
  className?: string
  children: React.ReactNode
  ref?: React.Ref<HTMLDivElement>
} & React.HTMLAttributes<HTMLDivElement>): React.JSX.Element => (
  <div
    {...rest}
    ref={ref}
    className={`files-line ${className}`.trimEnd()}
    style={{ "--line": at } as React.CSSProperties}
  >
    {children}
  </div>
)

// One merge: its short commit (dimmed), its pull request number, its subject and, at the end, the
// handle of the agent whose pull request it was. Where it has a pull request page, it opens it.
const MergeLine = ({
  repo,
  merge,
  at,
}: {
  repo: RepoSync
  merge: Merge
  at: number
}): React.JSX.Element => {
  const href = pullHref(repo, merge.pr)
  const body = (
    <>
      <span className="files-sha">{shortSha(merge.commit)}</span>
      {merge.pr !== null && <span className="files-pr">#{merge.pr}</span>}
      <span className="files-t">{merge.subject}</span>
      <span className="files-end">
        {merge.own && <HandleChip handle={merge.by} className="handle-plain" />}
        {href && <ExternalLink className="files-open" size={12} strokeWidth={2} aria-hidden />}
      </span>
    </>
  )
  return href ? (
    <Line at={at} className="files-merge" data-link="true">
      <button
        type="button"
        className="files-merge-button"
        aria-label={`#${merge.pr} ${merge.subject}, open the pull request`}
        onClick={() => void window.open(href, "_blank", "noopener,noreferrer")}
      >
        {body}
      </button>
    </Line>
  ) : (
    <Line at={at} className="files-merge">
      {body}
    </Line>
  )
}

// The merges, newest first: up to `listed`, then "# N more merges", which opens the rest here.
const MergeLog = ({
  repo,
  merges,
  noun = "merge",
  from = 0,
}: {
  repo: RepoSync
  merges: readonly Merge[]
  // What it lists, in words: merges, or a push's commits.
  noun?: "merge" | "commit"
  // Where its first line is in the card's log, for the lines' coming in.
  from?: number
}): React.JSX.Element => {
  const [all, setAll] = useState(false)
  const shown = all ? merges : merges.slice(0, listed)
  return (
    <>
      {shown.map((merge, at) => (
        <MergeLine key={merge.commit} repo={repo} merge={merge} at={from + at} />
      ))}
      {!all && merges.length > listed && (
        <Line at={from + listed} className="files-more">
          <button
            type="button"
            className="files-more-button"
            aria-expanded={false}
            onClick={() => setAll(true)}
          >
            # {merges.length - listed} more {merges.length - listed === 1 ? noun : `${noun}s`}
          </button>
        </Line>
      )}
    </>
  )
}

// Puts a command on the clipboard where the app can; one it can't write goes nowhere.
const copyText = (text: string): void => {
  void navigator.clipboard?.writeText(text).catch(() => undefined)
}

// A phase glyph that says in words what it shows, for a screen reader.
const Glyph = ({
  phase,
  failed = false,
  label,
  className = "files-g",
}: {
  phase: GlyphPhase
  failed?: boolean
  label: string
  className?: string
}): React.JSX.Element => (
  <>
    <PhaseGlyph phase={phase} failed={failed} className={className} />
    <span className="sr-only">{label}</span>
  </>
)

// A `$ command` line: whatever the command, Copy and Run are on it, and nothing runs but by Run.
// `lead` stands in the prompt's place (a spinner, a mark) while it is under way or has been. Run
// leaves focus on the line (never on the page) once it has been pressed and gives way.
const CommandLine = ({
  at,
  command,
  lead,
  end,
  onRun,
  primary = false,
  running = false,
  buttons = true,
  gap = false,
}: {
  at: number
  command: string
  lead?: React.ReactNode
  // What stands at its end instead of the buttons: "in a terminal", a time.
  end?: React.ReactNode
  onRun: () => void
  primary?: boolean
  running?: boolean
  buttons?: boolean
  // It starts a group of its own, a gap above it.
  gap?: boolean
}): React.JSX.Element => {
  const [copied, setCopied] = useState(false)
  const line = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!copied) return undefined
    const timer = setTimeout(() => setCopied(false), 1200)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <Line
      at={at}
      className="files-command"
      data-prompt="true"
      data-gap={gap || undefined}
      tabIndex={-1}
      ref={line}
    >
      {lead ?? <span className="files-p">$</span>}
      <span className="files-t">{command}</span>
      <span className="files-end">
        {end}
        {buttons && (
          <>
            <button
              type="button"
              className="files-ib"
              aria-label={copied ? `Copied ${command}` : `Copy ${command}`}
              onClick={() => {
                copyText(command)
                setCopied(true)
              }}
            >
              {copied ? (
                <Check size={12} strokeWidth={2} aria-hidden />
              ) : (
                <Copy size={12} strokeWidth={1.9} aria-hidden />
              )}
            </button>
            <button
              type="button"
              className="files-run"
              data-primary={primary || undefined}
              aria-label={`Run ${command}`}
              aria-disabled={running || undefined}
              onClick={() => {
                if (running) return
                line.current?.focus()
                onRun()
              }}
            >
              <SquareTerminal size={12} strokeWidth={2} aria-hidden /> Run
            </button>
          </>
        )}
      </span>
    </Line>
  )
}

// How a card's tag reads: caught up, waiting, refused, or to push.
type Tone = "success" | "warning" | "danger" | "ink"

// The card: the sheet's head (a tag with how main stands, the repository, where main stands
// against its origin, and close), a log on the terminal's own ground and a muted foot. `said` is
// what a screen reader is told, politely, as it changes: what the card shows of a run.
const Readout = ({
  repo,
  tone,
  tag,
  route,
  said,
  foot,
  onClose,
  children,
}: {
  repo: RepoSync
  tone: Tone
  tag: string
  route: string
  said?: string | undefined
  foot?: React.ReactNode
  onClose: () => void
  children: React.ReactNode
}): React.JSX.Element => {
  // Focus goes to its title as it opens, so Escape and Tab are the card's from the start (the
  // sheet's owner handles them).
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => title.current?.focus(), [])
  // Where a nested repository is, as the Inbox's sheet says a message's project.
  const folder = repo.path.includes("/") ? repo.path.slice(0, repo.path.lastIndexOf("/")) : ""
  return (
    <div className="files-sheet" data-tint={tone}>
      <header className="sheet-head files-readout-head">
        <span className="sheet-tag">{tag}</span>
        <span className="sheet-crumb">
          {folder !== "" && (
            <>
              <span className="files-crumb-folder">{folder}</span>
              <span className="sheet-sep" aria-hidden="true">
                /
              </span>
            </>
          )}
          <h2 ref={title} className="sheet-title" tabIndex={-1}>
            {repo.name}
          </h2>
        </span>
        <span className="files-route">{route}</span>
        <Tooltip content="Close">
          <button
            type="button"
            className="icon-button dim size-7"
            aria-label="Close"
            onClick={onClose}
          >
            <X size={14} strokeWidth={1.6} />
          </button>
        </Tooltip>
      </header>
      <div className="files-readout-log">{children}</div>
      {foot !== undefined && <div className="files-readout-foot">{foot}</div>}
      <div className="sr-only" role="status" aria-live="polite">
        {said}
      </div>
    </div>
  )
}

// What a card with no terminal followed subscribes to.
const ignore = (): (() => void) => () => undefined
const nothingFollowed = (): undefined => undefined

// Where a command runs, as the card says it: the folder from the project's root.
const placeOf = (repo: RepoSync, dir: string): string => {
  const base = repo.path === "" ? repo.name : repo.path
  return dir === "." ? base : `${base}/${dir}`
}

// The lines for the command a changed lockfile asks for: not run yet, or run in a terminal that
// is followed (`progress`) until it ends. Where the runner didn't say the lockfile's folder (a
// runner before revision 25) there is nothing to run it in, so it is said in a comment alone. A
// run that failed offers its command again.
const dependencyLines = ({
  repo,
  landing,
  at,
  progress,
  onRun,
}: {
  repo: RepoSync
  landing: SyncLanding
  at: number
  progress: TerminalProgress | undefined
  onRun: () => void
}): React.JSX.Element | null => {
  const dependencies = landing.dependencies
  if (!dependencies) return null
  const { command, dir } = dependencies
  const file = lockPathIn(repo, dependencies.file)
  if (dir === undefined)
    return (
      <Line at={at} className="files-comment" data-gap="true">
        # {file} changed: {command}
      </Line>
    )
  const comment = (
    <Line at={at} className="files-comment" data-gap="true">
      # {file} changed
    </Line>
  )
  return (
    <>
      {comment}
      <TerminalCommand at={at + 1} command={command} progress={progress} onRun={onRun} />
    </>
  )
}

// A command Run opens a terminal for: Copy and Run on it until it runs, then how its terminal
// stands (running, finished, failed), and Copy and Run again once it failed.
const TerminalCommand = ({
  at,
  command,
  progress,
  onRun,
  gap = false,
  again = false,
  primary = false,
}: {
  at: number
  command: string
  progress: TerminalProgress | undefined
  onRun: () => void
  gap?: boolean
  // Its Run is the card's first thing to do.
  primary?: boolean
  // Copy and Run stay once it finished too: a terminal can't tell whether the command worked, and
  // what it was run for may still stand (a push git refused).
  again?: boolean
}): React.JSX.Element => {
  if (progress === undefined || progress.phase === "failed")
    return (
      <CommandLine
        at={at}
        command={command}
        onRun={onRun}
        gap={gap}
        primary={primary}
        {...(progress !== undefined && {
          lead: <Glyph phase="done" failed label="Failed" />,
          end: <span className="files-dim">{progress.ms ? elapsedOf(progress.ms) : ""}</span>,
        })}
      />
    )
  const finished = progress.phase === "finished"
  return (
    <CommandLine
      at={at}
      command={command}
      buttons={finished && again}
      onRun={onRun}
      gap={gap}
      primary={primary}
      lead={
        finished ? (
          <Glyph phase="unheard" label="Finished" />
        ) : (
          <Glyph phase="running" label="Running" />
        )
      }
      end={
        <span className="files-dim">
          {finished
            ? progress.ms !== undefined
              ? `finished · ${elapsedOf(progress.ms)}`
              : "finished"
            : "in a terminal"}
        </span>
      }
    />
  )
}

// How the terminal a card's command was run in stands, followed while the card shows.
const useProgress = (
  run: DependencyRun | undefined,
  follow: SyncTerminals["follow"] | undefined,
): TerminalProgress | undefined => {
  const followed = useMemo(() => (run ? follow?.(run.id, run.startedAt) : undefined), [follow, run])
  return useSyncExternalStore(followed?.subscribe ?? ignore, followed?.get ?? nothingFollowed)
}

// What a screen reader is told of a command run in a terminal.
const terminalSaid = (
  command: string,
  progress: TerminalProgress | undefined,
): string | undefined =>
  progress === undefined
    ? undefined
    : progress.phase === "running"
      ? `Running ${command} in a terminal`
      : progress.phase === "failed"
        ? `${command} failed`
        : `${command} finished`

// What came in: the merges, then, where a lockfile changed, the command its dependencies ask
// for. The landing is the one the card was opened on, kept as it was then.
const LandingCard = ({
  repo,
  landing,
  dependency,
  follow,
  onRunDependency,
  onShowTerminal,
  onClose,
}: {
  repo: RepoSync
  landing: SyncLanding
  dependency: DependencyRun | undefined
  follow: SyncTerminals["follow"] | undefined
  onRunDependency: () => void
  onShowTerminal: (id: string) => void
  onClose: () => void
}): React.JSX.Element => {
  const [now] = useState(Date.now)
  const progress = useProgress(dependency, follow)
  const underway = progress?.phase === "running"
  const folder =
    landing.dependencies?.dir === undefined ? "." : dirOf(landing.dependencies.file, repo)
  return (
    <Readout
      repo={repo}
      tone="success"
      tag="Caught up"
      route={`${repo.branch} ‹ origin`}
      onClose={onClose}
      said={landing.dependencies ? terminalSaid(landing.dependencies.command, progress) : undefined}
      foot={
        <>
          <span>
            {underway
              ? `Runs in its own terminal, in ${placeOf(repo, folder)}`
              : landingFoot(landing, now)}
          </span>
          {dependency && (
            <button
              type="button"
              className="files-show"
              onClick={() => onShowTerminal(dependency.id)}
            >
              Show it
            </button>
          )}
        </>
      }
    >
      <MergeLog repo={repo} merges={landing.merges} />
      {dependencyLines({
        repo,
        landing,
        at: Math.min(landing.merges.length, listed + 1),
        progress,
        onRun: onRunDependency,
      })}
    </Readout>
  )
}

// The folder of a lockfile from its repository, "." for the top.
const dirOf = (file: string, repo: RepoSync): string => {
  const path = lockPathIn(repo, file)
  const slash = path.lastIndexOf("/")
  return slash < 0 ? "." : path.slice(0, slash)
}

// Novadeck's own words for why it didn't move: a comment, not git's.
const said = (text: string): string => {
  const plain = text.replace(/\.$/, "")
  return `# ${plain.charAt(0).toLowerCase()}${plain.slice(1)}`
}

// What main left behind: the merges waiting, why they were left, and the command that moves
// main, which Run runs here. A refusal is git's own words in red where it was git that refused,
// else Novadeck's in a comment, with where main stays. A runner that names no command (before
// revision 25) gets the facts alone.
const BehindCard = ({
  repo,
  run,
  onUpdate,
  onClose,
  then,
}: {
  repo: RepoSync
  run: UpdateRun | undefined
  onUpdate: () => void
  onClose: () => void
  // A step after the card's own: a catch-up's install.
  then?: React.ReactNode
}): React.JSX.Element | null => {
  const { behind } = repo
  if (!behind) return null
  const command = moveCommand(behind)
  const refused = run?.state === "refused" ? run : undefined
  const at = Math.min(behind.merges.length, listed + 1)
  const stays = behind.local ?? repo.head
  const hint = [...(refused?.git ?? []), refused?.said ?? ""].some((each) =>
    /local changes|overwritten/i.test(each),
  )
  return (
    <Readout
      repo={repo}
      tone={refused ? "danger" : "warning"}
      tag={refused ? "Refused" : "Behind"}
      onClose={onClose}
      route={`${repo.branch} · ${behind.count} behind origin`}
      said={
        run?.state === "running"
          ? `Running ${command ?? "the move"}`
          : refused
            ? `${command ?? "The move"} was refused: ${refused.said}`
            : undefined
      }
      foot={refused && hint ? "Commit or set aside the edit, then run it again" : undefined}
    >
      <MergeLog repo={repo} merges={behind.merges} />
      {!refused && behind.why !== keepMainOffWhy && (
        <Line at={at} className="files-comment" data-gap="true">
          # {behind.why === null ? "main hasn't moved yet" : whyBehind(behind)}
        </Line>
      )}
      {command !== undefined && (
        <CommandLine
          at={at + 1}
          command={command}
          primary={!refused}
          running={run?.state === "running"}
          onRun={onUpdate}
          {...(run?.state === "running" && {
            lead: <Glyph phase="running" label="Running" />,
          })}
        />
      )}
      {refused?.git?.map((text, index) => (
        <Line
          // eslint-disable-next-line react/no-array-index-key -- Git's lines are as printed, in order.
          key={index}
          at={at + 2 + index}
          className="files-err"
        >
          {text}
        </Line>
      ))}
      {refused && refused.git === undefined && (
        <Line at={at + 2} className="files-comment">
          {said(refused.said)}
        </Line>
      )}
      {refused?.more !== undefined && (
        <Line at={at + 22} className="files-comment">
          # … {refused.more} more {refused.more === 1 ? "line" : "lines"}
        </Line>
      )}
      {refused && (
        <Line at={at + 23} className="files-comment" data-gap="true">
          #{" "}
          {stays
            ? `main stays at ${shortSha(stays)}, your files as they are`
            : "main stays as it is"}
        </Line>
      )}
      {then}
    </Readout>
  )
}

// A move that went through here: what was waiting, and the command with its check, which is all
// there is to say; the card stays until it is closed, and focus is on the check.
const MovedCard = ({
  repo,
  command,
  onClose,
  then,
}: {
  repo: RepoSync
  command: string
  onClose: () => void
  // A step after the card's own: a catch-up's install.
  then?: React.ReactNode
}): React.JSX.Element => {
  const merges = repo.behind?.merges ?? []
  const line = useRef<HTMLDivElement>(null)
  useEffect(() => line.current?.focus(), [])
  return (
    <Readout
      repo={repo}
      tone="success"
      tag="Caught up"
      route={`${repo.branch} ‹ origin`}
      said={`${command} moved main`}
      onClose={onClose}
    >
      <MergeLog repo={repo} merges={merges} />
      <Line
        at={Math.min(merges.length, listed + 1)}
        className="files-command"
        data-gap="true"
        tabIndex={-1}
        ref={line}
      >
        <Glyph phase="done" label="Moved" />
        <span className="files-t">{command}</span>
      </Line>
      {then}
    </Readout>
  )
}

// What main has that origin lacks: its commits, newest first, and the push that sends them, which
// Run runs in a terminal of its own, where git can ask for a sign-in and the repository's hooks run
// as they do for the person. Where origin moved too a push would be refused, so the card first
// offers what puts main's commits on top of origin's (on main), in a terminal too, as it can stop
// on a conflict. It holds the snapshot it was opened on; once the push's terminal finishes, the
// repositories are read again (the panel does, whether or not the card shows), and the mark goes
// where origin has the commits; where it doesn't, Run is still there.
const AheadCard = ({
  repo,
  push,
  pull,
  follow,
  onPush,
  onPull,
  onShowTerminal,
  onClose,
  then,
}: {
  repo: RepoSync
  push: DependencyRun | undefined
  pull: DependencyRun | undefined
  follow: SyncTerminals["follow"] | undefined
  onPush: () => void
  onPull: () => void
  onShowTerminal: (id: string) => void
  onClose: () => void
  // A step after the card's own: a catch-up's install.
  then?: React.ReactNode
}): React.JSX.Element | null => {
  const pushed = useProgress(push, follow)
  const pulled = useProgress(pull, follow)
  const { outgoing, behind } = repo
  if (!outgoing) return null
  // The step run last is the one the foot speaks of.
  const latest =
    pull && (!push || pull.startedAt > push.startedAt)
      ? { run: pull, progress: pulled, command: outgoing.pull ?? "" }
      : push
        ? { run: push, progress: pushed, command: outgoing.command }
        : undefined
  const progress = latest?.progress
  const foot =
    progress === undefined
      ? "Runs in its own terminal, where git can ask you to sign in"
      : progress.phase === "running"
        ? `Runs in its own terminal, in ${placeOf(repo, ".")}`
        : progress.phase === "failed"
          ? "It failed: its terminal says why"
          : "Its terminal says how it went"
  // Where origin moved too: its merges, the step that puts main's commits on top of them, then the
  // commits and their push. Otherwise the commits and their push alone.
  const merges = behind ? Math.min(behind.merges.length, listed + 1) : 0
  const step = behind ? merges + 2 : 0
  const from = behind ? step + 1 : 0
  const at = from + Math.min(outgoing.commits.length, listed + 1)
  const more = outgoing.count - outgoing.commits.length
  return (
    <Readout
      repo={repo}
      tone={behind ? "warning" : "ink"}
      tag={behind ? "Behind" : "Ahead"}
      route={
        behind
          ? `${repo.branch} · ${behind.count} behind, ${repo.ahead} ahead`
          : `${repo.branch} · ${repo.ahead} ahead of origin`
      }
      said={latest ? terminalSaid(latest.command, latest.progress) : undefined}
      onClose={onClose}
      foot={
        <>
          <span>{foot}</span>
          {latest && (
            <button
              type="button"
              className="files-show"
              onClick={() => onShowTerminal(latest.run.id)}
            >
              Show it
            </button>
          )}
        </>
      }
    >
      {behind && (
        <>
          <MergeLog repo={repo} merges={behind.merges} />
          {outgoing.pull === undefined ? (
            <Line at={merges} className="files-comment" data-gap="true">
              # origin moved too: on {repo.branch}, git pull --rebase puts these first
            </Line>
          ) : (
            <>
              <Line at={merges} className="files-comment" data-gap="true">
                # origin moved too: these go first
              </Line>
              <TerminalCommand
                at={merges + 1}
                command={outgoing.pull}
                progress={pulled}
                onRun={onPull}
                primary
                again
              />
            </>
          )}
          <Line at={step} className="files-comment" data-gap="true">
            # then {plural(outgoing.count, "commit")} to push
          </Line>
        </>
      )}
      <MergeLog repo={repo} merges={outgoing.commits} noun="commit" from={from} />
      {more > 0 && (
        <Line at={at} className="files-comment">
          # … {plural(more, "more commit")}
        </Line>
      )}
      <TerminalCommand
        at={at + 1}
        command={outgoing.command}
        progress={pushed}
        onRun={onPush}
        gap={!behind}
        again
      />
      {then}
    </Readout>
  )
}

// The install a catch-up's changed lockfile asks for, as a step at the end of a card that is about
// something else first (main behind, or commits to push): one card for each repository.
const InstallStep = ({
  repo,
  dependency,
  follow,
  onRun,
}: {
  repo: RepoSync
  dependency: DependencyRun | undefined
  follow: SyncTerminals["follow"] | undefined
  onRun: () => void
}): React.JSX.Element | null => {
  const progress = useProgress(dependency, follow)
  const { landing } = repo
  if (!landing?.dependencies) return null
  return dependencyLines({ repo, landing, at: listed * 3, progress, onRun })
}

// What a card holds. A landing's is the snapshot it was opened on; a behind card follows the
// repository as it stands, and after Run moved main stays as the move left it (`behind` is then
// the snapshot it was opened on).
export const SyncCard = ({
  kind,
  repo,
  run,
  onUpdate,
  dependency,
  follow,
  onRunDependency,
  push,
  onPush,
  pull,
  onPull,
  onShowTerminal,
  onClose,
}: {
  kind: SyncCardKind
  repo: RepoSync
  run: RepoRun | undefined
  onUpdate: () => void
  dependency: DependencyRun | undefined
  // Follows the terminal a command runs in: the dependency command's, the push's.
  follow: SyncTerminals["follow"] | undefined
  onRunDependency: () => void
  // The terminals the push and the pull before it were run in, and their Runs.
  push: DependencyRun | undefined
  onPush: () => void
  pull: DependencyRun | undefined
  onPull: () => void
  onShowTerminal: (id: string) => void
  // Its close button, and Escape inside it.
  onClose: () => void
}): React.JSX.Element | null => {
  if (kind === "new")
    return repo.landing ? (
      <LandingCard
        repo={repo}
        landing={repo.landing}
        dependency={dependency}
        follow={follow}
        onRunDependency={onRunDependency}
        onShowTerminal={onShowTerminal}
        onClose={onClose}
      />
    ) : null
  // A catch-up's install where the card is about something else first.
  const then = repo.landing?.dependencies ? (
    <InstallStep repo={repo} dependency={dependency} follow={follow} onRun={onRunDependency} />
  ) : undefined
  if (kind === "ahead")
    return (
      <AheadCard
        repo={repo}
        push={push}
        pull={pull}
        follow={follow}
        onPush={onPush}
        onPull={onPull}
        onShowTerminal={onShowTerminal}
        onClose={onClose}
        then={then}
      />
    )
  return run?.run.state === "ok" && repo.behind ? (
    <MovedCard repo={repo} command={run.command} onClose={onClose} then={then} />
  ) : (
    <BehindCard repo={repo} run={run?.run} onUpdate={onUpdate} onClose={onClose} then={then} />
  )
}

// The card's name, for assistive technology.
export const cardLabel = (kind: SyncCardKind, repo: RepoSync): string =>
  kind === "new"
    ? `${repo.name} caught up with origin`
    : kind === "ahead"
      ? `${repo.name} is ahead of origin`
      : `${repo.name} is behind origin`

// Keeps `agoOf` and `newCount` where the card's words are, for the notices that say the same.
export { agoOf, newCount }
