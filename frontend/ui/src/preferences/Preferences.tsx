import { MURMUR_NAME } from "@novadeck/core/addons/murmur"
import type { ForgeName } from "@novadeck/core/forges"
import type { AgentName } from "@novadeck/core/harnesses"
import type { MachineLinks, MachineListener, MachineTunnel } from "@novadeck/core/machine-links"
import type { Machines } from "@novadeck/core/machines"
import type { AgentMode, ThisPhone as ThisPhoneValue } from "@novadeck/core/port"
import type { ServerUpdates } from "@novadeck/core/server-update"
import {
  shellChoices,
  shellDescription,
  type TerminalShell,
  type TerminalShells,
} from "@novadeck/core/shells"
import type { NoticeSound } from "@novadeck/core/sounds"
import { viewModes } from "@novadeck/core/state"
import {
  appScales,
  defaultTerminalColumns,
  screenReaderPreferences,
  terminalColumnChoices,
  type PreferencesValue,
} from "@novadeck/core/types"
import { Checkbox } from "@novadeck/toolkit/Checkbox"
import { Dialog } from "@novadeck/toolkit/Dialog"
import { SegmentGroup } from "@novadeck/toolkit/SegmentGroup"
import { Select } from "@novadeck/toolkit/Select"
import { Switch } from "@novadeck/toolkit/Switch"
import { Tabs, TabList, Tab, TabPanel } from "@novadeck/toolkit/Tabs"
import { views } from "@novadeck/toolkit/views"
import {
  Accessibility,
  ALargeSmall,
  BellRing,
  ChevronRight,
  CircleCheck,
  CircleHelp,
  Coffee,
  FlaskConical,
  Network,
  GitBranch,
  GitMerge,
  History,
  Info,
  Ligature,
  MessagesSquare,
  Mic,
  Monitor,
  MonitorCog,
  Moon,
  Palette,
  PanelLeft,
  PawPrint,
  Scaling,
  ScrollText,
  Search,
  ShieldCheck,
  SquareTerminal,
  Sun,
  SunMoon,
  Tag,
  TextWrap,
  Timer,
  Type,
  Volume2,
  X,
  type LucideIcon,
} from "lucide-react"
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react"

import { shortcutGroups } from "../interaction/keymap"
import { currentPlatform } from "../interaction/shortcuts"
import { soundChoiceOf, soundInEffect, soundName, sounds } from "../sounds"
import { themes, type ThemeEntry, type ThemeId } from "../theme/themes"
import { agentsExplanation, type AgentSwitch } from "./agent-switches"
import { AgentModePicker } from "./AgentModePicker"
import { AgentSwitches } from "./AgentSwitches"
import { BrowsersList, DirectSignIn, ThisBrowser, useThisBrowser } from "./Browsers"
import { builtInFont, fontChoices, isBundled } from "./font-choices"
import { forgesExplanation, type ForgeRow } from "./forge-rows"
import { ForgeRows } from "./ForgeRows"
import { MachineAgentSwitches, machineAgentsNote, type MachineAgents } from "./MachineAgents"
import { MachineIcons } from "./MachineRoster"
import { LinkedMachines, ReloadToFollow } from "./MachinesPage"
import { murmurDescription } from "./murmur-addon"
import { MurmurAddon, type MurmurAddonValue } from "./MurmurAddon"
import { matchRows, rowsOf, type PreferenceRow } from "./preferences-search"
import { ThisServer } from "./ServerUpdate"
import {
  fallbackTab,
  preferencesTabs,
  settingRowClasses,
  settingsCardClasses,
  settingsStackClasses,
  versionText,
  volumeLevelOf,
  volumeLevels,
  type PreferencesTab,
} from "./settings"
import { TerminalSample } from "./SettingsSamples"
import { SizeStepper } from "./SizeStepper"
import { useThemeMonoFamily } from "./theme-font"
import { ThisComputer, useListener } from "./ThisComputer"
import { ThisPhone } from "./ThisPhone"
import { Tunnel, useTunnel } from "./Tunnel"
import { UninstallApp, type UninstallValue } from "./UninstallApp"
import { useInstalledFonts } from "./useInstalledFonts"
import { VoiceInput, type VoiceAddon } from "./VoiceInput"

const themeItems = themes.map(({ id, name }) => ({ label: name, value: id }))
// As the welcome dialog offers them.
const schemeItems = [
  { label: "System", value: "system", icon: <Monitor size={13} aria-hidden="true" /> },
  { label: "Light", value: "light", icon: <Sun size={13} aria-hidden="true" /> },
  { label: "Dark", value: "dark", icon: <Moon size={13} aria-hidden="true" /> },
] as const
// How long an idle agent runs before it is stopped, in minutes.
const idleChoices = [
  { label: "15 minutes", value: "15" },
  { label: "30 minutes", value: "30" },
  { label: "1 hour", value: "60" },
  { label: "4 hours", value: "240" },
]

// How agents show: in the chat, or as the terminal.
const agentPresentations = [
  { chatView: true, label: "Chat", icon: MessagesSquare },
  { chatView: false, label: "Terminal", icon: SquareTerminal },
] as const

const scaleItems = appScales.map((scale) => ({ label: `${scale}%`, value: String(scale) }))
// The terminals' widths, narrowest first, then as wide as the pane.
const columnItems = terminalColumnChoices.map((columns) => ({
  label: columns === "fill" ? "Fill the pane" : `${columns} columns`,
  value: String(columns),
}))

// Screen reader support's choices where the app can tell when one runs; elsewhere a switch.
// Plain words: the card's description says what they do.
const screenReaderChoices = [
  { label: "Automatic", value: "auto" },
  { label: "On", value: "on" },
  { label: "Off", value: "off" },
]

const screenReaderExplanation = (known: boolean): string =>
  "Lets your screen reader read the terminal you're in. Terminals draw a little slower while it's on." +
  (known ? " Automatic follows your system." : "")

// Section titles match the sidebar's panel titles.
const sectionTitleClasses = "settings-section-title m-0"
// A group inside a section, as Layout's two sets of choices.
const groupTitleClasses = "text-body font-medium"
const sectionDescriptionClasses = "settings-description m-0 mt-1.5 text-control leading-5"
const panelClasses =
  "preferences-panel col-start-1 row-start-1 flex min-w-0 flex-col gap-7 px-8 py-6 data-[state=open]:visible data-[state=open]:opacity-100 data-[state=closed]:invisible data-[state=closed]:pointer-events-none data-[state=closed]:opacity-0 max-[640px]:px-4 max-[640px]:py-5"

// A page's name in the menu, by its id.
const pageLabel = (id: string): string | undefined =>
  preferencesTabs.find((page) => page.id === id)?.label

// Every page in one scroll (`flowing`, on a phone or under 640px): each under its own title,
// one after another, the menu marking the one scrolled to.
const flowingPageClasses =
  "preferences-panel flex min-w-0 flex-col gap-7 px-8 pt-6 pb-8 max-[640px]:px-4 max-[640px]:pt-5"

// One page: a tab's panel, or, flowing, a section in the one scroll, titled, with what the
// page's heading says of it (`intro`) under its title. A page Preferences hides isn't there.
const Page = ({
  id,
  flowing,
  hidden = false,
  intro,
  children,
}: {
  readonly id: PreferencesTab
  readonly flowing: boolean
  readonly hidden?: boolean
  readonly intro?: ReactNode
  readonly children: ReactNode
}): React.JSX.Element | null => {
  if (!flowing)
    return (
      <TabPanel value={id} className={panelClasses}>
        {children}
      </TabPanel>
    )
  if (hidden) return null
  return (
    <section
      id={`preferences-section-${id}`}
      className={`preferences-page ${flowingPageClasses}`}
      data-page={id}
      aria-labelledby={`preferences-page-${id}`}
      tabIndex={-1}
    >
      <div>
        <h2 id={`preferences-page-${id}`} className="section-label m-0 text-control font-medium">
          {pageLabel(id)}
        </h2>
        {intro}
      </div>
      {children}
    </section>
  )
}

// What the Experimental page says of itself, under its title.
const experimentalIntro = "Features still being built."

// How far below the top of the scroll a page starts to count as the one being read, in pixels.
const readingLine = 48
// The page being read in the one scroll: the last whose top has passed the reading line, or
// the last page once the scroll can go no further, which may be too short to reach the line.
const pageInView = (scroller: HTMLElement): PreferencesTab | undefined => {
  const pages = [...scroller.querySelectorAll<HTMLElement>("[data-page]")]
  if (pages.length === 0) return undefined
  const bottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2
  const top = scroller.getBoundingClientRect().top + readingLine
  const read = bottom
    ? pages.at(-1)
    : (pages.findLast((page) => page.getBoundingClientRect().top <= top) ?? pages[0])
  return read?.dataset.page as PreferencesTab | undefined
}

// A setting search found: its row, on its page.
type Found = PreferenceRow<{ readonly page: string; readonly row: HTMLElement }>
// What takes focus in a row search jumps to: its control, its switch first, as a card that would
// show a choice beside its switch turns on and off by the switch; in a set of
// options, the chosen one, where the arrow keys move on from it; a number, its spin button, not
// the buttons around it.
const rowControls = '[role="switch"], [role="combobox"], [role="radio"], input, button'
const rowControl = (row: HTMLElement): HTMLElement | null =>
  row.querySelector<HTMLElement>('[role="switch"]') ??
  row.querySelector<HTMLElement>('[role="spinbutton"]') ??
  row.querySelector<HTMLElement>(
    'input[type="radio"]:checked, [role="radio"][aria-checked="true"]',
  ) ??
  row.querySelector<HTMLElement>(rowControls)
// Where a key types: `/` searches anywhere else.
const typingFields =
  'input:not([type="range"]):not([type="radio"]):not([type="checkbox"]):not([type="button"]), textarea, select, [contenteditable="true"]'
// How long a row search jumped to stays tinted, in milliseconds (settings.css's animation).
const foundFor = 1600

// One Experimental switch: the page its feature is on, and whether the switch stands on that
// page too (`onPage`), or only the feature it turns on does.
type ExperimentalToggle = {
  readonly id: string
  // Its mark on its card.
  readonly icon: LucideIcon
  readonly page: PreferencesTab
  readonly onPage: boolean
  readonly label: string
  readonly description: string
  readonly checked: boolean
  readonly onToggle: (on: boolean) => void
  readonly disabled: boolean
  readonly hidden?: boolean
}

