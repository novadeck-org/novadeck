import { blockedText, copy, refusalText } from "./copy"
import { handlesBack, type State } from "./state"

export type Platform = "android" | "ios" | "web"
export type Actions = {
  retry(): void
  pair(): void
  unpair(): void
  confirm(): void
  back(): void
  finish(): void
  scan(): void
  paste(): void
  openInBrowser(): void
}

/** Marks the element the system's Paste button is drawn over (iOS). */
export const pasteSlot = "data-paste-slot"

type Attributes = {
  readonly class?: string
  readonly type?: string
  readonly disabled?: boolean
  readonly label?: string
  readonly role?: string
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
  if (attributes.disabled) made.setAttribute("disabled", "")
  if (attributes.label) made.setAttribute("aria-label", attributes.label)
  if (attributes.role) made.setAttribute("role", attributes.role)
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

const content = (state: State, actions: Actions, platform: Platform): (Node | undefined)[] => {
  const title = element("h1", {}, "Novadeck")
  const retry = button(copy.retry, actions.retry, "strong")
  switch (state.screen) {
    case "loading":
      return []
    case "opening":
      return platform === "web"
        ? [title, button("Pair", actions.pair), button("Unpair", actions.unpair)]
        : []
    case "blocked":
      return [title, note(blockedText[state.why]), retry]
    case "failure":
      return [
        title,
        note(copy[state.why]),
        retry,
        button("Pair", actions.pair),
        button("Unpair", actions.unpair, "danger"),
      ]
    case "warning":
      return [title, note(copy.unconfirmed), button("Continue", actions.finish, "strong")]
    case "confirm": {
      const question = state.replace ? copy.replace : copy.unpair
      return [
        title,
        element(
          "section",
          { class: "ask", role: "alertdialog", label: question },
          element("h2", {}, question),
          element("p", { class: "hint" }, state.replace ? copy.replaceHint : copy.unpairHint),
          element(
            "div",
            { class: "choices" },
            button(state.replace ? "Replace" : "Unpair", actions.confirm, "danger"),
            button("Cancel", actions.back),
          ),
        ),
      ]
    }
    case "pair": {
      const said = state.note
      const browser = platform !== "android"
      return [
        handlesBack(state) ? button(copy.back, actions.back) : undefined,
        element("h1", {}, copy.title),
        element("p", { class: "hint" }, platform === "ios" ? copy.pasteHint : copy.hint),
        element("p", { class: "warning" }, copy.warning),
        said ? note(typeof said === "string" ? copy[said] : refusalText(said, browser)) : undefined,
        typeof said === "object" && said.why === "otherRelay" && browser
          ? button(copy.openInBrowser, actions.openInBrowser)
          : undefined,
        element(
          "div",
          { class: "choices" },
          platform !== "ios" ? button(copy.scan, actions.scan, "strong") : undefined,
          platform === "ios"
            ? element("div", { class: "paste-slot", marker: pasteSlot })
            : button(copy.paste, actions.paste, "strong"),
        ),
      ]
    }
  }
}

export const render = (
  root: HTMLElement,
  state: State,
  actions: Actions,
  platform: Platform,
): void => {
  root.dataset.screen = state.screen
  root.replaceChildren(...content(state, actions, platform).filter((node) => node !== undefined))
}
