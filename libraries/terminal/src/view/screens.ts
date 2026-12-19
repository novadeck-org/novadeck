import {
  writeTo,
  type ITheme,
  type Terminal,
  type View,
  type ViewRenderer,
} from "@novadeck/emulator/browser"

import { measureCols, sizeBounds } from "../size.js"
import { copyOnSelect, readClipboard, takeClipboardWrites } from "./copy.js"
import { followTerminal, type FollowedTerminal, type FollowOptions, type Screen } from "./follow.js"
import { frameInput } from "./frame-input.js"
import { frameWheel } from "./frame-wheel.js"
import {
  foldersAmong,
  pastedFiles,
  pasteFiles,
  takeClipboardKeys,
  takeFilePastes,
  type PasteFailure,
  type PasteTarget,
} from "./paste.js"
import { silenceQueries } from "./queries.js"
import { scaleToFit } from "./scale.js"
import { xtermScreen } from "./screen-input.js"
import { softKeyboard } from "./soft-keyboard.js"
import { takeIdleMs } from "./takeover.js"
import { touchScroll } from "./touch-scroll.js"
import {
  createStore,
  nextViewState,
  openingState,
  type MutableStore,
  type Store,
  type ViewChange,
  type ViewPhase,
  type ViewState,
} from "./view-state.js"

const clamp = (value: number, bounds: { readonly min: number; readonly max: number }): number =>
  Math.min(bounds.max, Math.max(bounds.min, Math.floor(value)))
// The size, held to the sizes a terminal takes.
export const clampSize = (size: {
  readonly cols: number
  readonly rows: number
}): { readonly cols: number; readonly rows: number } => ({
  cols: clamp(size.cols, sizeBounds.cols),
  rows: clamp(size.rows, sizeBounds.rows),
})

// How long a terminal's size stays still before it refits after a resize. Each refit
// forces a layout and may tell the host, so a zoom or a drag refits once it pauses,
// not on every frame across dozens of terminals.
const resizeSettleMs = 120
// How long the notice of a failed paste stays.
export const pasteNoticeMs = 4_000
// How long the notice of a takeover stays.
export const tookNoticeMs = 2_500
// How long after a wheel turn arrow keys the emulator makes of it (in a full-screen program that
// takes no mouse) are still the wheel's: they are not the person asking for the keyboard.
const wheelKeysMs = 120
// How long the notice of a copy stays: long enough to see, short enough to be out of the
// way of the output under it.
export const copyNoticeMs = 1_200

// What the screens are built from: the owner's emulator, theme, stream and policies. The
// screens know no app, wire or protocol; whatever is the owner's comes in here.
export type TerminalScreensOptions<K> = FollowOptions<K> & {
  // The key as a string, which names its screen.
  readonly keyOf: (key: K) => string
  // Opens an emulator in `container`. The screens subscribe to its renderer changes themselves.
  readonly emulator: (
    container: HTMLElement,
    open: { readonly fontSize: number; readonly fontFamily: string; readonly theme: ITheme },
  ) => View
  readonly theme: {
    // The theme where `element` draws, or where the page is while it has no place. The
    // parts are read when asked for: a font is taken without a resolve of the colours.
    readonly resolve: (element: Element) => { readonly theme: ITheme; readonly fontFamily: string }
    // Calls `listener` whenever the theme changes, until the returned stop.
    readonly changed: (listener: () => void) => () => void
  }
  // Makes the store of each screen's state; the owner's own, so what it observes of stores
  // reaches the screens' too. Default: a plain store.
  readonly store?: <S>(initial: S) => MutableStore<S>
  readonly markup?: {
    // Attributes of the emulator's input field, set before its accessible name.
    readonly input?: Readonly<Record<string, string>>
    // The class of the element a screen draws in.
    readonly containerClass?: string
    // A selector for the frame around the element a screen is placed in, padding and all: a
    // finger's drag or a wheel turn there scrolls the screen as over the screen itself.
    readonly frame?: string
  }
  // What the owner draws over the terminal's own output, given its view when its screen opens:
  // `restored` is called once a snapshot of the host's screen is drawn (on opening and on every
  // reattach), `dispose` as the screen closes.
  readonly overlay?: (
    key: K,
    view: View,
  ) => { readonly restored: () => void; readonly dispose: () => void } | undefined
  // Called with the terminal's restart, as Enter asks for it in an ended shell.
  readonly restart: (key: K) => void
  // How long a screen nobody shows follows its terminal before it parks, and how many parked
  // screens stay before the one parked longest closes. Defaults: `parkMs`, `parkedCap`.
  readonly park?: { readonly afterMs: number; readonly keep: number }
  // The owner's rule for how long a screen nobody shows stays: `shown` says whether the
  // terminal is wanted on screen, which keeps it indefinitely; otherwise it goes after
  // `afterMs` of the clock's time.
  readonly retain: { readonly afterMs: number; readonly shown: (key: K) => boolean }
  // The wording of the notice that tells the person a copy from the terminal reached the
  // clipboard: a selection, Ctrl+C's or a program's own. None shows without one.
  readonly copied?: string
  // The wording of the notice that tells the person this client has the keyboard now, after a
  // key that took control of an observed terminal was not delivered. None shows without one.
  readonly took?: string
  readonly paste: {
    // Saves a file on the host's machine and resolves with its path there.
    readonly upload: (
      key: K,
      file: { readonly name: string; readonly data: Uint8Array },
    ) => Promise<string>
    // A file's own path on the host's machine, or "" for one that has none there.
    readonly pathOf?: ((file: File) => string) | undefined
    // The most a file may be to upload.
    readonly maxBytes: number
    // The wording of a failed paste's notice.
    readonly notice: (failure: PasteFailure) => string
  }
}