// The window width at which the menu turns from a column into a row above the page (the
// `max-[640px]` classes below, narrower than 640px), where its arrow keys turn with it.
const narrowQuery = "(width < 640px)"
const subscribeNarrow = (changed: () => void): (() => void) => {
  if (typeof matchMedia !== "function") return () => {}
  const query = matchMedia(narrowQuery)
  query.addEventListener("change", changed)
  return () => query.removeEventListener("change", changed)
}
const isNarrow = (): boolean => typeof matchMedia === "function" && matchMedia(narrowQuery).matches
const useNarrow = (): boolean => useSyncExternalStore(subscribeNarrow, isNarrow, () => false)

// The tint each row search jumped to fades on, so a second jump to it starts afresh.
const fading = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>()
const tint = (row: HTMLElement): void => {
  clearTimeout(fading.get(row))
  delete row.dataset.found
  // A reflow between, so the animation plays again on a row that still had it.
  void row.offsetWidth
  row.dataset.found = ""
  fading.set(
    row,
    setTimeout(() => delete row.dataset.found, foundFor),
  )
}

// Every page shows, where nothing says otherwise.
const everyPage = (): boolean => true

// Marks what is still being built, beside its name or its section's title.
const ExperimentalBadge = (): React.JSX.Element => (
  <span className="badge settings-badge shrink-0 px-1.5 text-[10px] leading-4 font-normal">
    Experimental
  </span>
)

// Experimental switches, a row each, in a card of their own or, `bare`, in the card a page
// gives them. On their own page each is badged; on the Experimental page (`onGoTo`) each says
// the page it is on, and goes there. `scope` keeps the two pages' ids apart. Search finds a
// switch on its own page where it stands there too, and on the Experimental page where not.
const ExperimentalRows = ({
  toggles,
  scope = "",
  bare = false,
  onGoTo,
  shows = everyPage,
}: {
  readonly toggles: readonly ExperimentalToggle[]
  readonly scope?: string
  readonly bare?: boolean
  // Goes to a toggle's page, where `shows` says Preferences has it.
  readonly onGoTo?: ((page: PreferencesTab, id: string) => void) | undefined
  readonly shows?: (page: PreferencesTab) => boolean
}): React.JSX.Element | null => {
  if (toggles.length === 0) return null
  const rows = toggles.map(
    ({ id: name, icon, page, onPage, label, description, checked, onToggle, disabled }) => {
      // Only a switch that stands on two pages needs its ids kept apart.
      const id = onGoTo && !onPage ? name : `${scope}${name}`
      const twice = onGoTo !== undefined && onPage && shows(page)
      return (
        <div
          key={id}
          className={`preference-row ${settingRowClasses}`}
          {...(twice ? { "data-search-skip": "" } : {})}
        >
          <span className="flex min-w-0 items-center gap-3">
            <SettingTile icon={icon} />
            <span className="flex min-w-0 flex-col gap-1">
              <span className="flex flex-wrap items-center gap-2">
                <span id={`${id}-label`} className="settings-label">
                  {label}
                </span>
                {!onGoTo && <ExperimentalBadge />}
              </span>
              <span
                id={`${id}-description`}
                className="settings-description text-control leading-5"
              >
                {description}
              </span>
              {onGoTo && page !== "experimental" && shows(page) && (
                <button
                  type="button"
                  className="button link addon-action w-fit text-control"
                  onClick={() => onGoTo(page, onPage ? name : "")}
                >
                  On {pageLabel(page)}
                </button>
              )}
            </span>
          </span>
          <Switch
            checked={checked}
            onChange={onToggle}
            labelledBy={`${id}-label`}
            describedBy={`${id}-description`}
            disabled={disabled}
          />
        </div>
      )
    },
  )
  return bare ? <>{rows}</> : <div className={settingsStackClasses}>{rows}</div>
}

// The switch of an agent in the Agents section, or its Install where it isn't installed, where
// the page has it.
const agentSwitch = (agent: AgentName): HTMLElement | null =>
  document
    .getElementById(`agent-${agent}`)
    ?.closest("li")
    ?.querySelector<HTMLElement>("[role=switch], [data-agent-install]") ?? null

// A group of settings, titled where `title` is given; the title names the region unless a
// label is given, which a group the page's own title already names has in place of one.
const Section = ({
  title,
  badge,
  description,
  label,
  icon,
  children,
}: {
  title?: string
  badge?: ReactNode
  description?: ReactNode
  label?: string
  // A mark in a tile beside the title, as an addon's.
  icon?: ReactNode
  children: ReactNode
}): React.JSX.Element => {
  const id = title && `preferences-${title.toLowerCase().replaceAll(" ", "-")}`
  return (
    <section
      className="flex flex-col gap-2.5"
      {...(label || !id ? { "aria-label": label } : { "aria-labelledby": id })}
    >
      {(title || description) && (
        <header className="flex items-center gap-3 px-0.5">
          {icon && (
            <span
              className="choice-card-tile flex size-9 flex-none items-center justify-center"
              aria-hidden="true"
            >
              {icon}
            </span>
          )}
          <div className="min-w-0">
            {title && (
              // The badge stands beside the title, out of the name it gives the section.
              <div className="flex items-center gap-2">
                <h3 id={id} className={sectionTitleClasses}>
                  {title}
                </h3>
                {badge}
              </div>
            )}
            {description && <p className={sectionDescriptionClasses}>{description}</p>}
          </div>
        </header>
      )}
      {children}
    </section>
  )
}

// Keep the direct settings mounted so a Preferences search can still find and reveal them.
const DirectAccess = ({
  listener,
  machines,
}: {
  readonly listener: MachineListener | undefined
  readonly machines: Machines | undefined
}): React.JSX.Element | null => {
  const view = useListener(listener)
  const doors = useSyncExternalStore(
    machines?.browsers?.doors.subscribe ?? noStore.subscribe,
    machines?.browsers?.doors.getSnapshot ?? noStore.getSnapshot,
  )
  const setup = listener && view?.settable
  const signIn = doors && Object.values(doors).some((door) => "url" in door)
  if (!setup && !signIn) return null
  return (
    <details className="machine-advanced group">
      <summary className="flex cursor-pointer items-center gap-2 px-0.5">
        <ChevronRight className="settings-description group-open:rotate-90" size={16} aria-hidden />
        <span className="flex flex-col gap-1">
          <span className={sectionTitleClasses}>Advanced</span>
          <span className="settings-description text-control group-open:hidden">
            {setup && signIn
              ? "Direct access and browser sign-in"
              : setup
                ? "Direct access"
                : "Direct browser sign-in"}
          </span>
        </span>
      </summary>
      <div className={`${settingsStackClasses} mt-2.5`}>
        {setup && (
          <ThisComputer
            key={`${view.state} ${view.settings?.url ?? ""} ${view.settings?.port ?? ""}`}
            listener={listener}
            view={view}
          />
        )}
        {machines && signIn && <DirectSignIn machines={machines} />}
      </div>
    </details>
  )
}

// Preferences > Machines' first section on a server's own page: Novadeck on the server, and its
// update. Absent where the app's own runner is no server.
const ThisServerSection = ({
  updates,
}: {
  readonly updates: ServerUpdates
}): React.JSX.Element | null => {
  const here = useSyncExternalStore(updates.here.subscribe, updates.here.getSnapshot)
  if (!here) return null
  return (
    <Section title="This server">
      <ThisServer updates={updates} />
    </Section>
  )
}

// A store that never changes, for a backend with no tunnel, so the hooks keep their order.
const noStore = { subscribe: () => () => {}, getSnapshot: () => null }

// Preferences > Machines' tunnel: a phone reaching this computer from anywhere through a relay.
// Absent until read, and wherever the runner has no tunnel or this app isn't its owner. The note
// on the host shows where the app sets this computer's listener: a desktop app's own runner.
const ConnectDeviceSection = ({
  portalContainer,
  tunnel,
  listener,
}: {
  readonly tunnel: MachineTunnel
  readonly portalContainer: RefObject<HTMLElement | null>
  readonly listener: MachineListener | undefined
}): React.JSX.Element | null => {
  const view = useTunnel(tunnel)
  const listening = useListener(listener)
  if (view === null || view === "none") return null
  return (
    <Section title="Connect a device">
      <Tunnel
        portalContainer={portalContainer}
        tunnel={tunnel}
        view={view}
        host={listening?.settable === true}
      />
    </Section>
  )
}

// Preferences > Machines' browsers: the browser it is open in, where it is one, then signing in a
// browser and every browser signed in.
const BrowserSections = ({
  machines,
  tunnel,
}: {
  readonly machines: Machines
  readonly tunnel: MachineTunnel | undefined
}): React.JSX.Element => {
  const own = useThisBrowser(machines)
  // The tunnel's phones are among the browsers, by the origin they signed in from.
  const tunnelView = useSyncExternalStore(
    tunnel?.view.subscribe ?? noStore.subscribe,
    tunnel?.view.getSnapshot ?? noStore.getSnapshot,
  )
  const phoneOrigin = typeof tunnelView === "object" ? (tunnelView?.origin ?? null) : null
  return (
    <>
      {own && (
        <Section title="This browser">
          <ThisBrowser browser={own.browser} word={own.word} />
        </Section>
      )}
      <Section title="Signed-in devices">
        <BrowsersList machines={machines} phoneOrigin={phoneOrigin} />
      </Section>
    </>
  )
}

// Starts this window again (Preferences' `reload`).
const reloadWindow = (): void => window.location.reload()

// A setting's description, under its name.
const descriptionClasses = "settings-description text-control leading-5"

// A setting's mark, in the welcome dialog's tile.
const SettingTile = ({ icon: Icon }: { readonly icon: LucideIcon }): React.JSX.Element => (
  <span
    className="choice-card-tile flex size-[38px] flex-none items-center justify-center"
    aria-hidden="true"
  >
    <Icon size={20} strokeWidth={1.4} />
  </span>
)

// A setting's mark, name and what it does, beside its control.
const SettingText = ({
  id,
  icon,
  label,
  description,
  descriptionId,
}: {
  id: string
  icon?: LucideIcon
  label: string
  description?: string
  descriptionId?: string
}): React.JSX.Element => (
  <span className="flex min-w-0 items-center gap-3">
    {icon && <SettingTile icon={icon} />}
    <span className="flex min-w-0 flex-col gap-1">
      <span id={id} className="settings-label">
        {label}
      </span>
      {description && (
        <span id={descriptionId} className={descriptionClasses}>
          {description}
        </span>
      )}
    </span>
  </span>
)

