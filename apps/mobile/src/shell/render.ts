import type { Computer } from "../computers/plugin"
import { addNoteText, blockedText, copy, listNoteText, stateLabel } from "./copy"
import { shown, type State } from "./state"

// The three screens as DOM, drawn again whole on each change: they are a few elements each.
// Every string goes in as text, never as markup.

export type Platform = "android" | "ios" | "web"

/** What the person can do, which shell.ts carries out. */
export type Actions = {
  readonly open: (id: string) => void
  readonly edit: (id: string) => void
  readonly add: () => void
  readonly back: () => void
  readonly scan: () => void
  readonly paste: () => void
  readonly openInBrowser: () => void
  readonly rename: (id: string, name: string) => void
  readonly askRemove: () => void
  readonly keep: () => void
  readonly remove: (id: string) => void
}

/** Marks the element the system's Paste button is drawn over (iOS). */
export const pasteSlot = "data-paste-slot"

type Attributes = {
  readonly class?: string
  readonly type?: string
  readonly value?: string
  readonly disabled?: boolean
  readonly label?: string
  readonly role?: string
  readonly name?: string
  readonly maxlength?: number
  readonly marker?: string
  readonly on?: () => void
}

const element = <Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  attributes: Attributes = {},
  ...children: readonly (Node | string | undefined)[]
): HTMLElementTagNameMap[Tag] => {
  const made = document.createElement(tag)
  if (attributes.class) made.className = attributes.class
  if (attributes.type) made.setAttribute("type", attributes.type)
  if (attributes.value !== undefined) made.setAttribute("value", attributes.value)
  if (attributes.disabled) made.setAttribute("disabled", "")
  if (attributes.label) made.setAttribute("aria-label", attributes.label)
  if (attributes.role) made.setAttribute("role", attributes.role)
  if (attributes.name) made.setAttribute("name", attributes.name)
  if (attributes.maxlength) made.setAttribute("maxlength", String(attributes.maxlength))
  if (attributes.marker) made.setAttribute(attributes.marker, "")
  if (attributes.on) made.addEventListener("click", attributes.on)
  made.append(...children.filter((child) => child !== undefined))
  return made
}

const button = (
  label: string,
  on: () => void,
  look: "strong" | "plain" | "danger" = "plain",
  disabled = false,
): HTMLButtonElement =>
  element("button", { class: `button ${look}`, type: "button", on, disabled }, label)

const note = (text: string): HTMLElement => element("p", { class: "note", role: "status" }, text)

/** A computer's host, which is what tells two computers with one name apart. */
export const hostOf = (origin: string): string => {
  try {
    return new URL(origin).host
  } catch {
    return origin
  }
}

/** The longest name a computer takes. */
export const longestName = 60

const row = (computer: Computer, blocked: boolean, actions: Actions): HTMLElement => {
  const label = stateLabel[computer.state]
  return element(
    "li",
    { class: "row" },
    element(
      "button",
      {
        class: "row-open",
        type: "button",
        disabled: blocked,
        on: () => actions.open(computer.id),
      },
      element("span", { class: "row-name" }, computer.name),
      element("span", { class: "row-host" }, hostOf(computer.origin)),
      label ? element("span", { class: "row-state" }, label) : undefined,
    ),
    element(
      "button",
      {
        class: "row-edit",
        type: "button",
        label: copy.edit(computer.name),
        on: () => actions.edit(computer.id),
      },
      "⋯",
    ),
  )
}

const computers = (state: State, actions: Actions): readonly Node[] => {
  const { screen } = state
  const list = state.computers
  // Nothing to say until native code has answered: it does within the first frames.
  if (list === undefined) return []
  const head = element("h1", {}, copy.title)
  const said =
    screen.name === "computers" && screen.note ? note(listNoteText(screen.note)) : undefined
  const blocked = state.blocked ? note(blockedText[state.blocked]) : undefined
  if (list.length === 0)
    return [
      head,
      said,
      blocked,
      element(
        "section",
        { class: "empty" },
        element("p", { class: "empty-fact" }, copy.empty),
        element("p", { class: "hint" }, copy.emptyHint),
        button(copy.pair, actions.add, "strong", state.blocked !== undefined),
      ),
    ].filter((each) => each !== undefined)
  return [
    head,
    said,
    blocked,
    element(
      "ul",
      { class: "rows" },
      ...list.map((each) => row(each, state.blocked !== undefined, actions)),
    ),
    button(copy.add, actions.add, "strong", state.blocked !== undefined),
  ].filter((each) => each !== undefined)
}

const add = (state: State, actions: Actions, platform: Platform): readonly Node[] => {
  const said = state.screen.name === "add" ? state.screen.note : undefined
  return [
    button(copy.back, actions.back),
    element("h1", {}, copy.addTitle),
    element("p", { class: "hint" }, copy.addHint),
    element("p", { class: "warning" }, copy.addWarning),
    said ? note(addNoteText(said)) : undefined,
    said?.kind === "otherRelay" ? button(copy.openInBrowser, actions.openInBrowser) : undefined,
    element(
      "div",
      { class: "choices" },
      button(copy.scan, actions.scan, "strong"),
      // iOS draws its own Paste button here, over this empty slot: reading the clipboard any
      // other way asks "Allow Paste?" every time.
      platform === "ios"
        ? element("div", { class: "paste-slot", marker: pasteSlot })
        : button(copy.paste, actions.paste, "strong"),
    ),
  ].filter((each) => each !== undefined)
}

const remove = (computer: Computer, asked: boolean, actions: Actions): readonly Node[] => {
  const name = element("input", {
    class: "field",
    type: "text",
    name: "name",
    value: computer.name,
    label: copy.name,
    maxlength: longestName,
  })
  const form = element(
    "form",
    { class: "name" },
    element("label", { class: "label" }, copy.name, name),
    element("button", { class: "button plain", type: "submit" }, copy.save),
  )
  form.addEventListener("submit", (event) => {
    event.preventDefault()
    actions.rename(computer.id, name.value)
  })
  return [
    button(copy.back, actions.back),
    element("h1", {}, computer.name),
    element("p", { class: "hint" }, hostOf(computer.origin)),
    form,
    asked
      ? element(
          "section",
          { class: "ask", role: "alertdialog", label: copy.removeAsk(computer.name) },
          element("h2", {}, copy.removeAsk(computer.name)),
          element("p", { class: "hint" }, copy.removeHint),
          element(
            "div",
            { class: "choices" },
            button(copy.remove, () => actions.remove(computer.id), "danger"),
            button(copy.keep, actions.keep),
          ),
        )
      : button(copy.remove, actions.askRemove, "danger"),
  ]
}

/** Draws the state's screen into `root`, in place of what it held. */
export const render = (
  root: HTMLElement,
  state: State,
  actions: Actions,
  platform: Platform,
): void => {
  const computer = shown(state)
  const { screen } = state
  root.dataset.screen = screen.name
  root.replaceChildren(
    ...(screen.name === "add"
      ? add(state, actions, platform)
      : screen.name === "remove" && computer
        ? remove(computer, screen.asked, actions)
        : computers(state, actions)),
  )
}