// One terminal's emulator and its attachment to its host, outliving the mounts that
// show it: switching views moves its container into the next mount's element instead of opening
// a new emulator and attaching again.
type OpenScreen = {
  // The element the emulator draws in; a mount moves it into its own element.
  readonly container: HTMLDivElement
  readonly xterm: Terminal
  readonly followed: FollowedTerminal
  // Which renderer draws it: WebGL while shown where its view wants it and a context is
  // free, else the DOM one.
  readonly renderer: ViewRenderer
  // What the person is told of it, and why typing is refused.
  readonly state: MutableStore<ViewState>
  // Applies a change to the state, and the lock it brings to the emulator's input.
  readonly refresh: (change?: ViewChange) => void
  // Tells it what the person can see of it, which with its renderer sets how often it draws
  // its output (`paceFor`).
  readonly attend: (seen: { readonly selected?: boolean; readonly visible?: boolean }) => void
  // Measures the font again where the screen draws (the owner's family or the theme's), and
  // fits once its cells are measured.
  readonly takeFont: () => void
  // The input's accessible name, as last written.
  label: string
  // The shell's stage, as the mount last said.
  phase: ViewPhase
  // Starts a fresh shell, as Enter or the Restart button asks.
  readonly restart: () => void
  // Whether the shell takes what is typed or pasted now: not while input is refused, nor once it
  // ended and takes only Enter.
  readonly takesInput: () => boolean
  // Pastes the paths of `files` as a paste of them does (`pasteFiles`).
  readonly pasteFiles: (files: readonly File[], folders: ReadonlySet<File>) => void
  // Set when a mount goes while focused, so the next to show this screen focuses it again.
  refocus: boolean
  // Finds the frame around the container that takes its drags and wheel turns again
  // (frame-input.ts), as where it is placed.
  readonly reframe: () => void
}

// What a mount opens a screen with: the input's accessible name and the shell's stage, and
// whether its view wants WebGL.
export type ShowOptions = {
  readonly label: string
  readonly phase: ViewPhase
  readonly webgl: boolean
  // Whether it is the terminal the person has selected; absent means it is.
  readonly selected?: boolean
  // Whether the person can see it where it is: not behind its chat, not kept out of sight by
  // its view. Absent means they can.
  readonly visible?: boolean
  // Whether the person uses it here now, which takes control from a client that isn't typing.
  // Absent means not.
  readonly used?: boolean
}

// How often a screen draws its output, by what the person can see and what drawing it costs,
// the same in every view (`paceFor`). Paced, it gathers what arrives and draws it in one write.
// One the person can't see draws now and then, so it stays near what its terminal shows, and
// fitted, as the terminal behind a chat must be. One they can see, not selected, on the DOM
// renderer, whose every draw costs the page style and layout, draws a few times a second: as
// Canvas draws every window, or Grid those past the WebGL contexts. The selected one, and any
// WebGL draws, draw as output comes.
export const unseenPaceMs = 1000
export const domPaceMs = 250
export const paceFor = ({
  selected,
  visible,
  webgl,
}: {
  readonly selected: boolean
  readonly visible: boolean
  readonly webgl: boolean
}): number => (!visible ? unseenPaceMs : selected || webgl ? 0 : domPaceMs)