// How many taps on the version show the Experimental switch while it's off, as Android's build
// number does for its developer options, and from how many left the row counts them down.
const revealTaps = 10
const revealCountdown = 5

// The About page's version. Where `onReveal` is given, the Experimental switch is hidden: tapping
// the version ten times shows it, counting the last taps down beside the label. The count starts
// over each time the tab opens.
const VersionRow = ({
  version,
  onReveal,
}: {
  version: string
  onReveal: (() => void) | undefined
}): React.JSX.Element => {
  const [taps, setTaps] = useState(0)
  const left = revealTaps - taps
  const tap = (): void => {
    if (!onReveal) return
    if (left <= 1) {
      setTaps(0)
      onReveal()
    } else setTaps(taps + 1)
  }
  return (
    // The row itself is the list, so it stands as a card of its own among the others.
    <dl className={`preference-row ${settingRowClasses} m-0`}>
      <dt className="m-0 flex min-w-0 items-center gap-3">
        <SettingTile icon={Info} />
        <span className="flex min-w-0 flex-col">
          <span className="settings-label">Version</span>
          <span
            role="status"
            className="settings-description text-control leading-5 not-empty:mt-1"
          >
            {onReveal && left <= revealCountdown
              ? `Tap ${left === 1 ? "once more" : `${left} more times`} to show Experimental`
              : ""}
          </span>
        </span>
      </dt>
      {/* A hidden gesture, as Android's: the switch it shows is no secret, only out of the
            way, so the version stays plain, selectable text. */}
      <dd className="m-0 select-text" onClick={tap}>
        {versionText(version)}
      </dd>
    </dl>
  )
}

// Brings the open tab into view once the dialog's content is there, and when the tab changes:
// on a phone the list scrolls, and the tab a URL names may be out of sight. The dialog mounts
// its content only once it opens, so this stands inside it, not in the dialog's own component.
const TabInView = ({
  tab,
  within,
}: {
  tab: string
  within: RefObject<HTMLDivElement | null>
}): null => {
  useEffect(() => {
    within.current
      ?.querySelector<HTMLElement>(`[role="tab"][id$="-${tab}"]`)
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" })
  }, [tab, within])
  return null
}

// The list's value for a wait; none for one the list lacks.
const idleChoice = (minutes: number): string => {
  const value = String(minutes)
  return idleChoices.some((choice) => choice.value === value) ? value : ""
}

