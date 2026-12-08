// How a phone's Inbox list moves as a row opens and closes, the open row taking the list whole
// (`.inbox-list[data-focused]`, inbox.css). Opening, the row slides from its place to the top and
// unfolds under itself as the other rows fade; closing, it slides back to its place as they come
// back; moving on to another open row, that one fades in. Nothing moves under reduced motion or
// with no web animations, as in jsdom.

const openMs = 280
const fadeMs = 180
// --ease-interface (theme/base.css).
const easing = "cubic-bezier(0.2, 0, 0, 1)"

const canMove = (): boolean =>
  typeof Element.prototype.animate === "function" &&
  typeof matchMedia === "function" &&
  !matchMedia("(prefers-reduced-motion: reduce)").matches

const rowIn = (list: HTMLElement, id: string): HTMLElement | null =>
  Array.from(list.querySelectorAll<HTMLElement>("[data-inbox-row]")).find(
    (row) => row.dataset["inboxRow"] === id,
  ) ?? null

// The list as it was, the open row's place empty, laid over where it is behind it: what fades as
// the open row takes the list. Inert, hidden from the tree, and found by nothing that looks for
// the list, its rows, an id or the tour's anchors.
const ghostOf = (list: HTMLElement, row: HTMLElement, scroll: number): HTMLElement | null => {
  const panel = list.parentElement
  if (!panel) return null
  const ghost = list.cloneNode(true) as HTMLElement
  const index = Array.from(list.children).indexOf(row)
  const place = ghost.children[index] as HTMLElement | undefined
  if (place) {
    place.style.visibility = "hidden"
    place.querySelector(".inbox-row-fold")?.remove()
  }
  for (const each of ghost.querySelectorAll("[data-inbox-row], [id], [data-tour]")) {
    each.removeAttribute("data-inbox-row")
    each.removeAttribute("id")
    each.removeAttribute("data-tour")
  }
  ghost.classList.remove("inbox-list")
  ghost.removeAttribute("data-focused")
  ghost.removeAttribute("role")
  ghost.inert = true
  ghost.setAttribute("aria-hidden", "true")
  ghost.dataset["ghost"] = ""
  Object.assign(ghost.style, {
    position: "absolute",
    // Its place is the list's, margin and all.
    margin: "0",
    top: `${list.offsetTop}px`,
    left: `${list.offsetLeft}px`,
    width: `${list.offsetWidth}px`,
    height: `${list.offsetHeight}px`,
    pointerEvents: "none",
  })
  list.before(ghost)
  ghost.scrollTop = scroll
  return ghost
}

// `id`'s row has just taken the list, which was scrolled to `scroll` before. Called before the
// frame is drawn, with the list laid out focused.
export const focusIn = (list: HTMLElement, id: string, scroll: number): void => {
  const row = rowIn(list, id)
  if (!canMove() || !row) return
  // Where the row was: the list laid out as before for a moment, its other rows back.
  const away = Array.from(list.children).filter(
    (child): child is HTMLElement => child instanceof HTMLElement && child.style.display === "none",
  )
  for (const child of away) child.style.display = ""
  list.removeAttribute("data-focused")
  list.scrollTop = scroll
  const from = row.getBoundingClientRect().top - list.getBoundingClientRect().top
  const head = row.querySelector<HTMLElement>(".inbox-row-select")?.offsetHeight ?? 0
  const ghost = ghostOf(list, row, scroll)
  for (const child of away) child.style.display = "none"
  list.setAttribute("data-focused", "")
  list.scrollTop = 0
  const below = Math.max(0, row.offsetHeight - head)
  row.animate(
    [
      { transform: `translateY(${from}px)`, clipPath: `inset(0px 0px ${below}px 0px)` },
      { transform: "none", clipPath: "inset(0px 0px 0px 0px)" },
    ],
    { duration: openMs, easing },
  )
  ghost
    ?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: fadeMs, easing, fill: "forwards" })
    .finished.finally(() => ghost.remove())
    .catch(() => {})
}

// The open row `id` has gone back to its place in the list, scrolled to `scroll` again.
export const focusOut = (list: HTMLElement, id: string, scroll: number): void => {
  list.scrollTop = scroll
  const row = rowIn(list, id)
  if (!canMove() || !row) return
  const to = row.getBoundingClientRect().top - list.getBoundingClientRect().top
  row.animate([{ transform: `translateY(${-to}px)` }, { transform: "none" }], {
    duration: openMs,
    easing,
  })
  for (const other of list.children)
    if (other !== row) other.animate([{ opacity: 0 }, { opacity: 1 }], { duration: openMs, easing })
}

// The list's open row has moved on to `id`'s.
export const focusOn = (list: HTMLElement, id: string): void => {
  const row = rowIn(list, id)
  if (!canMove() || !row) return
  row.animate(
    [
      { opacity: 0, transform: "translateY(8px)" },
      { opacity: 1, transform: "none" },
    ],
    { duration: fadeMs, easing },
  )
}
