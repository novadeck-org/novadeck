import {
  createScreen,
  mouseReporting,
  readScreen,
  replay as replayOn,
  snapshot as serialize,
  trackMouse,
  type MouseEncoding,
  type Reporting,
  type Screen,
  type ScreenText,
  written,
} from "@novadeck/emulator/headless"

import { TerminalError, type Exit, type TerminalEvent } from "../contract.js"
import { spawnPty, type Disposable, type Pty, type PtyExit, type PtyOptions } from "../pty/pty.js"
import {
  launchCode,
  launchOf,
  markCode,
  markedCode,
  osc7Directory,
  osc9Directory,
  takenMark,
  withoutMarks,
  type Launch,
} from "../shell/osc.js"
import { splitReports } from "./reports.js"
import { Subscription } from "./subscription.js"

type Snapshot = Extract<TerminalEvent, { type: "snapshot" }>

type Event<T extends TerminalEvent["type"]> = Omit<Extract<TerminalEvent, { type: T }>, "sequence">

/** An event the terminal sequences: what its program drew, a resize, its exit. */
type Emitted = Event<"output"> | Event<"resized"> | Event<"exited">

// A mode report: `ESC [ ? Ps ; Pm $ y` (DEC) or `ESC [ Ps ; Pm $ y` (ANSI), whole.
// eslint-disable-next-line no-control-regex -- Escape sequences are what it reads.
const modeReport = /^\x1b\[\??\d+;\d+\$y$/

// One output event's characters at most.
const outputChars = 4096
// How much read output may wait to be drawn before the program is paused, in characters.
// Pausing for every chunk until it is drawn waits on a timer each time, about 15 ms on
// Windows: a TUI that redraws for every key of a paste, as Codex does there, where the
// paste reaches it as keys, then showed 100 characters in 6 s rather than 0.3 s.
const waitingChars = 256 * 1024

/** One owner's attachment: its mode, and the events it reads in order. */
export type Attachment = {
  readonly mode: "control" | "observe"
  /**
   * The next event, once the ack window lets it go; undefined once the attachment ended.
   * One call at a time: a call made while another waits leaves that one never settled.
   */
  next(): Promise<TerminalEvent | undefined>
  cancel(): void
}

/** How long a hold's safety caps let it last, in milliseconds. */
export type HoldBudget = {
  /** How long the person's input is held at most. */
  readonly inputMs: number
  /** How long the window's resizes are held at most, or until `settle`. */
  readonly sizeMs: number
  /**
   * Whether the keys held count as the person's only once delivered, as an answer's hold
   * may drop them (see `discard`).
   */
  readonly deferred?: boolean
}

/** The person's input to a terminal, held for one piece of work at the agent's input box. */
export type InputHold = {
  /** Lets the person's input go on, writing the keys it held; the resizes stay held. */
  readonly release: () => void
  /** Lets the window's resizes go on too, releasing the input if it is still held. */
  readonly settle: () => void
  /**
   * Lets the window's resizes go on in `ms`, after the work's last key: a `settle` before
   * then, by this hold or by the one that takes it over, waits until then instead of
   * applying them, as a resize as a turn starts may crash a TUI.
   */
  readonly settleAfter: (ms: number) => void
  /** Whether the input is still held. */
  readonly holding: () => boolean
  /** Drops what the person typed while their input was held. */
  readonly discard: () => void
}

/** A hold on a terminal that doesn't run: it holds nothing. */
export const noHold: InputHold = {
  release: () => {},
  settle: () => {},
  settleAfter: () => {},
  holding: () => false,
  discard: () => {},
}

/** A run of the terminal: its program, where it starts and the size it starts at. */
export type RunSpec = {
  readonly file: string
  /** Its arguments, or on Windows its whole command line as one string, as cmd needs one. */
  readonly args: readonly string[] | string
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  readonly cols: number
  readonly rows: number
  /** On Windows, the file made once its shell's job has settled (see `spawnPty`). */
  readonly scopeFile?: string | undefined
}

export type TerminalOptions = {
  /** An event's size as the transport sends it, which every budget counts. */
  readonly eventBytes: (event: TerminalEvent) => number
  readonly limits: {
    /** The replay ring's bytes: older events leave it, and a cursor before them gets a snapshot. */
    readonly historyBytes: number
    /** An attachment's queued and unacknowledged events, past which it fails `SLOW_CONSUMER`. */
    readonly subscriberBytes: number
    /** What an attachment may have unacknowledged before delivery waits. */
    readonly ackWindowBytes: number
    /** One snapshot, with as much scrollback as fits. */
    readonly snapshotBytes: number
  }
  /** The first run, started at once; a spawn that fails throws `SPAWN_FAILED`. */
  readonly spec: RunSpec
  /** The screen's scrollback, in lines. */
  readonly scrollback: number
  /** Who controls it at first: the creator, unless its connection was let go meanwhile. */
  readonly controller?: string | undefined
  /** How its ptys start: as a test plays them, and where their programs are kept (see `spawnPty`). */
  readonly pty?: PtyOptions
  /**
   * Tells of a listener of `event` that threw, once for each event in each run; the terminal
   * carries on, its other listeners included. As `"parse"`, tells of the first chunk of a run's
   * output its screen could not parse, which the screen skipped. To the console unless given.
   */
  readonly failed?: (error: unknown, event: keyof Listeners | "parse") => void
}

type Listeners = {
  /** A batch reached the screen: inside its draw, before its output is emitted. */
  drawn: () => void
  /** The run exited: inside the exit's draw, before `exited` is emitted. */
  exit: (exit: Exit) => void
  /** The exit was emitted and every attachment finished, in the same draw. */
  exited: () => void
  /** A size took effect on the screen, in its draw, before `resized` is emitted. */
  resized: (size: { cols: number; rows: number }) => void
  title: (title: string, run: Pty) => void
  /**
   * The shell's prompt reported its directory: OSC 7 for this machine, or OSC 9;9. `taken` once
   * the run's shell said it took its startup command (see `takenMark`), as reports after it are.
   */
  cwd: (cwd: string, run: Pty, taken: boolean) => void
  /** A program said it is starting another in the foreground (see `launchCode`). */
  launched: (launch: Launch, run: Pty) => void
  /** A harness wrote a session's mark there, so it shows that session (see `markCode`). */
  marked: (code: string) => void
  /** A full reset (ESC c) cleared the screen. */
  reset: () => void
  /** Keys that count as the person's, just before they are written (see `input`). */
  keys: (keys: string) => void
  /**
   * Who controls it changed, after the change. `letGo` says the controller let go of a
   * running terminal (its attachment ended, or its owner released it); not a terminal's
   * exit or restart, nor an attachment that failed `SLOW_CONSUMER`, which attaches again at
   * once. A listener may `take` for an attached owner in answer, as a hand-over does.
   */
  control: (letGo: boolean) => void
}

/**
 * A hosted terminal: a program in a pty, the headless screen it draws on, the events that
 * follow its screen, and who reads them. Draws, resizes, screen reads and attaches wait their
 * turn on one queue, so each sees everything queued before it.
 */
export type Terminal = {
  readonly controller: string | undefined
  /** How many attachments are live. */
  readonly attached: number
  /** The owners attached, the one that attached first first. */
  readonly owners: readonly string[]
  /** The current run's pty. */
  readonly pty: Pty
  /**
   * The ptys of earlier runs before a restart in which an agent ran, so what those agents left
   * in their scopes ends with the terminal too.
   */
  readonly earlier: readonly Pty[]
  /** The current run's screen; read it in `enqueue`, after the draws queued before. */
  readonly screen: Screen
  /** How the mouse is reported on the screen now. */
  mouse(): MouseEncoding
  /** Whether the current run's exit is queued or handled. */
  readonly exiting: boolean
  /** The current run's exit, once handled; null while it runs. */
  readonly exit: Exit | null
  /** Which run this is: 1 at the first, one more for each restart. */
  readonly run: number
  /** The screen's size: its run's spec's, then as each resize leaves it once drawn. */
  readonly size: { readonly cols: number; readonly rows: number }
  /** The current run's exit, once handled. */
  readonly exited: Promise<void>
  /**
   * Attaches `owner`: from the ring after `after` where it still holds it, else from a
   * snapshot; ended at once, after what it replays, once the terminal has exited. Throws
   * `ALREADY_ATTACHED`, `CONTROL_IN_USE`, `INVALID_CURSOR` or `SNAPSHOT_TOO_LARGE`. Call it
   * in `enqueue`, so the snapshot shows every draw queued before.
   */
  attach(
    owner: string,
    options: { after?: number | undefined; mode: "control" | "observe" },
  ): Attachment
  /** An attach given up before it attached: control `owner` held without an attachment goes. */
  forgo(owner: string): void
  /** Ends `owner`'s attachment and its control. */
  release(owner: string): void
  /**
   * Gives control to `owner`, which must be attached (else `CONFLICT`): whoever controlled
   * keeps its attachment, as an observer. Taking what `owner` controls changes nothing.
   */
  take(owner: string): void
  /** `owner` read up to `sequence`; an attachment already ended ignores it. */
  ack(owner: string, sequence: number): void
  /** `owner`'s live attachment, to tell whether it's still the same one. */
  attachment(owner: string): Attachment | undefined
  /** The screen's text, or what `read` takes of the screen, once the draws queued before it are on it. */
  readScreen(): Promise<ScreenText>
  readScreen<T>(read: (screen: Screen) => T): Promise<T>
  /**
   * Draws `text` on the screen behind the draws queued before it, as a transcript restored;
   * on Windows, up into the scrollback, leaving the screen to its program.
   */
  replay(text: string, separator?: string): Promise<void>
  /**
   * Draws `text` on the screen behind the draws queued before it, as the terminal's own
   * output: attached windows see it too, as they do not a replay. A function chooses the
   * text from the screen as it stands then, in the same step, or null to draw nothing;
   * `scrolled` says the platform is a Windows pseudoconsole, which takes the draw into the
   * scrollback as a replay does, for the cursor moves of a live screen are not its own.
   */
  print(text: string | ((screen: Screen, scrolled: boolean) => string | null)): Promise<void>
  /**
   * Resizes the pty now, and the screen once the draws queued before are on it. While a
   * hold is in force, the latest size from `owner` waits until it settles.
   */
  resize(cols: number, rows: number, owner?: string): void
  /** When a resize last changed the size, in epoch milliseconds; 0 before any. */
  readonly resizedAt: number
  /** What the terminal reports to its program now: the mouse and focus a TUI asked for. */
  reporting(): Reporting
  /**
   * The controller's keys: written now, or, while a hold is in force, the terminal's own
   * reports now and the keys once it releases. Keys that count as the person's are told to
   * `keys` listeners first.
   */
  input(data: string): void
  /** The holder's own writes, as a ring's paste or an answer's keys: never held. */
  type(data: string): void
  /**
   * Holds the person's input for at most `budget.inputMs`, and the resizes until the hold
   * settles or `budget.sizeMs` passes. Never in force with another, apart from one that only
   * waits on its resizes, which this one takes over. A hold on a terminal that doesn't run, or
   * that its host let go, writes nothing and isn't `holding`.
   */
  hold(budget: HoldBudget): InputHold
  on<K extends keyof Listeners>(event: K, listener: Listeners[K]): Disposable
  /** Ends every attachment and all control, as the host stops. */
  end(): void
  /** Lets go of the current run's screen and listeners. */
  dispose(): void
}

/** A terminal as its host holds it: its draw chain and its restart in place, which the host runs. */
export type HostedTerminal = Terminal & {
  /** Runs `work` once everything queued before it has, draws included. */
  enqueue<T>(work: () => T | Promise<T>): Promise<T>
  /**
   * A new run in place, in an `enqueue` step: `spec` starts, the earlier run's screen and
   * listeners go, attachments end, the ring starts over with a sequence number skipped, so
   * an earlier cursor gets a snapshot, and `controller` controls it. `swapped` runs last, in
   * the same step. Only once the earlier run's exit is handled; a spawn that fails throws
   * `SPAWN_FAILED`, leaving the earlier run as it was.
   */
  restart(spec: RunSpec, controller: string | undefined, swapped: () => void): void
  /** Its host let it go: no hold holds it any more. */
  gone(): void
}

type Retained = { readonly event: TerminalEvent; readonly bytes: number }

type Run = {
  readonly pty: Pty
  readonly screen: Screen
  readonly mouse: () => MouseEncoding
  readonly startedAt: number
  readonly exited: Promise<void>
  readonly resolveExit: () => void
  disposables: Disposable[]
}

type Read = { readonly run: Pty; readonly data: string }

export const createTerminal = (options: TerminalOptions): HostedTerminal => {
  const { eventBytes, limits } = options
  let sequence = 0
  let history: Retained[] = []
  let historyBytes = 0
  const subscribers = new Map<string, Subscription>()
  let controller = options.controller
  const listeners: { [K in keyof Listeners]: Set<Listeners[K]> } = {
    drawn: new Set(),
    exit: new Set(),
    exited: new Set(),
    resized: new Set(),
    title: new Set(),
    cwd: new Set(),
    launched: new Set(),
    marked: new Set(),
    reset: new Set(),
    keys: new Set(),
    control: new Set(),
  }
  const failed =
    options.failed ??
    ((error: unknown, event: keyof Listeners | "parse") =>
      console.error(
        event === "parse"
          ? "A terminal's screen could not parse its output:"
          : `A terminal's ${event} listener failed:`,
        error,
      ))
  // The events a listener of threw, each told once.
  const threw = new Set<keyof Listeners>()
  // A listener's throw would skip the rest, and the work it fired in: out of the screen's
  // emitters it ends the process, and in its parser it leaves the parse mid-sequence.
  const fire = <K extends keyof Listeners>(event: K, ...args: Parameters<Listeners[K]>) => {
    for (const listener of listeners[event])
      try {
        ;(listener as (...all: typeof args) => void)(...args)
      } catch (error) {
        if (threw.has(event)) continue
        threw.add(event)
        failed(error, event)
      }
  }

  let size = { cols: options.spec.cols, rows: options.spec.rows }
  let resizedAt = 0
  let runs = 1
  let gone = false
  // The hold in force: the person's keys it holds (null once released), whether they count
  // only once delivered, when its resizes may apply at the earliest (epoch milliseconds,
  // taken over by the next hold), and the latest size it holds, with the attachment it came
  // from.
  let held: {
    input: string[] | null
    deferred?: boolean
    notBefore?: number
    size: {
      cols: number
      rows: number
      owner: string
      attachment: Subscription | undefined
    } | null
  } | null = null
  let exit: Exit | null = null
  let exiting = false
  let chain = Promise.resolve()
  let pendingReads = 0
  let pendingOutput = 0
  // Output read for the draw queued last, and the run each came from, while that draw is
  // still the chain's last work and hasn't begun: later output joins it. Null once it began,
  // or once other work was queued after it, as a resize, which later output must not be
  // drawn ahead of.
  let unread: Read[] | null = null

  const enqueue = <T>(work: () => T | Promise<T>): Promise<T> => {
    // Output read from now on is drawn after this, in a draw of its own.
    unread = null
    const result = chain.then(work)
    chain = result.then(
      () => {},
      () => {},
    )
    return result
  }

  const emit = (emitted: Emitted) => {
    const event = { ...emitted, sequence: ++sequence } as TerminalEvent
    const bytes = eventBytes(event)
    history.push({ event, bytes })
    historyBytes += bytes
    while (historyBytes > limits.historyBytes) historyBytes -= history.shift()!.bytes
    for (const subscription of subscribers.values()) subscription.push(event)
  }

  // Output on the screen, told to attachments in events of at most `outputChars`.
  const emitOutput = (text: string) => {
    for (let start = 0; start < text.length;) {
      let end = Math.min(start + outputChars, text.length)
      const last = text.charCodeAt(end - 1)
      if (end < text.length && last >= 0xd800 && last <= 0xdbff) end -= 1
      emit({ type: "output", data: text.slice(start, end) })
      start = end
    }
  }

  const spawn = (spec: RunSpec): Run => {
    const screen = createScreen({
      cols: spec.cols,
      rows: spec.rows,
      scrollback: options.scrollback,
      onParseError: (error) => failed(error, "parse"),
    })
    const mouse = trackMouse(screen)
    let pty: Pty
    try {
      pty = spawnPty({ ...spec, ...options.pty })
    } catch {
      screen.dispose()
      throw new TerminalError("SPAWN_FAILED", "Could not start the configured shell.")
    }
    let resolveExit!: () => void
    const exited = new Promise<void>((resolve) => {
      resolveExit = resolve
    })
    return {
      pty,
      screen,
      mouse,
      startedAt: performance.now(),
      exited,
      resolveExit,
      disposables: [],
    }
  }

  let run = spawn(options.spec)
  // Earlier runs' ptys an agent ran in, for what those agents left to end with the terminal.
  const earlier: Pty[] = []
  const conpty = (options.pty?.platform ?? process.platform) === "win32"

  /**
   * Draws output on the screen in order, after what was queued before it: what arrives
   * while a draw waits joins one batch, drawn by the next. Each draw waits for the screen's
   * callback, a timer, about 15 ms on Windows: a TUI that redraws for every key of a paste,
   * as Codex does there, took over a second to show 100 characters drawn one chunk at a
   * time, though it had drawn them in 0.2 s. The program is paused only while a lot of its
   * output waits (`waitingChars`), and goes on once all of it is drawn, so a program can't
   * outrun its screen.
   */
  const output = (from: Pty, data: string) => {
    pendingOutput += data.length
    if (pendingOutput > waitingChars) from.pause()
    // The draw queued last takes this with it, while nothing was queued after it.
    if (unread) {
      unread.push({ run: from, data })
      return
    }
    const batch: Read[] = [{ run: from, data }]
    pendingReads += 1
    let drawn = 0
    void enqueue(async () => {
      if (unread === batch) unread = null
      drawn = batch.reduce((total, one) => total + one.data.length, 0)
      // Output an earlier run left queued belongs to a screen that is gone.
      const text = batch
        .filter((one) => one.run === run.pty)
        .map((one) => one.data)
        .join("")
      if (text === "") return
      await written(run.screen, text)
      fire("drawn")
      emitOutput(withoutMarks(text))
    }).finally(() => {
      pendingReads -= 1
      pendingOutput -= drawn
      // Each program of the batch that still runs, as a restart's shell may have been
      // paused in a batch the one before began.
      if (pendingReads === 0 && !exiting)
        for (const one of new Set(batch.map((each) => each.run))) if (one === run.pty) one.resume()
    })
    unread = batch
  }

  const exited = (current: Run, ended: PtyExit) => {
    if (exiting) return
    exiting = true
    const value = {
      ...ended,
      ranMs: Math.max(0, Math.round(performance.now() - current.startedAt)),
    }
    void enqueue(() => {
      exit = value
      fire("exit", value)
      emit({ type: "exited", exit: value })
      for (const subscription of subscribers.values()) subscription.finish()
      current.resolveExit()
      fire("exited")
    })
  }

  const listen = (current: Run) => {
    const { pty, screen } = current
    // Whether this run's shell said it took its startup command.
    let taken = false
    current.disposables = [
      pty.onData((data) => output(pty, data)),
      pty.onExit((ended) => exited(current, ended)),
      // Device-status queries are answered by the host's screen, even with no viewer.
      screen.onData((data) => {
        if (exiting) return
        // A mode report (DECRPM) is one ConPTY's input does not know: it drops the ESC and the
        // program reads `[?2027;0$y` as typed text (Antigravity's input box held it, so the
        // doorbell saw no box). No answer is better than a reply read as keys.
        if (conpty && modeReport.test(data)) return
        pty.write(data)
      }),
      screen.onTitleChange((title) => fire("title", title, pty)),
      // A shell's integration reports the directory at each prompt: OSC 7 from bash, zsh and
      // fish, OSC 9;9 from PowerShell and cmd. A directory on another machine, as from a
      // shell over SSH, is not this shell's prompt.
      screen.parser.registerOscHandler(7, (data) => {
        const cwd = osc7Directory(data)
        if (cwd !== undefined) fire("cwd", cwd, pty, taken)
        return true
      }),
      // A full reset (ESC c, as `reset` sends) clears the screen; the screen still handles
      // the reset itself.
      screen.parser.registerEscHandler({ final: "c" }, () => {
        fire("reset")
        return false
      }),
      screen.parser.registerOscHandler(9, (data) => {
        const cwd = osc9Directory(data)
        if (cwd === undefined) return false
        fire("cwd", cwd, pty, taken)
        return true
      }),
      // Taken whole, so the screen never acts on it, read or not.
      screen.parser.registerOscHandler(launchCode, (data) => {
        if (data === takenMark) taken = true
        const launch = launchOf(data)
        if (launch !== undefined) fire("launched", launch, pty)
        return true
      }),
      // Novadeck's own mark is taken whole; another program's 777 is left to the screen.
      screen.parser.registerOscHandler(markCode, (data) => {
        const code = markedCode(data)
        if (code === undefined) return false
        fire("marked", code)
        return true
      }),
    ]
  }

  const dispose = () => {
    for (const disposable of run.disposables) disposable.dispose()
    run.screen.dispose()
  }

  const eventOf = (data: string): Snapshot => ({
    type: "snapshot",
    sequence,
    data,
    cols: size.cols,
    rows: size.rows,
    exit,
  })

  // Recovery keeps the visible screen; older scrollback is bounded by the snapshot's size.
  const snapshot = (): Snapshot => {
    const data = serialize(run.screen, {
      fits: (candidate) => eventBytes(eventOf(candidate)) <= limits.snapshotBytes,
      mouse: run.mouse(),
    })
    if (data === undefined)
      throw new TerminalError(
        "SNAPSHOT_TOO_LARGE",
        "Visible terminal screen exceeds the configured snapshot allowance.",
      )
    return eventOf(data)
  }

  // Who controls changes: tells `control` listeners, unless it is the same.
  const control = (next: string | undefined, letGo = false) => {
    if (controller === next) return
    controller = next
    fire("control", letGo && live())
  }

  // An attachment the subscription ended itself, as one too slow: it attaches again.
  const detach = (owner: string, subscription: Subscription) => {
    if (subscribers.get(owner) !== subscription) return
    subscribers.delete(owner)
    if (controller === owner) control(undefined)
  }

  const cancelAll = () => {
    for (const subscription of subscribers.values()) subscription.cancel()
    subscribers.clear()
  }

  const reporting = (): Reporting => {
    const { modes } = run.screen
    return {
      mouse: mouseReporting(modes.mouseTrackingMode, run.mouse()),
      focus: modes.sendFocusMode,
    }
  }

  // Whether a hold still holds: the terminal runs, and its host keeps it.
  const live = () => !gone && !exiting && exit === null

  const applySize = (cols: number, rows: number) => {
    // Only a new size redraws the screen, as a window attaching again may ask for the same.
    if (cols !== size.cols || rows !== size.rows) resizedAt = Date.now()
    run.pty.resize(cols, rows)
    void enqueue(() => {
      run.screen.resize(cols, rows)
      size = { cols, rows }
      fire("resized", { cols, rows })
      emit({ type: "resized", cols, rows })
    })
  }

  const hold = (budget: HoldBudget): InputHold => {
    if (!live() || held?.input) return noHold
    const mine: NonNullable<typeof held> = {
      input: [],
      size: held?.size ?? null,
      ...(held?.notBefore !== undefined && { notBefore: held.notBefore }),
      ...(budget.deferred && { deferred: true }),
    }
    held = mine
    let lapse: ReturnType<typeof setTimeout> | undefined
    const release = () => {
      clearTimeout(inputCap)
      const { input } = mine
      if (held !== mine || !input) return
      mine.input = null
      if (input.length === 0 || !live()) return
      if (mine.deferred) fire("keys", input.join(""))
      run.pty.write(input.join(""))
    }
    const settle = () => {
      release()
      if (held !== mine) return
      // Taken over from a hold whose last key was pressed lately: the resizes keep waiting
      // until it has lapsed, as one landing as a turn starts crashed Codex.
      const wait = (mine.notBefore ?? 0) - Date.now()
      if (wait > 0) {
        clearTimeout(lapse)
        lapse = setTimeout(settle, wait)
        lapse.unref()
        return
      }
      finish()
    }
    const finish = () => {
      release()
      clearTimeout(sizeCap)
      clearTimeout(lapse)
      if (held !== mine) return
      held = null
      if (!live()) return
      // Only for the attachment still in control: one that took over meanwhile, or the same
      // window attached anew, was told the size in force and asks its own.
      const { size: waiting } = mine
      if (
        !waiting ||
        controller !== waiting.owner ||
        subscribers.get(waiting.owner) !== waiting.attachment
      )
        return
      try {
        applySize(waiting.cols, waiting.rows)
      } catch {
        // A program that exited meanwhile takes no size; its exit is handled in turn.
      }
    }
    // A ring or a prompt takes well under these; should it not, the person's keys, then
    // the window's sizes, go on.
    const inputCap = setTimeout(release, budget.inputMs)
    inputCap.unref()
    // Past the input's own cap, as an answer's hold needs, the resizes stay held too.
    const sizeCap = setTimeout(finish, budget.sizeMs)
    sizeCap.unref()
    return {
      release,
      settle,
      settleAfter: (ms) => {
        mine.notBefore = Date.now() + ms
        settle()
      },
      holding: () => held === mine && mine.input !== null && live(),
      discard: () => {
        if (mine.input) mine.input.length = 0
      },
    }
  }

  listen(run)

  return {
    get controller() {
      return controller
    },
    get attached() {
      return subscribers.size
    },
    get owners() {
      return [...subscribers.keys()]
    },
    get pty() {
      return run.pty
    },
    get earlier() {
      return earlier
    },
    get screen() {
      return run.screen
    },
    mouse: () => run.mouse(),
    get exiting() {
      return exiting
    },
    get exit() {
      return exit
    },
    get run() {
      return runs
    },
    get size() {
      return size
    },
    get exited() {
      return run.exited
    },
    attach: (owner, { after, mode }) => {
      if (subscribers.has(owner)) throw new TerminalError("ALREADY_ATTACHED")
      if (mode === "control" && controller !== undefined && controller !== owner)
        throw new TerminalError("CONTROL_IN_USE")
      if (after !== undefined && (!Number.isSafeInteger(after) || after < 0 || after > sequence))
        throw new TerminalError("INVALID_CURSOR")
      const subscription: Subscription = new Subscription(
        mode,
        limits.subscriberBytes,
        limits.ackWindowBytes,
        () => detach(owner, subscription),
        limits.snapshotBytes,
        eventBytes,
      )
      subscribers.set(owner, subscription)
      if (mode === "control") control(owner)
      else if (controller === owner) control(undefined)
      const first = history[0]?.event.sequence ?? sequence + 1
      const replayed =
        after !== undefined && after >= first - 1
          ? history.filter(({ event }) => event.sequence > after)
          : undefined
      // A replay past the attachment's own queue would fail it at once, as would every
      // resume from the same cursor: it takes a snapshot instead.
      const fits =
        replayed !== undefined &&
        replayed.reduce((total, { bytes }) => total + bytes, 0) <= limits.subscriberBytes
      try {
        if (fits) for (const { event } of replayed) subscription.push(event)
        else subscription.push(snapshot())
      } catch (error) {
        subscription.cancel()
        detach(owner, subscription)
        throw error
      }
      if (exit !== null) subscription.finish()
      return subscription
    },
    forgo: (owner) => {
      if (!subscribers.has(owner) && controller === owner) control(undefined, true)
    },
    release: (owner) => {
      subscribers.get(owner)?.cancel()
      subscribers.delete(owner)
      if (controller === owner) control(undefined, true)
    },
    take: (owner) => {
      if (!subscribers.has(owner)) throw new TerminalError("CONFLICT")
      // What the earlier controller's window asked for is not the new one's.
      if (held?.size && held.size.owner !== owner) held.size = null
      control(owner)
    },
    ack: (owner, acknowledged) => {
      if (!Number.isSafeInteger(acknowledged) || acknowledged < 0)
        throw new TerminalError("INVALID_CURSOR")
      subscribers.get(owner)?.ack(acknowledged)
    },
    attachment: (owner) => subscribers.get(owner),
    enqueue,
    resize: (cols, rows, owner) => {
      // While a ring or an answer holds the terminal, a resize would redraw the screen it
      // checks, or land as its turn starts: the latest waits for the hold to settle.
      if (held && owner !== undefined) {
        held.size = { cols, rows, owner, attachment: subscribers.get(owner) }
        return
      }
      applySize(cols, rows)
    },
    get resizedAt() {
      return resizedAt
    },
    reporting,
    input: (data) => {
      // While a hold is in force, the person's keys wait their turn; the terminal's own
      // reports never do.
      const holding = held?.input ? held : undefined
      if (holding?.input) {
        // An answer's hold drops the mouse's wheel and motion reports, never replaying them.
        const { reports, typed } = splitReports(data, reporting(), holding.deferred === true)
        if (reports) run.pty.write(reports)
        if (typed) {
          // An answer's hold may drop them: they count once they are delivered.
          if (!holding.deferred) fire("keys", typed)
          holding.input.push(typed)
        }
        return
      }
      fire("keys", data)
      // node-pty takes each write synchronously; no input is retried after an uncertain delivery.
      run.pty.write(data)
    },
    type: (data) => run.pty.write(data),
    readScreen: (<T>(read?: (screen: Screen) => T) =>
      enqueue(() => (read ? read(run.screen) : readScreen(run.screen)))) as Terminal["readScreen"],
    // A Windows pseudoconsole places its cursor at rows of a screen it takes as its own
    // from the top, so the transcript leaves the screen for the scrollback. The screen is
    // the one in force as the step runs, as a restart queued before swaps it.
    replay: (text, separator) => enqueue(() => replayOn(run.screen, text, separator, conpty)),
    print: (what) =>
      enqueue(async () => {
        const text = typeof what === "string" ? what : what(run.screen, conpty)
        if (!text) return
        if (conpty) {
          await replayOn(run.screen, text, undefined, conpty)
          // The host's screen took it into its scrollback; a window's own screen draws it plainly,
          // on a line under the prompt.
          emitOutput(`\r\n${text}`)
          return
        }
        await written(run.screen, text)
        fire("drawn")
        emitOutput(withoutMarks(text))
      }),
    gone: () => {
      gone = true
    },
    hold,
    restart: (spec, next, swapped) => {
      // A run still going would be orphaned, its exit heard by no one. Once its exit is
      // handled, no step of the earlier run is left to run after the swap.
      if (exit === null) throw new Error("Only an exited terminal restarts.")
      const started = spawn(spec)
      // Earlier attachments ended at the exit; any still draining are dropped.
      cancelAll()
      sequence += 1
      history = []
      historyBytes = 0
      control(next)
      // A fresh run's listeners that throw are told of again.
      threw.clear()
      dispose()
      if (run.pty.agentRan) {
        // What starts from now is no agent's of that run's: on macOS the next run's processes
        // name the same terminal, as its scope. Linux gives each run a scope of its own.
        if ((options.pty?.platform ?? process.platform) === "darwin") run.pty.agentEnded()
        earlier.push(run.pty)
      }
      run = started
      size = { cols: spec.cols, rows: spec.rows }
      runs += 1
      exit = null
      exiting = false
      held = null
      // The new run is heard even if its caller's part fails, so its exit still comes.
      try {
        swapped()
      } finally {
        listen(run)
      }
    },
    on: (event, listener) => {
      listeners[event].add(listener)
      return { dispose: () => listeners[event].delete(listener) }
    },
    end: () => {
      cancelAll()
      controller = undefined
    },
    dispose,
  }
}