export const Preferences = ({
  open,
  value,
  onChange,
  onClose,
  onExitComplete,
  tab,
  onTabChange,
  phone = false,
  focusAgent = null,
  onFocusedAgent,
  transcripts,
  hibernation,
  agentMode,
  shippingGate,
  computerUse,
  murmurSwitch,
  tourHelp,
  tour = false,
  worktrees,
  keepMain,
  terminalShell,
  forges,
  agents,
  voice,
  murmur,
  experimental,
  version,
  logs,
  uninstall,
  notices = false,
  screenReaderKnown = false,
  scalable = false,
  awake = false,
  systemSounds = false,
  hearSound,
  chat = false,
  machineLinks,
  serverUpdates,
  machines,
  thisPhone,
  reload = reloadWindow,
}: {
  open: boolean
  // The page to show; null for none named, which opens Agents where the backend has it, else
  // Appearance.
  tab: PreferencesTab | null
  // A page chosen, or, `replace`, scrolled to, which takes the address's place in history.
  onTabChange: (tab: PreferencesTab, replace?: boolean) => void
  // The phone's layout, where every page stands in one scroll, as in a window under 640px.
  phone?: boolean
  // An agent whose switch to bring into view and focus once the dialog is open, where the
  // person came from a row that needs it connected; `onFocusedAgent` says it was done.
  focusAgent?: AgentName | null
  onFocusedAgent?: () => void
  value: PreferencesValue
  onChange: (value: PreferencesValue) => void
  onClose: () => void
  onExitComplete?: () => void
  // Whether terminals' screens are kept to show again when they restore; absent where
  // the backend keeps none.
  transcripts?: {
    readonly enabled: boolean
    // False where nothing can keep them encrypted: the switch shows off and cannot change.
    readonly available: boolean
    readonly onChange: (enabled: boolean) => void
  }
  // After how many idle minutes an agent is stopped; absent where the backend stops none.
  // Stopping can't be turned off, only its wait changed.
  hibernation?: {
    readonly minutes: number
    readonly onChange: (minutes: number) => void
  }
  // How agents work with each other; absent where the backend has no such setting.
  agentMode?: {
    readonly mode: AgentMode
    readonly onChange: (mode: AgentMode) => void
  }
  // Whether the shipping gate is on, an Experimental feature the backend keeps; absent where it
  // has none.
  shippingGate?: {
    readonly enabled: boolean
    readonly onChange: (enabled: boolean) => void
  }
  computerUse?: {
    readonly enabled: boolean
    readonly onChange: (enabled: boolean) => void
  }
  // Whether Murmur shows and may run, an Experimental feature the backend keeps; absent where it
  // has no Murmur or no switch for it, as a runner from before it.
  murmurSwitch?: {
    readonly enabled: boolean
    readonly onChange: (enabled: boolean) => void
  }
  // Whether the footer's Help menu shows, an Experimental feature the backend keeps; absent where
  // it has none, as a runner from before it (revision 33).
  tourHelp?: {
    readonly enabled: boolean
    readonly onChange: (enabled: boolean) => void
  }
  // Whether the backend has a tour, which the Help menu offers from the footer.
  tour?: boolean
  // Whether agents get git worktrees, on unless the person turns it off; absent where the
  // backend has none.
  worktrees?: {
    readonly enabled: boolean
    readonly onChange: (enabled: boolean) => void
  }
  // Whether Novadeck keeps main current in the repositories of the open projects, on unless the
  // person turns it off, apart from the worktrees; absent where the backend has no such switch.
  keepMain?: {
    readonly enabled: boolean
    readonly onChange: (enabled: boolean) => void
  }
  // The shell new terminals start in, and the shells the backend can start them in; absent where
  // the backend has no such setting, as a runner before revision 44.
  terminalShell?: {
    readonly shell: TerminalShell
    readonly shells: TerminalShells
    readonly onChange: (shell: TerminalShell) => void
  }
  // The forges whose pull requests the Worktrees panel shows, every one on; absent where the
  // backend has none.
  forges?: {
    readonly list: readonly ForgeRow[]
    // Runs the installer of a forge's tool that isn't here; absent where none can run.
    readonly onInstall?: ((forge: ForgeName, command: string) => void) | undefined
    // The forges whose installer runs now.
    readonly installing?: ReadonlySet<ForgeName> | undefined
    // Runs a signed-out host's sign-in command in a terminal.
    readonly onSignIn?: ((forge: ForgeName, host: string, command: string) => void) | undefined
    // The hosts whose sign-in runs now, as `${forge}/${host}`.
    readonly signingIn?: ReadonlySet<string> | undefined
  }
  // Whether the page can show desktop notifications, as the desktop app can.
  notices?: boolean
  // Whether the app can tell when a screen reader runs, as the desktop app can: it offers
  // Automatic, which follows it, where a browser offers On and Off alone.
  screenReaderKnown?: boolean
  // Whether the app can scale its windows, as the desktop app can; a browser has its own zoom.
  scalable?: boolean
  // Whether the app can keep the computer awake while agents work, as the desktop app can.
  awake?: boolean
  // Whether the system's notifications play the sound themselves, at the system's alert
  // volume, as on macOS.
  systemSounds?: boolean
  // Plays the notice sound at a volume, for the person to hear what they set.
  hearSound?: (volume: number, sound?: NoticeSound) => void
  // Whether the backend reads agents' conversations, which the chat view shows.
  chat?: boolean
  // Agents whose sessions resume once connected; absent where the backend has none.
  agents?: {
    readonly list: readonly AgentSwitch[]
    readonly onChange: (agent: AgentSwitch["agent"], connected: boolean) => void
    // Runs the installer of an agent that isn't here; absent where none can run.
    readonly onInstall?: ((agent: AgentSwitch["agent"], command: string) => void) | undefined
    // The agents whose installer runs now.
    readonly installing?: ReadonlySet<AgentSwitch["agent"]> | undefined
    // With other machines followed, the page groups the agents by machine: this computer's
    // word, and each other machine's (MachineAgents). Absent, or none, for one group as ever.
    readonly here?: string | undefined
    readonly elsewhere?: readonly MachineAgents[] | undefined
  }
  // Voice input, as the backend has it; absent where it has none.
  voice?: VoiceAddon
  // Murmur, as the backend has it; absent where it has none.
  murmur?: MurmurAddonValue
  // Whether the desktop app follows experimental builds, which also shows the Experimental tab;
  // absent where it doesn't offer the choice. `on` is undefined until the app has said. While
  // off, the switch shows only once `revealed`, which tapping the version ten times asks for.
  experimental?: {
    readonly on: boolean | undefined
    readonly onChange: (on: boolean) => void
    readonly revealed: boolean
    readonly onReveal: () => void
  }
  // The desktop app's version; absent where the backend has none to give.
  version?: string
  // Opens the desktop app's logs folder; absent where the backend keeps no logs.
  logs?: () => void
  // Removing the desktop app; absent where the backend offers none, as for a portable copy.
  uninstall?: UninstallValue
  // The Machines page is available wherever the runner can link machines.
  machineLinks?: MachineLinks
  // Updating Novadeck servers: this app's own runner where it's one, and the linked ones; absent
  // where the backend can't.
  serverUpdates?: ServerUpdates
  // The machines this app follows, by how it reaches each; absent where it follows none.
  machines?: Machines
  // Starts this window again, as Machines turned on after it opened asks (the page's reload).
  reload?: () => void
  // The phone this page runs on, over the tunnel: About's "This phone", its own way out.
  thisPhone?: ThisPhoneValue
}): React.JSX.Element => {
  const dialog = useRef<HTMLDivElement>(null)
  const hasAgents = agents !== undefined
  const focused = useRef(onFocusedAgent)
  useEffect(() => {
    focused.current = onFocusedAgent
  }, [onFocusedAgent])
  useEffect(() => {
    if (!open || !focusAgent) return undefined
    if (!hasAgents) {
      focused.current?.()
      return undefined
    }
    // The dialog's content mounts, and the dialog takes focus for itself, a moment after it
    // opens: take it from there once the switch is on the page, and again while it settles.
    let frame = 0
    let tries = 0
    let held = 0
    const focusSwitch = (): void => {
      const found = agentSwitch(focusAgent)
      if (!found) {
        if (++tries < 30) frame = requestAnimationFrame(focusSwitch)
        else focused.current?.()
        return
      }
      if (document.activeElement !== found) {
        found.scrollIntoView?.({ block: "center" })
        found.focus()
        held = 0
      } else held += 1
      if (held < 3) frame = requestAnimationFrame(focusSwitch)
      else focused.current?.()
    }
    frame = requestAnimationFrame(focusSwitch)
    return () => cancelAnimationFrame(frame)
  }, [open, focusAgent, hasAgents])
  const panels = useRef<HTMLDivElement>(null)
  // The pages' scroll, held as state too: the dialog mounts it a moment after it opens.
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const panelsRef = useCallback((element: HTMLDivElement | null) => {
    panels.current = element
    setScroller(element)
  }, [])
  const narrow = useNarrow()
  const flowing = narrow || phone
  // The page a chosen tab, a search or a link scrolls to, held as the menu's mark until the person
  // scrolls themselves: the pages the scroll passes don't take the mark on the way, and a row
  // brought to the screen's middle, below its page's top, leaves the mark on its page.
  const heading = useRef<PreferencesTab | null>(null)
  const pageElement = (page: string): HTMLElement | null =>
    panels.current?.querySelector<HTMLElement>(
      flowing ? `[data-page="${page}"]` : `[role="tabpanel"][id$="content-${page}"]`,
    ) ?? null
  const holdPage = (page: PreferencesTab): void => {
    heading.current = page
  }
  const searchField = useRef<HTMLInputElement>(null)
  const [openSelect, setOpenSelect] = useState<string | null>(null)
  // What the person searches for, and the rows that match it, read from the pages as typed.
  const [query, setQuery] = useState("")
  const [found, setFound] = useState<readonly Found[]>([])
  // `scroll` false leaves the one scroll where it is, for a caller that brings a row into view.
  const changeTab = (next: string, scroll = true): void => {
    const chosen = preferencesTabs.find(({ id }) => id === next)
    if (!chosen) return
    setOpenSelect(null)
    if (!flowing) {
      onTabChange(chosen.id)
      if (panels.current) panels.current.scrollTop = 0
      return
    }
    onTabChange(chosen.id, true)
    holdPage(chosen.id)
    if (scroll) pageElement(chosen.id)?.scrollIntoView?.({ block: "start", behavior: "smooth" })
  }
  const search = (text: string): void => {
    setQuery(text)
    setFound(panels.current ? matchRows(text, rowsOf(panels.current, pageLabel)) : [])
  }
  // Opens the page a match is on and brings its row into view, tinted a moment, with its
  // control focused where it has one.
  const jump = ({ target }: Found): void => {
    // Focus waits in the field while the results go, so it never falls out of the dialog.
    searchField.current?.focus({ preventScroll: true })
    search("")
    changeTab(target.page, false)
    requestAnimationFrame(() => {
      const { row } = target
      const advanced = row.closest<HTMLDetailsElement>("details.machine-advanced")
      if (advanced) advanced.open = true
      row.scrollIntoView?.({ block: "center" })
      // A row with no control, as a shortcut's, leaves focus on its page.
      const control = rowControl(row) ?? row.closest<HTMLElement>('[role="tabpanel"], [data-page]')
      control?.focus({ preventScroll: true })
      tint(row)
    })
  }
  // Goes from the Experimental page to a switch's own page, focused on the switch where it stands
  // there (`id`), else on the page, so focus never stays on the page left behind.
  const goTo = (page: PreferencesTab, id: string): void => {
    // The page's tab holds focus while the pages turn.
    panels.current
      ?.closest('[role="dialog"]')
      ?.querySelector<HTMLElement>(`[role="tab"][data-value="${page}"]`)
      ?.focus({ preventScroll: true })
    changeTab(page, false)
    requestAnimationFrame(() => {
      const panel = pageElement(page)
      const row = id
        ? document.getElementById(`${id}-label`)?.closest<HTMLElement>(".settings-row")
        : null
      if (row) row.scrollIntoView?.({ block: "center" })
      else if (flowing) panel?.scrollIntoView?.({ block: "start" })
      const control = (row ? rowControl(row) : null) ?? panel
      control?.focus({ preventScroll: true })
      if (row) tint(row)
    })
  }
  // `/` searches, as in the app's lists, unless the person is typing. Escape takes a search away
  // first, before it closes Preferences (the dialog's onEscapeKeyDown).
  const searching = query.trim() !== ""
  const searchingNow = useRef(searching)
  useEffect(() => {
    searchingNow.current = searching
  }, [searching])
  // A setting changed while the results show can add or take away rows (Ring the bell's off
  // takes Volume away), so the results are read again as the pages change.
  useEffect(() => {
    const root = panels.current
    if (!searching || !root) return undefined
    const observer = new MutationObserver(() => {
      setFound(matchRows(query, rowsOf(root, pageLabel)))
    })
    observer.observe(root, { childList: true, subtree: true, characterData: true })
    return () => observer.disconnect()
  }, [searching, query])
  useEffect(() => {
    if (!open) return undefined
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target instanceof HTMLElement ? event.target : null
      if (target?.closest(typingFields)) return
      event.preventDefault()
      searchField.current?.focus()
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [open])
  // The Addons are voice input and murmur; a backend with neither, as the website's demo,
  // has no page for them, though a URL can still name it.
  const hasAddons = voice !== undefined || murmur !== undefined
  // About is the app itself: its version, updates, logs and removal; a backend with none of
  // them has no page for it.
  const hasAbout =
    version !== undefined || experimental !== undefined || !!logs || !!uninstall || !!thisPhone
  // The Experimental page, and every Experimental row on the other pages, are there only while
  // its switch is on.
  const hasExperimental = experimental?.on === true
  // The switch itself shows while on, and while off once revealed in this run.
  const showExperimentalSwitch =
    experimental !== undefined && (hasExperimental || experimental.revealed)
  // The mode picker shows wherever the backend has the setting.
  const showAgentMode = agentMode !== undefined
  // Agents holds the agents, how they run, their pull requests and their Experimental features;
  // a backend with none of them, as the website's demo, has no page for it. Shipping gate stands
  // there whenever Experimental is on, offered or not, as it always stood in the Experimental list.
  const hasAgentExperiments = hasExperimental
  // The forges' rows say how the Worktrees panel reads pull requests, so they go with it.
  const showForges = forges !== undefined && worktrees?.enabled !== false
  const runningSettings = hibernation !== undefined || awake || computerUse !== undefined
  const agentsRunning = showAgentMode || runningSettings
  const hasAgentsTab =
    hasAgents ||
    agentsRunning ||
    worktrees !== undefined ||
    keepMain !== undefined ||
    showForges ||
    hasAgentExperiments
  const hidden = (id: PreferencesTab): boolean =>
    (id === "agents" && !hasAgentsTab) ||
    (id === "addons" && !hasAddons) ||
    (id === "about" && !hasAbout) ||
    (id === "experimental" && !hasExperimental) ||
    (id === "machines" && !machineLinks)
  // Where no page is named, Agents opens where there is one, else Appearance.
  const shown =
    tab === null ? (hasAgentsTab ? "agents" : fallbackTab) : hidden(tab) ? fallbackTab : tab
  // Whether a page's controls are on screen to open: its tab's, or every page in the one scroll.
  const onPage = (page: PreferencesTab): boolean => flowing || shown === page
  const visiblePool = open && value.machines && onPage("machines") ? machineLinks?.pool : undefined
  useEffect(() => visiblePool?.follow?.(), [visiblePool])
  // The menu marks the page being read as the one scroll moves, and the address follows it.
  const markedRef = useRef(shown)
  const tabChange = useRef(onTabChange)
  useEffect(() => {
    markedRef.current = shown
    tabChange.current = onTabChange
  })
  useEffect(() => {
    if (!open || !flowing || !scroller) return undefined
    const settle = (): void => {
      if (heading.current) return
      const read = pageInView(scroller)
      if (read && read !== markedRef.current) tabChange.current(read, true)
    }
    // The person's own scroll lets go of the page a tab or a link scrolled to: a finger, a wheel,
    // the scrollbar or a key.
    const letGo = (): void => {
      heading.current = null
    }
    const own = ["touchstart", "wheel", "pointerdown", "keydown"] as const
    scroller.addEventListener("scroll", settle, { passive: true })
    for (const kind of own) scroller.addEventListener(kind, letGo, { passive: true })
    return () => {
      scroller.removeEventListener("scroll", settle)
      for (const kind of own) scroller.removeEventListener(kind, letGo)
    }
  }, [open, flowing, scroller])
  // Opened on a page, or turned into one scroll on it, the scroll starts at that page.
  const startedOn = useRef<string | null>(null)
  useEffect(() => {
    if (!open || !flowing) {
      startedOn.current = null
      return undefined
    }
    if (startedOn.current !== null) return undefined
    const frame = requestAnimationFrame(() => {
      startedOn.current = markedRef.current
      const page = pageElement(markedRef.current)
      if (!page || page === panels.current?.querySelector("[data-page]")) return
      holdPage(markedRef.current)
      page.scrollIntoView?.({ block: "start" })
    })
    return () => cancelAnimationFrame(frame)
  })
  const { fonts: installed } = useInstalledFonts(open && onPage("terminal"))
  const themeFamily = useThemeMonoFamily()
  const terminalFonts = fontChoices(installed, value.fontFamily ?? "", themeFamily)
  // Terminals join ligatures only in the bundled font, which they draw where it is the default
  // (the standard themes) or the choice.
  const terminalFamily =
    terminalFonts.value === builtInFont ? themeFamily || "JetBrains Mono" : terminalFonts.value
  const terminalLigatures = isBundled(terminalFamily)
  const shellItems = terminalShell ? shellChoices(terminalShell.shells, terminalShell.shell) : []
  // Every Experimental switch, each with the page its feature is on. `onPage` rows also stand on
  // that page, badged; the others' page shows what they turn on (Murmur), and
  // the Experimental page lists them all.
  const experimentalToggles: readonly ExperimentalToggle[] = [
    {
      id: "shipping-gate",
      icon: ShieldCheck,
      page: "agents",
      onPage: true,
      label: "Shipping gate",
      description: shippingGate
        ? "Agents need your OK to push to a branch that isn't theirs, land into another branch, open a pull request or merge. To give it, say so in their terminal, or press Allow on the card in the chat or the Inbox. Without it, they're stopped and told to ask. It covers Claude Code, Codex, Antigravity, OpenCode and Pi agents started after you turn it on. Antigravity and OpenCode skip it when told to skip all permissions, and Antigravity in Windows' cmd asks in its own permission dialog instead."
        : "Not available here.",
      checked: shippingGate?.enabled ?? false,
      onToggle: (enabled: boolean) => shippingGate?.onChange(enabled),
      disabled: !shippingGate,
    },
    {
      id: "tour-help",
      icon: CircleHelp,
      page: "about",
      onPage: true,
      label: "Help menu",
      description:
        "Adds a Help menu to the footer, where you can take the tour any time: a team of Nova agents builds a small game.",
      checked: tourHelp?.enabled ?? false,
      onToggle: (enabled: boolean) => tourHelp?.onChange(enabled),
      disabled: !tourHelp,
      // Only where the runner has the switch (revision 33) and a tour to offer.
      hidden: !tourHelp || !tour,
    },
    {
      id: "murmur",
      icon: Tag,
      page: "addons",
      onPage: false,
      label: MURMUR_NAME,
      description: `A small model on this computer's graphics names your terminals, in place of the agents' own titles. This adds ${MURMUR_NAME} to the Addons page, where you install it. Off: you can't install it. One already installed stays in Addons and keeps naming your terminals until you uninstall it.`,
      checked: murmurSwitch?.enabled ?? false,
      onToggle: (enabled: boolean) => murmurSwitch?.onChange(enabled),
      disabled: !murmurSwitch,
      // Only where the backend has Murmur and a runner with its switch (revision 20).
      hidden: !murmurSwitch,
    },
  ]
  const toggles = experimentalToggles.filter((toggle) => !toggle.hidden)
  // A page's own Experimental rows, while Experimental is on.
  const pageToggles = (page: PreferencesTab, ids?: readonly string[]): ExperimentalToggle[] =>
    hasExperimental
      ? toggles.filter(
          (toggle) => toggle.page === page && toggle.onPage && (!ids || ids.includes(toggle.id)),
        )
      : []
  const lastView = value.enabledViews.length === 1
  const { appearance } = value
  const theme: ThemeEntry<ThemeId> =
    themes.find((entry) => entry.id === appearance.theme) ?? themes[0]
  // A theme drawn in one scheme leaves nothing to choose.
  const onlyScheme = theme.schemes.length === 1 ? theme.schemes[0] : undefined
  // The first sound is the theme's own, which the choice follows; the rest override it.
  const soundItems = [
    { label: `Theme's bell (${soundName(theme.sound)})`, value: "theme" },
    ...sounds.map(({ id, name }) => ({ label: name, value: id })),
  ]
  const { soundChoice } = value
  // The shipping gate goes with the worktrees and pull requests it guards.
  const gitToggles = pageToggles("agents", ["shipping-gate"])
  const agentsGit =
    worktrees !== undefined || keepMain !== undefined || showForges || gitToggles.length > 0
  const pageTitle = pageLabel(shown) ?? ""
  const closeButton = (
    <button
      className={`icon-button shrink-0 ${flowing ? "mr-2 size-11" : "-mt-1 -mr-2 size-8"}`}
      aria-label="Close preferences"
      onClick={onClose}
    >
      <X size={flowing ? 20 : 16} />
    </button>
  )
  return (
    <Dialog
      open={open}
      onOpenChange={(expanded) => {
        if (!expanded) {
          setOpenSelect(null)
          onClose()
        }
      }}
      onExitComplete={() => {
        setOpenSelect(null)
        setQuery("")
        setFound([])
        onExitComplete?.()
      }}
      contentRef={dialog}
      label="Preferences"
      // It opens on the open page's tab, where the arrow keys move between pages and `/` searches.
      initialFocusEl={() =>
        dialog.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ?? null
      }
      onEscapeKeyDown={(event) => {
        if (!searchingNow.current) return
        event.preventDefault()
        search("")
      }}
      backdropClassName="overlay fixed inset-0 z-50"
      positionerClassName="fixed inset-0 z-50 flex items-center justify-center"
      // A card over the workspace; on a phone, and in a window under 640px, the whole screen.
      className="modal preferences-dialog flex h-[min(800px,calc(100dvh-64px))] w-[min(1080px,calc(100vw-64px))] flex-col overflow-clip max-[640px]:h-dvh max-[640px]:w-screen in-data-[layout=phone]:h-dvh in-data-[layout=phone]:w-screen"
    >
      <Tabs
        value={shown}
        onValueChange={changeTab}
        orientation={narrow ? "horizontal" : "vertical"}
        className="grid min-h-0 flex-1 grid-cols-[232px_minmax(0,1fr)] max-[640px]:flex max-[640px]:flex-col"
      >
        <TabInView tab={shown} within={dialog} />
        <div className="preferences-nav flex min-h-0 flex-col gap-3 pt-5 max-[640px]:gap-2 max-[640px]:pt-4">
          {/* Stacked, the close button stands by the dialog's title, at the screen's top. */}
          <div className="flex items-center justify-between gap-4">
            <h2
              id="preferences-title"
              className="modal-title m-0 px-5 text-title font-medium max-[640px]:px-4"
            >
              Preferences
            </h2>
            {flowing && closeButton}
          </div>
          <label className="field preferences-search mx-3 flex min-h-8 items-center gap-2 px-2.5 text-control">
            <Search aria-hidden="true" size={14} className="settings-description shrink-0" />
            <input
              ref={searchField}
              type="search"
              className="min-w-0 flex-1"
              placeholder="Search"
              aria-label="Search preferences"
              value={query}
              onChange={(event) => search(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && found[0]) {
                  event.preventDefault()
                  jump(found[0])
                }
              }}
            />
            {!query && (
              <kbd aria-hidden="true" className="h-5 min-w-5 pt-0.5 text-caption leading-none">
                /
              </kbd>
            )}
          </label>
          {query.trim() && (
            <div
              className="preferences-results flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3 pb-3"
              role="group"
              aria-label="Search results"
            >
              {found.length === 0 ? (
                <p
                  className="settings-description m-0 px-2 py-1.5 text-control leading-5"
                  role="status"
                >
                  Nothing matches “{query.trim()}”.
                </p>
              ) : (
                found.map((match) => (
                  <button
                    key={`${match.target.page}\n${match.section}\n${match.label}`}
                    type="button"
                    className="tab preferences-result flex min-h-11 flex-col items-start justify-center px-2 py-1 text-left text-body"
                    onClick={() => jump(match)}
                  >
                    <span>{match.label}</span>
                    <span className="settings-description text-caption leading-4">
                      {match.section && match.section !== match.label
                        ? `${match.page} · ${match.section}`
                        : match.page}
                    </span>
                  </button>
                ))
              )}
            </div>
          )}
          <div
            className="flex min-h-0 flex-1 flex-col max-[640px]:flex-none"
            hidden={query.trim() !== ""}
          >
            <TabList
              // A menu down the dialog's side: the open page's mark stands on the divider, as the
              // tab bar's line stood under it. On a phone it turns into a row that scrolls.
              // It pads out by the focus ring, which its scrolling would clip.
              className="preferences-tabs flex min-h-0 flex-1 flex-col overflow-y-auto pt-1 pr-1 pb-3 pl-3 [scrollbar-width:none] max-[640px]:flex-row max-[640px]:gap-4 max-[640px]:overflow-x-auto max-[640px]:px-4 max-[640px]:pb-2"
              label="Preference sections"
              indicatorClassName="right-0 h-(--height) w-0.5 max-[640px]:right-auto max-[640px]:bottom-0 max-[640px]:h-0.5 max-[640px]:w-(--width)"
            >
              {preferencesTabs
                .filter(({ id }) => !hidden(id))
                .map(({ id, label }) => (
                  <Tab
                    key={id}
                    value={id}
                    // In the one scroll, each tab controls its page there.
                    {...(flowing ? { controls: `preferences-section-${id}` } : {})}
                    className={`relative flex min-h-9 shrink-0 items-center px-2 text-left text-body ${id === "about" ? "mt-auto max-[640px]:mt-0" : ""}`}
                  >
                    {label}
                  </Tab>
                ))}
            </TabList>
          </div>
        </div>
        <div className="preferences-main flex min-h-0 min-w-0 flex-col max-[640px]:flex-1">
          {/* In the one scroll, each page carries its own title. */}
          {!flowing && (
            <div className="modal-header preferences-heading flex shrink-0 items-start justify-between gap-4 px-8 pt-5 pb-4">
              <div className="min-w-0">
                <h2 className="m-0 text-title font-medium">{pageTitle}</h2>
                {shown === "experimental" && (
                  <p className={sectionDescriptionClasses}>{experimentalIntro}</p>
                )}
              </div>
              {closeButton}
            </div>
          )}
          <div
            ref={panelsRef}
            className={`preferences-panels min-h-0 flex-1 overflow-y-auto ${flowing ? "flex flex-col" : "grid"}`}
          >
            <Page id="agents" flowing={flowing} hidden={hidden("agents")}>
              {agents && (
                <Section
                  title={
                    agents.elsewhere?.length
                      ? `Agents on ${agents.here ?? "this computer"}`
                      : "Connected agents"
                  }
                  {...(agents ? { description: agentsExplanation } : {})}
                >
                  <AgentSwitches
                    agents={agents.list}
                    onChange={agents.onChange}
                    onInstall={agents.onInstall}
                    installing={agents.installing}
                  />
                </Section>
              )}
              {agents?.elsewhere?.map((machine) => (
                <Section
                  key={machine.id}
                  title={`Agents on ${machine.word}`}
                  description={machineAgentsNote(machine)}
                >
                  <MachineAgentSwitches machine={machine} />
                </Section>
              ))}
              {agentsRunning && (
                <Section title="Running">
                  {showAgentMode && (
                    <AgentModePicker mode={agentMode.mode} onChange={agentMode.onChange} />
                  )}
                  {runningSettings && (
                    <div className={settingsStackClasses}>
                      {hibernation && (
                        // Always on: only the wait is a choice.
                        <Select
                          className={`preference-row ${settingRowClasses} [&_[data-part=trigger]]:w-32`}
                          label="Stop idle agents"
                          icon={<SettingTile icon={Timer} />}
                          labelClassName="settings-label"
                          description="An agent with nothing to do stops after this long. A message wakes it."
                          descriptionClassName={descriptionClasses}
                          items={idleChoices}
                          // A saved wait the list doesn't have shows as it is, without being chosen.
                          value={idleChoice(hibernation.minutes)}
                          placeholder={`${hibernation.minutes} minutes`}
                          onValueChange={(choice) => hibernation.onChange(Number(choice))}
                          open={open && onPage("agents") && openSelect === "idle-agents"}
                          onOpenChange={(expanded) =>
                            setOpenSelect(expanded ? "idle-agents" : null)
                          }
                          portalContainer={dialog}
                        />
                      )}
                      {awake && (
                        <div className={`preference-row ${settingRowClasses}`}>
                          <SettingText
                            id="awake-label"
                            icon={Coffee}
                            label="Keep awake while agents work"
                            description="This computer doesn't go to sleep on its own while an agent works, so long tasks finish while you're away. Staying awake uses more battery. The screen still turns off and locks, and closing a laptop's lid still puts it to sleep. On Linux, this works on GNOME. The coffee cup in the footer sets how long it stays awake."
                            descriptionId="awake-description"
                          />
                          <Switch
                            checked={value.stayAwake}
                            // The cup's choice goes with the switch: back on, it starts with none.
                            onChange={(stayAwake) =>
                              onChange({ ...value, stayAwake, stayAwakeFor: null })
                            }
                            labelledBy="awake-label"
                            describedBy="awake-description"
                          />
                        </div>
                      )}
                      {computerUse && (
                        <div className={`preference-row ${settingRowClasses}`}>
                          <SettingText
                            id="computer-use-label"
                            icon={MonitorCog}
                            label="Computer use"
                            description="Each agent needs your OK for its session. If you say yes, screenshots of your whole screen go to its model provider. Private messages and notifications in view go with them. The agent can use your mouse and keyboard in any app. Press Stop to take back control."
                            descriptionId="computer-use-description"
                          />
                          <Switch
                            checked={computerUse.enabled}
                            onChange={computerUse.onChange}
                            labelledBy="computer-use-label"
                            describedBy="computer-use-description"
                          />
                        </div>
                      )}
                    </div>
                  )}
                </Section>
              )}
              {agentsGit && (
                // Where agents' work goes: their worktrees, what they may push, and the pull
                // requests the Worktrees panel reads.
                <Section title="Worktrees and pull requests">
                  {(worktrees || keepMain || gitToggles.length > 0) && (
                    <div className={settingsStackClasses}>
                      {/* On for everyone: a way out for whoever keeps worktrees with a tool of
                          their own. */}
                      {worktrees && (
                        <div className={`preference-row ${settingRowClasses}`}>
                          <SettingText
                            id="agent-worktrees-label"
                            icon={GitBranch}
                            label="Agent worktrees"
                            description="Each agent gets a git worktree of its own, shown in the Worktrees panel and cleaned up once merged. Turn this off only if another tool manages your worktrees. Agents then work in your checkout."
                            descriptionId="agent-worktrees-description"
                          />
                          <Switch
                            checked={worktrees.enabled}
                            onChange={worktrees.onChange}
                            labelledBy="agent-worktrees-label"
                            describedBy="agent-worktrees-description"
                          />
                        </div>
                      )}
                      {/* Apart from the worktrees: each works with the other off. */}
                      {keepMain && (
                        <div className={`preference-row ${settingRowClasses}`}>
                          <SettingText
                            id="keep-main-label"
                            icon={GitMerge}
                            label="Keep main current"
                            description="After each fetch, Novadeck moves main up to origin's main when nothing of yours is in the way. Turn this off to move it yourself. The Files panel then shows how far main is behind origin's main, with the command that moves it."
                            descriptionId="keep-main-description"
                          />
                          <Switch
                            checked={keepMain.enabled}
                            onChange={keepMain.onChange}
                            labelledBy="keep-main-label"
                            describedBy="keep-main-description"
                          />
                        </div>
                      )}
                      <ExperimentalRows toggles={gitToggles} bare />
                    </div>
                  )}
                  {showForges && (
                    <>
                      <p className={`px-0.5 ${sectionDescriptionClasses}`}>{forgesExplanation}</p>
                      <ForgeRows
                        forges={forges.list}
                        onInstall={forges.onInstall}
                        installing={forges.installing}
                        onSignIn={forges.onSignIn}
                        signingIn={forges.signingIn}
                      />
                    </>
                  )}
                </Section>
              )}
            </Page>
            <Page id="appearance" flowing={flowing} hidden={hidden("appearance")}>
              <Section title="Theme">
                <div className={settingsStackClasses}>
                  <Select
                    className={`preference-row ${settingRowClasses} [&_[data-part=trigger]]:w-52`}
                    label="Theme"
                    icon={<SettingTile icon={Palette} />}
                    labelClassName="settings-label"
                    items={themeItems}
                    // A saved theme the app doesn't have shows as the one drawn, Coolant,
                    // without being chosen, so picking Coolant saves it.
                    value={theme.id === appearance.theme ? theme.id : ""}
                    placeholder={theme.name}
                    onValueChange={(id) => {
                      const chosen = themes.find((entry) => entry.id === id)
                      if (chosen)
                        onChange({ ...value, appearance: { ...appearance, theme: chosen.id } })
                    }}
                    open={open && onPage("appearance") && openSelect === "theme"}
                    onOpenChange={(expanded) => setOpenSelect(expanded ? "theme" : null)}
                    portalContainer={dialog}
                  />
                  {/* A disabled fieldset disables the segment group inside it. */}
                  <fieldset
                    className={`preference-row ${settingRowClasses} m-0 min-w-0`}
                    aria-labelledby="theme-scheme-label"
                    aria-describedby="theme-scheme-description"
                    disabled={onlyScheme !== undefined}
                  >
                    <SettingText
                      id="theme-scheme-label"
                      icon={SunMoon}
                      label="Mode"
                      description={
                        onlyScheme
                          ? `${theme.name} comes only in ${onlyScheme}.`
                          : "Follow the system, or stay light or dark."
                      }
                      descriptionId="theme-scheme-description"
                    />
                    {/* Remounted when the theme's schemes change, so it shows the forced mode,
                        and the saved one again, as its checked inputs would not follow. */}
                    <SegmentGroup
                      key={onlyScheme ?? "free"}
                      label="Mode"
                      items={[...schemeItems]}
                      value={onlyScheme ?? appearance.scheme}
                      onValueChange={(next) => {
                        const scheme = schemeItems.find((item) => item.value === next)?.value
                        if (scheme) onChange({ ...value, appearance: { ...appearance, scheme } })
                      }}
                      className="flex shrink-0 gap-1"
                      itemClassName="flex h-7 min-w-14 items-center justify-center gap-1.5 px-2.5 text-control data-disabled:cursor-not-allowed"
                      indicatorClassName="absolute"
                    />
                  </fieldset>
                </div>
              </Section>
              <Section title="Layout">
                <fieldset
                  className="view-preferences settings-fieldset m-0 flex min-w-0 flex-col p-0"
                  aria-describedby="view-modes-description"
                >
                  <legend className="w-full p-0 px-0.5">
                    <span className={`block ${groupTitleClasses}`}>View modes</span>
                  </legend>
                  <p
                    id="view-modes-description"
                    className={`mt-1.5 px-0.5 ${sectionDescriptionClasses}`}
                  >
                    The layouts you switch between in the header. Keep at least one. With only one,
                    the header shows no switch.
                  </p>
                  <div className="view-preference-options mt-2.5 grid grid-cols-3 gap-2 max-[360px]:gap-1.5">
                    {viewModes.map((mode) => {
                      const { label, icon: Icon } = views[mode]
                      const checked = value.enabledViews.includes(mode)
                      const locked = checked && lastView
                      return (
                        <label
                          key={mode}
                          className={`choice-card relative flex min-h-[76px] min-w-0 flex-col justify-between gap-3 p-3 text-body ${locked ? "cursor-not-allowed" : "cursor-pointer"}`}
                          data-state={checked ? "checked" : "unchecked"}
                          data-disabled={locked || undefined}
                        >
                          <Icon
                            aria-hidden="true"
                            className="shrink-0"
                            size={16}
                            strokeWidth={1.5}
                          />
                          <span>{label}</span>
                          <Checkbox
                            className="absolute top-2.5 right-2.5"
                            checked={checked}
                            disabled={locked}
                            onChange={() =>
                              onChange({
                                ...value,
                                enabledViews: viewModes.filter((item) =>
                                  item === mode ? !checked : value.enabledViews.includes(item),
                                ),
                              })
                            }
                          />
                        </label>
                      )
                    })}
                  </div>
                </fieldset>
                {/* Only where the backend reads agents' conversations. */}
                {chat && (
                  <fieldset
                    className="agent-chat-preferences settings-fieldset m-0 mt-2.5 flex min-w-0 flex-col p-0"
                    aria-describedby="agent-chat-description"
                  >
                    <legend className="w-full p-0 px-0.5">
                      <span className={`block ${groupTitleClasses}`}>Show agents as</span>
                    </legend>
                    <p
                      id="agent-chat-description"
                      className={`mt-1.5 px-0.5 ${sectionDescriptionClasses}`}
                    >
                      Agent Chat: read and reply to agents in a chat instead of their terminal. When
                      the chat can't handle something, answer in the terminal.
                    </p>
                    <div className="mt-2.5 grid grid-cols-3 gap-2 max-[360px]:gap-1.5">
                      {agentPresentations.map(({ chatView, label, icon: Icon }) => {
                        const checked = value.chatView === chatView
                        return (
                          <label
                            key={label}
                            className="choice-card solid relative flex min-h-[76px] min-w-0 cursor-pointer flex-col justify-between gap-3 p-3 text-body"
                            data-state={checked ? "checked" : "unchecked"}
                          >
                            <Icon
                              aria-hidden="true"
                              className="shrink-0"
                              size={16}
                              strokeWidth={1.5}
                            />
                            <span>{label}</span>
                            {/* The checkbox's box, round (the toggle recipe), with a dot in place of its check. */}
                            <span className="checkbox absolute top-2.5 right-2.5 flex size-4 shrink-0 items-center justify-center">
                              <input
                                type="radio"
                                name="agent-presentation"
                                className="checkbox-input absolute inset-0 m-0 size-full cursor-pointer"
                                checked={checked}
                                onChange={() => onChange({ ...value, chatView })}
                              />
                              <span
                                aria-hidden="true"
                                className="checkbox-dot pointer-events-none relative"
                              />
                            </span>
                          </label>
                        )
                      })}
                    </div>
                  </fieldset>
                )}
                <div className={`mt-2.5 ${settingsStackClasses}`}>
                  <div className={`preference-row ${settingRowClasses}`}>
                    <SettingText
                      id="agent-avatars-label"
                      icon={PawPrint}
                      label="Agent avatars"
                      description="Each terminal's critter from Messages shows in its tab and window header, in place of its program's icon."
                      descriptionId="agent-avatars-description"
                    />
                    <Switch
                      checked={value.agentAvatars}
                      onChange={(agentAvatars) => onChange({ ...value, agentAvatars })}
                      labelledBy="agent-avatars-label"
                      describedBy="agent-avatars-description"
                    />
                  </div>
                </div>
                {pageToggles("appearance").length > 0 && (
                  <div className="mt-2.5">
                    <ExperimentalRows toggles={pageToggles("appearance")} />
                  </div>
                )}
              </Section>
              {scalable && (
                <Section title="Size">
                  <div className={settingsStackClasses}>
                    <Select
                      className={`preference-row ${settingRowClasses} [&_[data-part=trigger]]:w-36`}
                      label="Scale"
                      icon={<SettingTile icon={Scaling} />}
                      labelClassName="settings-label"
                      description="Makes all of Novadeck bigger or smaller. Terminal text has its own size, on the Terminal page."
                      descriptionClassName={descriptionClasses}
                      items={scaleItems}
                      value={String(value.appScale)}
                      onValueChange={(next) => {
                        const appScale = appScales.find((scale) => String(scale) === next)
                        if (appScale) onChange({ ...value, appScale })
                      }}
                      open={open && onPage("appearance") && openSelect === "scale"}
                      onOpenChange={(expanded) => setOpenSelect(expanded ? "scale" : null)}
                      portalContainer={dialog}
                    />
                  </div>
                </Section>
              )}
            </Page>
            <Page id="terminal" flowing={flowing} hidden={hidden("terminal")}>
              <Section title="Text">
                {/* What the cards under it change, as they change it. */}
                <TerminalSample
                  family={terminalFamily}
                  font={
                    terminalFonts.items.find((item) => item.value === terminalFonts.value)?.label ??
                    terminalFamily
                  }
                  size={value.fontSize}
                  ligatures={value.ligatures && terminalLigatures}
                />
                <div className={settingsStackClasses}>
                  <div className={`preference-row ${settingRowClasses}`}>
                    <SettingText id="font-size-label" icon={ALargeSmall} label="Text size" />
                    <SizeStepper
                      labelledBy="font-size-label"
                      value={value.fontSize}
                      onChange={(fontSize) => onChange({ ...value, fontSize })}
                    />
                  </div>
                  <Select
                    className={`preference-row ${settingRowClasses} [&_[data-part=trigger]]:w-52`}
                    label="Terminal font"
                    icon={<SettingTile icon={Type} />}
                    labelClassName="settings-label"
                    items={terminalFonts.items}
                    value={terminalFonts.value}
                    onValueChange={(choice) =>
                      onChange({ ...value, fontFamily: choice === builtInFont ? "" : choice })
                    }
                    open={open && onPage("terminal") && openSelect === "terminal-font"}
                    onOpenChange={(expanded) => setOpenSelect(expanded ? "terminal-font" : null)}
                    portalContainer={dialog}
                  />
                  <Select
                    className={`preference-row ${settingRowClasses} [&_[data-part=trigger]]:w-36`}
                    label="Line width"
                    icon={<SettingTile icon={TextWrap} />}
                    labelClassName="settings-label"
                    description="Terminal lines stop at this width, however wide the pane. Wider fits more of a table or diff, narrower is easier to read."
                    descriptionClassName={descriptionClasses}
                    items={columnItems}
                    value={String(value.terminalWidth ?? defaultTerminalColumns)}
                    onValueChange={(next) => {
                      const terminalWidth = terminalColumnChoices.find(
                        (columns) => String(columns) === next,
                      )
                      if (terminalWidth) onChange({ ...value, terminalWidth })
                    }}
                    open={open && onPage("terminal") && openSelect === "terminal-columns"}
                    onOpenChange={(expanded) => setOpenSelect(expanded ? "terminal-columns" : null)}
                    portalContainer={dialog}
                  />
                  <div className={`preference-row ${settingRowClasses}`}>
                    <SettingText
                      id="ligatures-label"
                      icon={Ligature}
                      label="Ligatures"
                      description={
                        terminalLigatures
                          ? "Pairs like => and != show as one symbol, in terminals and code."
                          : "Pairs like => and != show as one symbol in code. Terminals join them only in the built-in JetBrains Mono."
                      }
                      descriptionId="ligatures-description"
                    />
                    <Switch
                      checked={value.ligatures}
                      onChange={(ligatures) => onChange({ ...value, ligatures })}
                      labelledBy="ligatures-label"
                      describedBy="ligatures-description"
                    />
                  </div>
                </div>
              </Section>
              {(terminalShell || transcripts) && (
                <Section title="Shell">
                  <div className={settingsStackClasses}>
                    {terminalShell && (
                      <Select
                        className={`preference-row ${settingRowClasses} [&_[data-part=trigger]]:w-52`}
                        label="Shell for new terminals"
                        icon={<SettingTile icon={SquareTerminal} />}
                        labelClassName="settings-label"
                        description={shellDescription(terminalShell.shells, terminalShell.shell)}
                        descriptionClassName={descriptionClasses}
                        items={shellItems}
                        value={terminalShell.shell}
                        onValueChange={(choice) => {
                          const picked = shellItems.find((item) => item.value === choice)
                          if (picked) terminalShell.onChange(picked.value)
                        }}
                        open={open && onPage("terminal") && openSelect === "terminal-shell"}
                        onOpenChange={(expanded) =>
                          setOpenSelect(expanded ? "terminal-shell" : null)
                        }
                        portalContainer={dialog}
                      />
                    )}
                    {transcripts && (
                      <div className={`preference-row ${settingRowClasses}`}>
                        <SettingText
                          id="transcripts-label"
                          icon={History}
                          label="Keep recent output"
                          description={
                            transcripts.available
                              ? "Terminals show their recent output again after Novadeck restarts. It's saved encrypted on this computer."
                              : "Not available on this computer. Output is saved only encrypted, and Novadeck has no safe place for the key here."
                          }
                          descriptionId="transcripts-description"
                        />
                        <Switch
                          checked={transcripts.available && transcripts.enabled}
                          onChange={transcripts.onChange}
                          labelledBy="transcripts-label"
                          describedBy="transcripts-description"
                          disabled={!transcripts.available}
                        />
                      </div>
                    )}
                  </div>
                </Section>
              )}
              <Section title="Accessibility">
                <div className={settingsStackClasses}>
                  {/* A group named and described by its words, so the choices are read with them. */}
                  <fieldset
                    className={`preference-row ${settingRowClasses} m-0 min-w-0`}
                    aria-labelledby="screen-reader-label"
                    aria-describedby="screen-reader-description"
                  >
                    <SettingText
                      id="screen-reader-label"
                      icon={Accessibility}
                      label="Screen reader support"
                      description={screenReaderExplanation(screenReaderKnown)}
                      descriptionId="screen-reader-description"
                    />
                    {/* Three states where the app can tell when a screen reader runs; on or off
                        where it can't, which keeps the text, as Automatic does there. */}
                    {screenReaderKnown ? (
                      <SegmentGroup
                        label="Screen reader support"
                        items={screenReaderChoices}
                        value={value.screenReader}
                        onValueChange={(choice) =>
                          onChange({
                            ...value,
                            screenReader:
                              screenReaderPreferences.find((each) => each === choice) ??
                              value.screenReader,
                          })
                        }
                        className="flex shrink-0 gap-1"
                        itemClassName="flex h-7 min-w-14 items-center justify-center px-2.5 text-control"
                        indicatorClassName="absolute"
                      />
                    ) : (
                      <Switch
                        checked={value.screenReader !== "off"}
                        onChange={(on) => onChange({ ...value, screenReader: on ? "on" : "off" })}
                        labelledBy="screen-reader-label"
                        describedBy="screen-reader-description"
                      />
                    )}
                  </fieldset>
                </div>
              </Section>
            </Page>
            <Page id="notifications" flowing={flowing} hidden={hidden("notifications")}>
              <Section title="Notify me">
                <div className={settingsStackClasses}>
                  <div className={`preference-row ${settingRowClasses}`}>
                    <SettingText
                      id="notify-needs-label"
                      icon={BellRing}
                      label="When an agent needs you"
                      description={
                        notices
                          ? "A question, an approval, or trouble that stopped it. You get a toast while you're in Novadeck, or a desktop notification while Novadeck is in the background. A notification opens the Inbox."
                          : "A question, an approval, or trouble that stopped it. You get a toast in the corner."
                      }
                      descriptionId="notify-needs-description"
                    />
                    <Switch
                      checked={value.notifyNeeds}
                      onChange={(notifyNeeds) => onChange({ ...value, notifyNeeds })}
                      labelledBy="notify-needs-label"
                      describedBy="notify-needs-description"
                    />
                  </div>
                  {/* A phone has no room beside a tab: its toast always opens the Inbox. */}
                  {!phone && (
                    <div className={`preference-row ${settingRowClasses}`}>
                      <SettingText
                        id="toast-beside-label"
                        icon={PanelLeft}
                        label="Open toasts beside their tab"
                        description="Clicking a toast takes you to its terminal and opens it beside its tab. Off, it opens in the Inbox and you stay where you are."
                        descriptionId="toast-beside-description"
                      />
                      <Switch
                        checked={value.toastBeside !== false}
                        onChange={(toastBeside) => onChange({ ...value, toastBeside })}
                        labelledBy="toast-beside-label"
                        describedBy="toast-beside-description"
                        disabled={!value.notifyNeeds}
                      />
                    </div>
                  )}
                  <div className={`preference-row ${settingRowClasses}`}>
                    <SettingText
                      id="notify-finished-label"
                      icon={CircleCheck}
                      label="When an agent is done"
                      description={
                        notices
                          ? "It reported its task done, or a turn failed. You get a desktop notification while Novadeck is in the background."
                          : "Only in the desktop app."
                      }
                      descriptionId="notify-finished-description"
                    />
                    <Switch
                      checked={value.notifyFinished}
                      onChange={(notifyFinished) => onChange({ ...value, notifyFinished })}
                      labelledBy="notify-finished-label"
                      describedBy="notify-finished-description"
                      disabled={!notices}
                    />
                  </div>
                </div>
              </Section>
              {notices && (
                <Section title="Sound">
                  <div className={settingsCardClasses}>
                    <div className={`preference-row ${settingRowClasses}`}>
                      <SettingText
                        id="sound-label"
                        icon={Volume2}
                        label="Ring the bell"
                        description="When an agent needs you or is done. Silent during Do Not Disturb, if your system tells Novadeck it's on."
                        descriptionId="sound-description"
                      />
                      <Switch
                        checked={value.sound}
                        onChange={(sound) => onChange({ ...value, sound })}
                        labelledBy="sound-label"
                        describedBy="sound-description"
                      />
                    </div>
                    {/* What it rings with and how loud matter only while it rings. */}
                    {value.sound && (
                      <>
                        <Select
                          className={`preference-row ${settingRowClasses} [&_[data-part=trigger]]:w-52`}
                          label="Bell"
                          items={soundItems}
                          value={soundChoice}
                          onValueChange={(next) => {
                            const chosen = { ...value, soundChoice: soundChoiceOf(next) }
                            onChange(chosen)
                            // Picking a sound plays it, as the system's own sound settings do.
                            hearSound?.(value.soundVolume, soundInEffect(chosen))
                          }}
                          open={open && onPage("notifications") && openSelect === "sound"}
                          onOpenChange={(expanded) => setOpenSelect(expanded ? "sound" : null)}
                          portalContainer={dialog}
                        />
                        <div className={`preference-row ${settingRowClasses}`}>
                          {systemSounds ? (
                            <SettingText
                              id="sound-volume-label"
                              label="Volume"
                              description="For the bell inside Novadeck. Desktop notifications play at the system's alert volume."
                              descriptionId="sound-volume-description"
                            />
                          ) : (
                            <span id="sound-volume-label">Volume</span>
                          )}
                          {/* Picking a level plays the bell at it, so it is heard as it is set;
                              the level already chosen plays again, and takes its own volume
                              where one saved before the levels stood near it. */}
                          <span
                            className="flex shrink-0"
                            onClick={(event) => {
                              // The segment's own click, read before it passes to its radio,
                              // which checks itself first and comes here as a second click.
                              if (!(event.target instanceof Element)) return
                              if (event.target instanceof HTMLInputElement) return
                              // The chosen segment holds the checked radio; its own data-state
                              // is its tooltip's.
                              const segment = event.target.closest(".segment")
                              if (!segment?.querySelector("input:checked")) return
                              const level = volumeLevelOf(value.soundVolume)
                              if (level.volume !== value.soundVolume)
                                onChange({ ...value, soundVolume: level.volume })
                              hearSound?.(level.volume)
                            }}
                          >
                            <SegmentGroup
                              label="Volume"
                              {...(systemSounds ? { describedBy: "sound-volume-description" } : {})}
                              items={volumeLevels}
                              value={volumeLevelOf(value.soundVolume).value}
                              onValueChange={(next) => {
                                const level = volumeLevels.find((each) => each.value === next)
                                if (!level) return
                                onChange({ ...value, soundVolume: level.volume })
                                hearSound?.(level.volume)
                              }}
                              className="flex shrink-0 gap-1"
                              itemClassName="flex h-7 min-w-14 items-center justify-center px-2.5 text-control"
                              indicatorClassName="absolute"
                            />
                          </span>
                        </div>
                      </>
                    )}
                  </div>
                </Section>
              )}
            </Page>
            {hasAddons && (
              <Page id="addons" flowing={flowing} hidden={hidden("addons")}>
                <Section
                  title="Voice input"
                  icon={<Mic size={16} strokeWidth={1.5} />}
                  description="Speak your prompts. Speech becomes text on this computer and never leaves it."
                >
                  <VoiceInput
                    voice={voice}
                    open={open && tab === "addons"}
                    portalContainer={dialog}
                  />
                </Section>
                {/* Not while Murmur's Experimental switch is off, nor where the backend has none. */}
                {murmur && (
                  <Section
                    title={MURMUR_NAME}
                    icon={<Tag size={16} strokeWidth={1.5} />}
                    {...(hasExperimental ? { badge: <ExperimentalBadge /> } : {})}
                    description={murmurDescription}
                  >
                    <MurmurAddon murmur={murmur} installable={murmurSwitch?.enabled ?? true} />
                  </Section>
                )}
              </Page>
            )}
            {machineLinks && (
              <Page id="machines" flowing={flowing}>
                <div className={settingsCardClasses}>
                  <div className={`preference-row ${settingRowClasses}`}>
                    <SettingText
                      id="machines-label"
                      icon={Network}
                      label="Use Machines"
                      description="Link computers to see their projects and terminals together. Pair a phone or browser to work from there."
                      descriptionId="machines-description"
                    />
                    <Switch
                      checked={value.machines === true}
                      onChange={(enabled) => onChange({ ...value, machines: enabled })}
                      labelledBy="machines-label"
                      describedBy="machines-description"
                    />
                  </div>
                </div>
                {value.machines && (
                  <MachineIcons links={machineLinks} servers={serverUpdates}>
                    {serverUpdates && <ThisServerSection updates={serverUpdates} />}
                    {machines?.follow === undefined && (
                      <Section title="This window">
                        <ReloadToFollow reload={reload} />
                      </Section>
                    )}
                    {machineLinks.tunnel && (
                      <ConnectDeviceSection
                        portalContainer={dialog}
                        tunnel={machineLinks.tunnel}
                        listener={machineLinks.listener}
                      />
                    )}
                    <Section title="Linked machines">
                      <LinkedMachines
                        links={machineLinks}
                        {...(machines && { machines })}
                        {...(serverUpdates && { servers: serverUpdates })}
                      />
                    </Section>
                    {machines?.browsers && (
                      <BrowserSections machines={machines} tunnel={machineLinks.tunnel} />
                    )}
                    <DirectAccess machines={machines} listener={machineLinks.listener} />
                  </MachineIcons>
                )}
              </Page>
            )}
            <Page id="shortcuts" flowing={flowing} hidden={hidden("shortcuts")}>
              {shortcutGroups(currentPlatform()).map(({ title, description, items }) => (
                <Section
                  key={title}
                  title={title}
                  description={description}
                  label={`${title} shortcuts`}
                >
                  <dl className={`shortcut-list m-0 ${settingsCardClasses}`}>
                    {items.map(({ label, display }) => (
                      <div
                        key={label}
                        className="settings-row flex min-h-10.5 items-center justify-between gap-4 px-4 py-2 text-body"
                      >
                        <dt className="m-0 min-w-0">{label}</dt>
                        <dd className="m-0 flex shrink-0 gap-1">
                          {display.map((key) => (
                            <kbd
                              key={key}
                              className="h-5.5 min-w-5.5 pt-0.5 text-caption leading-none"
                            >
                              {key}
                            </kbd>
                          ))}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </Section>
              ))}
            </Page>
            {hasAbout && (
              <Page id="about" flowing={flowing} hidden={hidden("about")}>
                {(version || (experimental && showExperimentalSwitch)) && (
                  // The app itself: its version, and the builds it follows.
                  <Section title="Version and updates">
                    <div className={settingsStackClasses}>
                      {version && (
                        <VersionRow
                          version={version}
                          onReveal={showExperimentalSwitch ? undefined : experimental?.onReveal}
                        />
                      )}
                      {experimental && showExperimentalSwitch && (
                        <div className={`preference-row ${settingRowClasses}`}>
                          <SettingText
                            id="experimental-label"
                            icon={FlaskConical}
                            label="Experimental builds"
                            description="You get each release as soon as it's out, before it's promoted to stable. Features still being built show on the Experimental page. Turn it off and you keep this version until the next stable one."
                            descriptionId="experimental-description"
                          />
                          <Switch
                            checked={experimental.on === true}
                            onChange={experimental.onChange}
                            labelledBy="experimental-label"
                            describedBy="experimental-description"
                            disabled={experimental.on === undefined}
                          />
                        </div>
                      )}
                    </div>
                  </Section>
                )}
                {(logs || pageToggles("about").length > 0) && (
                  <Section title="Help">
                    <div className={settingsStackClasses}>
                      <ExperimentalRows toggles={pageToggles("about")} bare />
                      {logs && (
                        <div className={`preference-row ${settingRowClasses}`}>
                          <SettingText
                            id="about-logs"
                            icon={ScrollText}
                            label="Logs"
                            description="Novadeck's own logs, never your terminal output. Attach them to a bug report."
                            descriptionId="about-logs-description"
                          />
                          <button
                            type="button"
                            className="button min-h-8 shrink-0 px-3 text-control"
                            aria-describedby="about-logs-description"
                            onClick={logs}
                          >
                            Open logs folder
                          </button>
                        </div>
                      )}
                    </div>
                  </Section>
                )}
                {thisPhone && (
                  <Section title="This phone">
                    <ThisPhone phone={thisPhone} />
                  </Section>
                )}
                {uninstall && (
                  <Section title="Remove">
                    <UninstallApp uninstall={uninstall} />
                  </Section>
                )}
              </Page>
            )}
            {hasExperimental && (
              <Page
                id="experimental"
                flowing={flowing}
                intro={<p className={sectionDescriptionClasses}>{experimentalIntro}</p>}
              >
                <ExperimentalRows
                  toggles={toggles}
                  scope="index-"
                  onGoTo={goTo}
                  shows={(page) => !hidden(page)}
                />
              </Page>
            )}
          </div>
        </div>
      </Tabs>
    </Dialog>
  )
}