// A mount's hold on a terminal's screen, from `acquire` to `release`.
export type Hold = {
  // This screen's state; it is the same store for as long as the screen stays open.
  readonly state: Store<ViewState>
  // Puts the screen in `element`, which holds nothing else, and fits it there now and on
  // the next frame. Focuses it again when a mount before this one left it focused, unless the
  // person types elsewhere now.
  readonly place: (element: HTMLElement) => void
  // Changes what differs; equal values write nothing.
  readonly update: (change: {
    readonly label?: string
    readonly phase?: ViewPhase
    readonly webgl?: boolean
    readonly selected?: boolean
    readonly visible?: boolean
    readonly used?: boolean
  }) => void
  // Focuses the input, and says whether the focus landed in the screen.
  readonly focus: () => boolean
  // Takes control of an observed terminal, as the person's Take over does, or with `ifIdle` only
  // where its controller isn't typing, as a click on the screen does.
  readonly take: (options?: { readonly ifIdle?: boolean }) => void
  // Whether files dropped on it would go in now, as pasted ones would: while its shell takes
  // input. Where it doesn't, as while reconnecting or once it ended, a paste goes nowhere.
  readonly takesFiles: () => boolean
  // Takes the files of a drop as a paste of them (`pasteFiles`): each one's own path where the
  // owner knows it, else a copy's on the host's machine, then focuses the screen, so typing goes
  // on after them. Read during the drop, which alone tells a folder apart. Nothing where it
  // doesn't take files.
  readonly dropFiles: (data: DataTransfer) => void
  // Lets the screen go, once. With `unmount`, focus the screen holds is left for the next
  // mount to restore; without it (out of sight, staying mounted) none is.
  readonly release: (options?: { readonly unmount?: boolean }) => void
}

type Entry = {
  readonly container: HTMLDivElement
  screen?: OpenScreen
  dispose?: () => void
  users: number
  // The connection's changes reach the screen while it has users.
  unwatch?: (() => void) | undefined
  timer?: ReturnType<typeof setTimeout> | undefined
  parking?: ReturnType<typeof setTimeout> | undefined
}

// One owner's screens of its terminals, from `createTerminalScreens`.
export type TerminalScreens<K> = {
  // The terminal's screen for a mount that shows it, opened on first use. Each acquire has
  // the one release its handle makes.
  readonly acquire: (key: K, options: ShowOptions) => Hold
  // Starts a fresh shell in the ended terminal, shown or not: through its open screen, which
  // then takes no keys until the fresh shell's screen arrives, else through the owner's
  // `restart`. Restarting past an open screen would leave it waiting for Enter, taking the
  // keys typed to the fresh shell as a restart's.
  readonly restart: (key: K) => void
  // Lets go of the screens of every terminal `match` names, as when the owner stops showing
  // their project and another client is to control them: each closes at once, detaching from its
  // terminal, a screen still held by a mount as that mount lets go of it. A screen shown again
  // before then stays. Never the terminal itself.
  readonly release: (match: (key: K) => boolean) => void
  // Sets the terminal font from Preferences: new screens open in it and the open ones
  // whose size or most columns differ change to it and fit again.
  readonly setFont: (font: TerminalFont) => void
  // Pastes text into the terminal's screen as the person's own paste: bracketed when its
  // program asked for that, and never followed by Enter. Dictation targets a terminal the
  // person is looking at, so a terminal with no open screen, or one whose stream isn't
  // drawing it (parked out of sight, reconnecting, or taking up again), or whose shell
  // exited, has nothing to type into and gets nothing: opening a second attachment to write
  // behind a screen that is not there, for a paste with no brackets, would run the text as
  // typed commands. Says whether it pasted. Line breaks and other control characters become
  // spaces first: outside bracketed paste xterm turns a newline into Enter, which would
  // submit what was said.
  readonly typeInto: (key: K, text: string) => boolean
  // Whether this client only observes the terminal now, another controlling it, as its screen
  // knows synchronously. False for a terminal with no open screen.
  readonly observing: (key: K) => boolean
  // Takes control of an observed terminal for typing that isn't a key, as dictation does:
  // resolves once it is here (at once where it already is), rejects with the host's refusal,
  // such as CONTROL_BUSY while the controller wrote within `ifIdleMs`.
  readonly take: (key: K, options?: { readonly ifIdleMs?: number }) => Promise<void>
}

// The terminal font the owner asks for: the size, a family that goes in front of the
// theme's own chain (so the chain's symbol fonts still draw what the family lacks), and the
// most columns a screen fits to, its measure: `measureCols` when left out, and "fill" for as
// many as the frame holds.
export type TerminalFont = {
  readonly size: number
  readonly family?: string
  readonly columns?: number | "fill"
}

// The most columns a screen in `font` fits to.
const columnsOf = (font: TerminalFont): number =>
  font.columns === "fill" ? sizeBounds.cols.max : (font.columns ?? measureCols)

// A family name as one CSS font-family entry, quoted so a name with spaces, digits or
// punctuation stays one family, and with the characters that would end the quotes escaped.
const quoted = (family: string): string =>
  `"${family.replaceAll(/[\\"]/g, "\\$&").replaceAll(/[\n\r]/g, " ")}"`

// The chain a terminal draws in: the owner's family, if any, then the theme's.
export const familyChain = (font: TerminalFont, theme: string): string =>
  font.family?.trim() ? `${quoted(font.family.trim())}, ${theme}` : theme

// The size screens open in until the owner says: Preferences' own default.
const defaultFontSize = 13

// How often a screen nobody shows checks whether to go: often enough for the next view
// to take it, or for a view whose code is loading to arrive, to find it ready.
const releaseCheckMs = 1000
// How long a screen nobody shows keeps following its terminal's output before it parks:
// long enough for the next view to take it as it is, short enough that a dozen busy agents
// out of sight cost nothing to draw. Shown again, it takes the host's screen as it is then.
export const parkMs = 5_000
// How many parked screens stay before the one parked longest closes. Each holds its emulator's
// buffer, so without a count a long session's grows without bound. With 16, a Grid of up to 16
// terminals finds every screen still parked, not closed, after a trip to another session or
// view; a bigger one loses those parked first. Fewer would close some of a common Grid's, and
// a closed screen costs a full snapshot resync when it is shown again.
export const parkedCap = 16

// Whether keys typed now go into `element`: a text field, or editable content.
const typing = (element: Element | null): boolean =>
  element !== null &&
  (element.matches("input, textarea, select") ||
    element.closest("[contenteditable]:not([contenteditable='false'])") !== null)

// Names the screen's input, writing only when the name changes.
const writeLabel = (screen: OpenScreen, label: string): void => {
  if (screen.label === label) return
  screen.label = label
  screen.xterm.textarea?.setAttribute("aria-label", label)
}

// The screens of one host's terminals. A mount acquires its terminal's screen
// while it shows it and releases it after. A released screen stays while its terminal
// exists, so the other views, and later the other sessions and projects, find it ready; it
// closes once its terminal does, its session has stayed off screen for `retain.afterMs`, or more than
// `park.keep` screens are parked and it was parked longest.
export const createTerminalScreens = <K>(o: TerminalScreensOptions<K>): TerminalScreens<K> => {
  const id = o.keyOf
  const parkAfterMs = o.park?.afterMs ?? parkMs
  const cap = o.park?.keep ?? parkedCap
  const entries = new Map<string, Entry>()
  // The key each entry opened for, and the entries to close once nothing holds them.
  const keys = new Map<string, K>()
  const doomed = new Set<string>()
  // The parked screens, the one parked longest first: a map keeps the order its keys were
  // added in, so a screen shown again leaves it and parking it again puts it last.
  const parked = new Map<string, { key: K; entry: Entry }>()
  // The font the owner last asked for, which a screen opens in and is brought to.
  let font: TerminalFont = { size: defaultFontSize }
  let fontSettling: ReturnType<typeof setTimeout> | undefined
  let fontPending = false
  const entryOf = (key: K): Entry => {
    const known = entries.get(id(key))
    if (known) return known
    const container = document.createElement("div")
    if (o.markup?.containerClass !== undefined)
      container.setAttribute("class", o.markup.containerClass)
    const created: Entry = { container, users: 0 }
    entries.set(id(key), created)
    keys.set(id(key), key)
    return created
  }

  const open = (key: K, entry: Entry, { label, phase }: Omit<ShowOptions, "webgl">): OpenScreen => {
    const { container } = entry
    const resolved = o.theme.resolve(container)
    const view = o.emulator(container, {
      fontSize: font.size,
      fontFamily: familyChain(font, resolved.fontFamily),
      theme: resolved.theme,
    })
    const xterm = view.terminal
    const overlay = o.overlay?.(key, view)
    const queries = silenceQueries(xterm)
    for (const [name, value] of Object.entries(o.markup?.input ?? {}))
      xterm.textarea?.setAttribute(name, value)
    xterm.textarea?.setAttribute("aria-label", label)
    // How often it draws its output now (`paceFor`); following it gathers what arrives for
    // that long into one write, in stream order (follow.ts). A change ends a wait at once.
    let paceMs = 0
    let attention = { selected: true, visible: true }
    const paceWaiters = new Set<() => void>()
    const repace = (): void => {
      const next = paceFor({ ...attention, webgl: view.renderer.drawn() })
      if (next === paceMs) return
      paceMs = next
      for (const wake of paceWaiters) wake()
      paceWaiters.clear()
    }
    // While this client only observes: the pty's size the screen is drawn at, scaled to fit.
    let observed: { readonly cols: number; readonly rows: number } | null = null
    const scales = ["transform", "transform-origin", "width", "height"] as const
    const rescale = (): void => {
      const element = xterm.element
      if (!element) return
      if (!observed) {
        for (const property of scales) element.style.removeProperty(property)
        container.style.removeProperty("overflow")
        return
      }
      // The layout size, which neither Canvas's zoom nor this scale changes.
      const screen = element.querySelector<HTMLElement>(".xterm-screen")
      const natural = { width: screen?.offsetWidth ?? 0, height: screen?.offsetHeight ?? 0 }
      const factor = scaleToFit(natural, {
        width: container.clientWidth,
        height: container.clientHeight,
      })
      if (factor === undefined) return
      container.style.overflow = "hidden"
      element.style.width = `${natural.width}px`
      element.style.height = `${natural.height}px`
      element.style.transformOrigin = "0 0"
      element.style.transform = factor < 1 ? `scale(${factor})` : ""
    }
    const drawn: Screen = {
      exited: () => {},
      live: () => {},
      observe: (size) => {
        observed = size
        rescale()
        // The renderer measures its cells after the resize that came with it.
        if (size) requestAnimationFrame(() => observed === size && rescale())
      },
      strip: (control) => refresh({ control }),
      took: () => {
        if (o.took) say(o.took, tookNoticeMs)
      },
      write: (data) => writeTo(xterm, data),
      // xterm's reset leaves its parser as it was, which a stream cut short or a write that
      // failed may have left inside a sequence: a CAN ends any, before the screen that follows.
      reset: () => {
        xterm.reset()
        xterm.write("\x18")
      },
      restored: () => overlay?.restored(),
      pace: () => paceMs,
      paced: () => new Promise<void>((resolve) => paceWaiters.add(resolve)),
      resize: ({ cols, rows }) => {
        if (xterm.cols !== cols || xterm.rows !== rows) xterm.resize(cols, rows)
      },
      // The frame's size, held to the measure: a wider frame leaves the rest of its width
      // empty, as a short line does.
      fit: () => {
        const size = view.fit()
        return size && clampSize({ cols: Math.min(size.cols, columnsOf(font)), rows: size.rows })
      },
    }
    // The state a person sees, with the lock recomputed in the same step as the change that
    // brings it, so each change notifies once. The emulator's input follows the lock.
    let stage = phase
    const facts = () => ({ link: o.connection.getSnapshot(), phase: stage })
    const state = (o.store ?? createStore)<ViewState>(openingState(facts()))
    let locked: boolean | undefined
    const refresh = (change: ViewChange = {}): void => {
      const { lock } = state.update((current) => nextViewState(current, change, facts()))
      if (locked === (lock !== null)) return
      locked = lock !== null
      xterm.options.disableStdin = locked
      xterm.textarea?.setAttribute("aria-disabled", String(locked))
    }
    const followed = followTerminal(o, key, {
      ...drawn,
      reset: () => {
        refresh({ waits: false })
        drawn.reset()
      },
      exited: (waits) => refresh({ waits }),
      live: (live, resuming = false) => refresh({ live, resuming }),
    })
    // The renderers measure a cell alike, width and height (the emulator patches xterm's DOM one to WebGL's whole
    // device pixels), so this changes nothing unless a font or ratio differs; it fits again anyway.
    view.onRendererChange(() => {
      // Counted when the fit sent the pty another size.
      if (followed.refit()) view.renderer.resized()
      // Drawing costs differ by renderer.
      repace()
    })
    const screen: OpenScreen = {
      container,
      xterm,
      followed,
      renderer: view.renderer,
      state,
      refresh,
      attend: (seen) => {
        attention = { ...attention, ...seen }
        repace()
      },
      takeFont: () => takeFont(),
      label,
      get phase() {
        return stage
      },
      set phase(next) {
        stage = next
      },
      restart: () => {
        // Locked until the fresh shell's screen arrives.
        refresh({ waits: false })
        o.restart(key)
      },
      takesInput: () => !gone && state.getSnapshot().lock === null && taking(),
      pasteFiles: (files, folders) => void pasteFiles(files, target, folders),
      refocus: false,
      reframe: () => framed.reframe(),
    }
    refresh()
    // Whether the shell takes input; one that exited or failed to start only listens for
    // Enter, to start again.
    const taking = (): boolean => screen.phase !== "ended" && !state.getSnapshot().waits
    // When the wheel last turned over the screen.
    let wheeled = 0
    const onWheel = (): void => {
      wheeled = Date.now()
    }
    container.addEventListener("wheel", onWheel, { capture: true, passive: true })
    // A finger's drag scrolls, on a touch screen with no wheel: the scrollback, or the program
    // that takes the wheel (a full-screen one, or one that takes the mouse). Both it and the
    // wheel do so over the frame the screen is placed in, as over its padding, which the
    // emulator's own wheel doesn't reach; not at what else the frame holds, such as a bar or a
    // chat, which keep their own.
    const reach = xtermScreen(xterm)
    // The container, what's in it, and what holds it in the frame: not what's beside it.
    const within = (at: EventTarget | null): boolean =>
      at instanceof Node && (container.contains(at) || at.contains(container))
    const takeInput = (frame: HTMLElement): (() => void) => {
      const touches = touchScroll(frame, reach, within)
      const wheels = frameWheel(frame, reach, within)
      return () => {
        touches()
        wheels()
      }
    }
    const framed = frameInput(container, o.markup?.frame, takeInput)
    const deliver = (data: string): void => {
      // Arrow keys the emulator makes of the wheel, in a terminal this client doesn't control,
      // are scrolling: they never ask for the keyboard. Where this client controls, `control` is
      // absent, and the wheel's mouse reports and arrow keys go to the program.
      if (
        (state.getSnapshot().control ?? null) !== null &&
        data.startsWith("\u001b") &&
        Date.now() - wheeled < wheelKeysMs
      )
        return
      if (taking()) return followed.input(data)
      if (data.includes("\r")) screen.restart()
    }
    const input = xterm.onData(deliver)
    // Some mouse reports arrive as binary; they go to the shell the same way.
    const binary = xterm.onBinary(deliver)
    // Pasted files go in as their paths on the host's machine, as a bracketed paste. An
    // upload that ends after the screen is gone pastes and tells nothing.
    let noticed: ReturnType<typeof setTimeout> | undefined
    let gone = false
    const target: PasteTarget = {
      upload: (file) => o.paste.upload(key, file),
      pathOf: o.paste.pathOf,
      maxBytes: o.paste.maxBytes,
      notice: o.paste.notice,
      paste: (text) => {
        if (!gone) xterm.paste(text)
      },
      failed: (text) => {
        say(text, pasteNoticeMs)
        failing = Date.now() + pasteNoticeMs
      },
    }
    // Until when a failed paste's notice stays, which a copy's doesn't cut short.
    let failing = 0
    // Shows `text` in the screen's notice for `ms`, in place of the one it has.
    const say = (text: string, ms: number): void => {
      if (gone) return
      refresh({ notice: text })
      clearTimeout(noticed)
      noticed = setTimeout(() => refresh({ notice: null }), ms)
    }
    // Says a copy reached the clipboard.
    const copied = (): void => {
      if (o.copied && Date.now() >= failing) say(o.copied, copyNoticeMs)
    }
    // Puts text on the clipboard, and says so once it is there; a page that may not write
    // it, or has no clipboard, copies nothing and says nothing.
    const copy = (text: string): void => {
      void navigator.clipboard?.writeText(text).then(copied, () => {})
    }
    // The browser's own copy of the selection, as macOS's ⌘C makes through the menu, says
    // so too.
    const browserCopy = (): void => {
      if (xterm.hasSelection()) copied()
    }
    container.addEventListener("copy", browserCopy)
    const pastes = takeFilePastes(container, target)
    // The copy and paste keys of Linux and Windows: Ctrl+C copies a selection, and Ctrl+V
    // pastes through the browser's paste, which `takeFilePastes` above completes for files.
    const keyboard = softKeyboard(xterm, container)
    takeClipboardKeys(xterm, copy, { edits: keyboard.edits })
    // A mouse selection copies as it ends, and a program may copy with OSC 52 while the
    // person is in this terminal; on every platform.
    const selections = copyOnSelect(xterm, container, copy)
    const writes = takeClipboardWrites(xterm, {
      focused: () => document.hasFocus() && document.activeElement === xterm.textarea,
      read: readClipboard,
      copy,
      copied,
    })
    let settling: ReturnType<typeof setTimeout> | undefined
    // The theme's font, once it has loaded: a bundled font still on its way arrives later,
    // and the terminal keeps the font it has until then. A new font changes the cell size,
    // so the terminal fits again.
    const takeFont = (theme = o.theme.resolve(container)): void => {
      void view.setFont(familyChain(font, theme.fontFamily)).then((measured) => {
        if (measured && !gone) followed.refit()
      })
    }
    // A theme sets the colours and the font.
    const retheme = (): void => {
      const theme = o.theme.resolve(container)
      view.setTheme(theme.theme)
      takeFont(theme)
    }
    // A container opened before it had a slot took the page's colours and font; once in one,
    // it takes its region's.
    let placed = container.isConnected
    // Out of sight, as a view keeps a terminal it isn't showing, it has no size. Shown
    // again, it takes the size it has now at once, not after a pause.
    let sized = Boolean(container.clientWidth && container.clientHeight)
    const resizes = new ResizeObserver(() => {
      if (!placed && container.isConnected) {
        placed = true
        retheme()
      }
      const was = sized
      sized = Boolean(container.clientWidth && container.clientHeight)
      clearTimeout(settling)
      if (sized && !was) followed.refit()
      else settling = setTimeout(() => followed.refit(), resizeSettleMs)
      // A frame that remounted around it changes its size, as a companion pane's does.
      framed.reframe()
    })
    resizes.observe(container)
    const unthemed = o.theme.changed(retheme)
    // The terminal opened in its font whether it had loaded or not; one still on its way
    // is measured again once it arrives.
    takeFont()
    o.on?.stage?.(key, "mounted")
    entry.dispose = () => {
      o.on?.stage?.(key, "gone")
      unthemed()
      clearTimeout(settling)
      resizes.disconnect()
      input.dispose()
      binary.dispose()
      gone = true
      pastes()
      keyboard.undo()
      selections()
      writes.dispose()
      container.removeEventListener("copy", browserCopy)
      container.removeEventListener("wheel", onWheel, { capture: true })
      framed.dispose()
      clearTimeout(noticed)
      queries.dispose()
      followed.stop()
      overlay?.dispose()
      view.dispose()
      container.remove()
    }
    return screen
  }

  const close = (key: K, entry: Entry): void => {
    entries.delete(id(key))
    keys.delete(id(key))
    doomed.delete(id(key))
    parked.delete(id(key))
    clearTimeout(entry.timer)
    clearTimeout(entry.parking)
    entry.unwatch?.()
    entry.dispose?.()
  }
  // A screen that parks joins the parked; one more than the cap closes the one parked longest,
  // through the same path as retention. A screen shown or not yet parked never closes here.
  const keep = (key: K, entry: Entry): void => {
    parked.set(id(key), { key, entry })
    for (const [, oldest] of parked) {
      if (parked.size <= cap) break
      close(oldest.key, oldest.entry)
    }
  }
  // A screen nobody shows goes once its terminal closes, or once its session has been off
  // screen for `retain.afterMs` of the clock's time, which timers falling behind in a hidden
  // window or a sleeping machine do not stretch; until then it waits, checking now and then.
  const settle = (key: K, entry: Entry, offSince?: number): void => {
    entry.timer = setTimeout(() => {
      entry.timer = undefined
      if (entry.users > 0) return
      const terminal = o.lifecycle(key)
      if (!terminal || terminal.closed) return close(key, entry)
      if (o.retain.shown(key)) return settle(key, entry)
      const since = offSince ?? Date.now()
      if (Date.now() - since >= o.retain.afterMs) close(key, entry)
      else settle(key, entry, since)
    }, releaseCheckMs)
  }

  // Takes one more hold on the terminal's screen, opening it on first use.
  const take = (
    key: K,
    { webgl, selected = true, visible = true, used = false, ...options }: ShowOptions,
  ): OpenScreen => {
    const entry = entryOf(key)
    const known = entry.screen
    // The hold counts once the screen is open: one that fails to open leaves nothing held.
    let screen: OpenScreen
    if (known) screen = known
    else {
      try {
        screen = entry.screen = open(key, entry, options)
      } catch (error) {
        entries.delete(id(key))
        throw error
      }
    }
    entry.users += 1
    doomed.delete(id(key))
    if (entry.timer !== undefined) clearTimeout(entry.timer)
    entry.timer = undefined
    clearTimeout(entry.parking)
    entry.parking = undefined
    parked.delete(id(key))
    // The connection reaches the screen while a mount holds it; what changed while none did
    // is read now.
    if (entry.users === 1) {
      entry.unwatch = o.connection.subscribe(() => screen.refresh())
    }
    if (known) {
      screen.phase = options.phase
      writeLabel(screen, options.label)
      screen.refresh()
    }
    screen.followed.unpark()
    screen.renderer.take(webgl)
    screen.attend({ selected, visible })
    screen.followed.use(used)
    return screen
  }
  const letGo = (key: K): void => {
    const entry = entries.get(id(key))
    if (!entry) return
    entry.users -= 1
    if (entry.users > 0) return
    if (doomed.has(id(key))) return close(key, entry)
    entry.screen?.followed.use(false)
    entry.unwatch?.()
    entry.unwatch = undefined
    if (entry.timer === undefined) settle(key, entry)
    // Until it parks it keeps its context, which a shown screen may take meanwhile.
    entry.screen?.renderer.idle()
    clearTimeout(entry.parking)
    entry.parking = setTimeout(() => {
      entry.parking = undefined
      if (entry.users !== 0) return
      if (!entry.screen) return
      entry.screen.followed.park()
      entry.screen.renderer.release()
      keep(key, entry)
    }, parkAfterMs)
  }

  return {
    acquire: (key, options) => {
      const screen = take(key, options)
      let released = false
      let wantsWebgl = options.webgl
      let frame: number | undefined
      const cancelFrame = (): void => {
        if (frame !== undefined) cancelAnimationFrame(frame)
        frame = undefined
      }
      return {
        state: screen.state,
        place: (element) => {
          // The element holds the container alone: one a screen opened again replaces the one
          // before.
          if (screen.container.parentElement !== element) element.replaceChildren(screen.container)
          // The frame around it takes its drags and wheel turns, padding and all.
          screen.reframe()
          screen.followed.refit()
          cancelFrame()
          frame = requestAnimationFrame(() => {
            frame = undefined
            if (screen.container.isConnected) screen.followed.refit()
          })
          // Not once the person types elsewhere, as in another terminal or a field: a screen
          // shown later would take their keys. A button or a row they clicked to come back,
          // or the page itself, gives it back.
          const active = document.activeElement
          if (screen.refocus && !(typing(active) && !screen.container.contains(active)))
            screen.xterm.focus()
          screen.refocus = false
        },
        update: ({ label, phase, webgl, selected, visible, used }) => {
          if (released) return
          if (used !== undefined) screen.followed.use(used)
          if (label !== undefined) writeLabel(screen, label)
          if (phase !== undefined && phase !== screen.phase) {
            screen.phase = phase
            screen.refresh()
          }
          if (webgl !== undefined && webgl !== wantsWebgl) {
            wantsWebgl = webgl
            screen.renderer.take(webgl)
          }
          if (selected !== undefined || visible !== undefined)
            screen.attend({
              ...(selected !== undefined && { selected }),
              ...(visible !== undefined && { visible }),
            })
        },
        focus: () => {
          screen.xterm.focus()
          return screen.container.contains(document.activeElement)
        },
        take: ({ ifIdle = false } = {}) =>
          void screen.followed.take(ifIdle ? { ifIdleMs: takeIdleMs } : undefined).catch(() => {}),
        takesFiles: () => !released && screen.takesInput(),
        dropFiles: (data) => {
          if (released || !screen.takesInput()) return
          const files = pastedFiles(data)
          if (files.length === 0) return
          const folders = foldersAmong(data, files)
          screen.xterm.focus()
          screen.pasteFiles(files, folders)
        },
        release: ({ unmount = false } = {}) => {
          if (released) return
          released = true
          cancelFrame()
          if (unmount && screen.container.contains(document.activeElement)) screen.refocus = true
          letGo(key)
        },
      }
    },
    setFont: (next) => {
      const familyChanged = familyChain(font, "") !== familyChain(next, "")
      const measured = columnsOf(font) !== columnsOf(next)
      font = next
      const changed: OpenScreen[] = []
      for (const { screen } of entries.values()) {
        if (!screen) continue
        const sized = screen.xterm.options.fontSize !== next.size
        if (sized) screen.xterm.options.fontSize = next.size
        // A new family changes the cell size once it is measured, which fits the screen again
        // (`takeFont`); a size or a measure alone fits now.
        if (familyChanged) screen.takeFont()
        if (sized || measured) changed.push(screen)
      }
      if (!changed.length) return
      // A slider sends a size per step. The first fits at once; while the steps keep coming, the
      // screens wait, and fit once more when they have paused, so the shells hear the first and
      // the last size, not each.
      const fitAfterPause = (): void => {
        fontSettling = undefined
        if (!fontPending) return
        fontPending = false
        for (const { screen } of entries.values()) screen?.followed.refit()
      }
      if (fontSettling !== undefined) {
        fontPending = true
        clearTimeout(fontSettling)
      } else for (const screen of changed) screen.followed.refit()
      fontSettling = setTimeout(fitAfterPause, resizeSettleMs)
    },
    release: (match) => {
      for (const [name, entry] of entries) {
        const key = keys.get(name)
        if (key === undefined || !match(key)) continue
        if (entry.users === 0) close(key, entry)
        else doomed.add(name)
      }
    },
    restart: (key) => {
      const screen = entries.get(id(key))?.screen
      if (screen) screen.restart()
      else o.restart(key)
    },
    observing: (key) => {
      const control = entries.get(id(key))?.screen?.state.getSnapshot().control
      return control !== undefined && control !== null
    },
    take: (key, options) => {
      const screen = entries.get(id(key))?.screen
      return screen
        ? screen.followed.take(options)
        : Promise.reject(new Error("The terminal has no screen."))
    },
    typeInto: (key, text) => {
      const screen = entries.get(id(key))?.screen
      const state = screen?.state.getSnapshot()
      if (!screen || !state?.live || o.connection.getSnapshot() !== "connected") return false
      // A shell that exited takes only Enter, to start again.
      if (screen.phase === "ended" || state.waits) return false
      // oxlint-disable-next-line no-control-regex -- Control characters are what this removes.
      const plain = text.replaceAll(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim()
      if (!plain) return false
      // Dictating twice in a row, or after typing a word, would run the words together.
      const buffer = screen.xterm.buffer.active
      const before = buffer
        .getLine(buffer.baseY + buffer.cursorY)
        ?.getCell(buffer.cursorX - 1)
        ?.getChars()
      screen.xterm.paste(before && before.trim() ? ` ${plain}` : plain)
      return true
    },
  }
}
