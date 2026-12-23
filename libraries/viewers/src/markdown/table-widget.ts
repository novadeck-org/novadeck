import { StateField, Text, type ChangeSpec, type EditorState } from "@codemirror/state"
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view"

import { rowAnnotations, type RowAnnotations } from "./annotations.js"
import { grammar } from "./grammar.js"
import { drawInline } from "./inline.js"
import { addressAt, followLink, opensFiles, plainPress } from "./links.js"
import { referencesIn, type Picture } from "./pictures.js"
import {
  addColumn,
  addRow,
  addRowAnnotation,
  cellSource,
  columnsOf,
  findTables,
  removeColumn,
  removeRow,
  setRowAnnotation,
  type Change,
  type Table,
} from "./tables.js"

// Tables always read as tables. A cell edits in place, as it's written, and leaving it writes
// just that cell's text into the text; one with formatting or links in it reads formatted until
// it's edited. While a cell is being edited, a toolbar adds and removes
// rows and columns. Where the app sets row annotations, each row takes one, kept inside
// the row; the header's is on the whole table and goes after it.

type Place = { readonly row: number; readonly column: number }

// What to focus once an edit has re-rendered its table: a cell, or a row's annotation.
let pending: Place | { readonly row: number; readonly annotation: true } | null = null

const texts = (table: Table): string =>
  JSON.stringify([
    table.rows.map((row) => row.map((cell) => cell.text)),
    table.annotations.map((annotation) => annotation?.text),
  ])

const placeCaret = (cell: HTMLTextAreaElement): void => {
  cell.focus()
  cell.setSelectionRange(cell.value.length, cell.value.length)
}

// The table starting at `at`, read afresh from the text.
const tableAt = (view: EditorView, at: number): Table | undefined =>
  findTables(view.state.doc.toString(), view.state.facet(rowAnnotations)).find(
    (found) => found.from === at,
  )

// Writes a cell's text into the text. The table's start doesn't move when one of its
// cells changes, so it finds the table again from there.
const commit = (view: EditorView, at: number, place: Place, text: string): boolean => {
  const cell = tableAt(view, at)?.rows[place.row]?.[place.column]
  if (!cell) return false
  const insert = cellSource(text)
  if (insert === view.state.doc.sliceString(cell.from, cell.to)) return false
  view.dispatch({ changes: { from: cell.from, to: cell.to, insert } })
  return true
}

// A change to a table's shape, and the cell to edit once it's made, both worked out
// from the table as it is.
type Reshape = (
  table: Table,
  place: Place,
) => { changes: Change | readonly Change[] | null; focus: Place }

const addRowBelow: Reshape = (table, place) => ({
  changes: addRow(table, place.row),
  focus: { row: place.row + 1, column: place.column },
})

const addColumnRight: Reshape = (table, place) => ({
  changes: addColumn(table, place.column),
  focus: { row: place.row, column: place.column + 1 },
})

const deleteRow: Reshape = (table, place) => ({
  changes: removeRow(table, place.row),
  focus: { row: Math.min(place.row, table.rows.length - 2), column: place.column },
})

const deleteColumn: Reshape = (table, place) => ({
  changes: removeColumn(table, place.column),
  focus: { row: place.row, column: Math.min(place.column, columnsOf(table) - 2) },
})

const tool = (label: string, title: string): HTMLButtonElement => {
  const button = document.createElement("button")
  button.type = "button"
  button.className = "cm-md-table-tool"
  button.textContent = label
  button.title = title
  return button
}

// The addresses the document's labels stand for, by label, for the cells that link by one.
type Labels = ReadonlyMap<string, Picture>
const noLabels: Labels = new Map()
const addresses = (labels: Labels): string =>
  JSON.stringify([...labels].map(([label, { address, title }]) => [label, address, title]))

// Each table's cells drawn again as they read, where only what they link to changed.
const redraws = new WeakMap<HTMLElement, (labels: Labels) => void>()

// A cell as it reads, formatted. Its links open on a click, or by Enter; a press anywhere else
// in one that takes edits goes to `edit`.
const reading = (view: EditorView, drawn: Node, edit?: () => void): HTMLElement => {
  const holder = document.createElement("div")
  holder.className = "cm-md-cell-reading"
  holder.append(drawn)
  // Takes the focus of a press where there's no field to, so text selected in it stays selected.
  if (!edit) holder.tabIndex = -1
  holder.addEventListener("mousedown", (event) => {
    if (!edit || event.button !== 0) return
    // The press would take the focus back from the cell; on a link, it would leave the cell being
    // edited, which draws the table again before the click arrives.
    event.preventDefault()
    if (addressAt(event.target) === undefined) edit()
  })
  holder.addEventListener("click", (event) => {
    const address = addressAt(event.target)
    // A click that ends a selection over the link's words selects them.
    if (address === undefined || !plainPress(event)) return
    if (edit || holder.ownerDocument.getSelection()?.isCollapsed !== false)
      followLink(view, address)
  })
  holder.addEventListener("keydown", (event) => {
    const address = addressAt(event.target)
    if (address === undefined || event.key !== "Enter") return
    event.preventDefault()
    event.stopPropagation()
    followLink(view, address)
  })
  return holder
}

class TableWidget extends WidgetType {
  constructor(
    readonly table: Table,
    // Whether the viewer takes edits, which the table's fields follow.
    readonly readOnly: boolean,
    readonly labels: Labels,
    // Whether the app opens the files the cells link to.
    readonly files: boolean,
  ) {
    super()
  }
  // Text edits elsewhere shift a table without changing it, so its DOM, and any cell
  // being edited, stays.
  override eq(other: TableWidget): boolean {
    return this.reads(other) && this.links() === other.links()
  }
  // Where only what its cells link to changed, they're drawn again around the fields, so what
  // is being typed in one stays.
  override updateDOM(dom: HTMLElement, _view: EditorView, from: TableWidget): boolean {
    const redraw = redraws.get(dom)
    if (!redraw || !this.reads(from)) return false
    redraw(this.labels)
    return true
  }
  private reads(other: TableWidget): boolean {
    return other.readOnly === this.readOnly && texts(other.table) === texts(this.table)
  }
  private links(): string {
    return `${this.files} ${addresses(this.labels)}`
  }
  override toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement("div")
    wrapper.className = "cm-md-table-widget"
    if (this.readOnly) wrapper.dataset.readonly = "true"
    const annotations = view.state.facet(rowAnnotations)
    const table = document.createElement("table")
    const width = columnsOf(this.table)
    const height = this.table.rows.length
    const cells: HTMLTextAreaElement[][] = []
    const at = (): number => view.posAtDOM(wrapper)
    // Where the table is, unless the editor already let go of it: an outside rewrite of
    // the table blurs the field being edited while its widget is being removed.
    const placed = (): number | null => {
      try {
        return view.posAtDOM(wrapper)
      } catch {
        return null
      }
    }
    // The cell being edited, and how to hand it over before the table changes.
    let active: { place: Place; text: () => string; leave: () => void } | null = null
    const fields: HTMLTextAreaElement[] = []
    const draws: ((labels: Labels) => void)[] = []

    // Writes the cell being edited, before an annotation changes the table under it.
    const flush = (start: number): boolean => {
      if (!active) return false
      active.leave()
      return commit(view, start, active.place, active.text())
    }

    // Reshapes the table; a change the editor refused, as in a read-only one, leaves no
    // focus waiting for a table that isn't coming.
    const dispatchReshape = (changes: ChangeSpec): void => {
      const before = view.state.doc
      view.dispatch({ changes })
      if (view.state.doc === before) pending = null
    }

    // Opens a row's annotation, adding it if it has none. The header's is on the whole
    // table, and goes after it.
    const annotate = (app: RowAnnotations, row: number): void => {
      const start = at()
      pending = { row, annotation: true }
      const committed = flush(start)
      if (!committed) pending = null
      if (row === 0) {
        pending = null
        app.addBeside(view, start)
        return
      }
      const current = tableAt(view, start)
      if (!current) return
      if (current.annotations[row]) {
        if (!committed) {
          const input = fields[row]
          if (input) placeCaret(input)
        }
        return
      }
      const added = addRowAnnotation(current, row, app)
      if (!added) return
      pending = { row, annotation: true }
      dispatchReshape(added.change)
    }

    const annotateButton = (app: RowAnnotations, row: number): HTMLButtonElement => {
      const button = document.createElement("button")
      button.type = "button"
      button.className = ["cm-md-annotation-add", app.buttonClass].filter(Boolean).join(" ")
      const label = row === 0 ? app.addLabels.table : app.addLabels.row
      button.title = label
      button.setAttribute("aria-label", label)
      button.append(app.icon())
      // Act on press, keeping the press from the workspace, as the toolbar does.
      button.addEventListener("pointerdown", (event) => {
        event.preventDefault()
        event.stopPropagation()
        annotate(app, row)
      })
      button.addEventListener("mousedown", (event) => event.preventDefault())
      button.addEventListener("click", (event) => {
        if (event.detail === 0) annotate(app, row)
      })
      return button
    }

    // A row's annotation, under the row, edited in place. Emptying it removes it.
    const annotationRow = (app: RowAnnotations, row: number, text: string): HTMLTableRowElement => {
      const line = document.createElement("tr")
      line.className = "cm-md-annotation"
      const box = document.createElement("td")
      box.colSpan = width
      const label = app.mark()
      const input = document.createElement("textarea")
      input.className = "cm-md-annotation-input"
      input.readOnly = this.readOnly
      input.rows = 1
      input.spellcheck = false
      input.value = text
      input.setAttribute("aria-label", app.fieldLabel(row))
      let left = false
      const save = (): void => {
        left = true
        const current = tableAt(view, at())
        const change = current && setRowAnnotation(current, row, input.value, app)
        if (!change) return
        if (change.insert === view.state.doc.sliceString(change.from, change.to)) return
        view.dispatch({ changes: change })
      }
      input.addEventListener("keydown", (event) => {
        event.stopPropagation()
        if (event.key === "Enter") {
          event.preventDefault()
          save()
          view.focus()
        } else if (event.key === "Escape") {
          event.preventDefault()
          // One never written is dropped; one already there keeps its text.
          input.value = text
          save()
          view.focus()
        } else if (event.key === "Backspace" && !input.value) {
          event.preventDefault()
          save()
          view.focus()
        }
      })
      input.addEventListener("blur", () => {
        if (left) {
          left = false
          return
        }
        // The table was rewritten under the annotation, which went with it.
        if (placed() === null) return
        save()
      })
      fields[row] = input
      // A bubble sized to its text.
      const bubble = document.createElement("span")
      bubble.className = "cm-md-annotation-bubble"
      bubble.append(label, input)
      box.append(bubble)
      line.append(box)
      return line
    }

    // Writes the active cell, then changes the table's shape and edits the given cell.
    const act = (reshape: Reshape): void => {
      if (!active) return
      const { place, text, leave } = active
      const start = at()
      leave()
      commit(view, start, place, text())
      const current = tableAt(view, start)
      if (!current) return
      const { changes, focus } = reshape(current, place)
      if (!changes || (Array.isArray(changes) && !changes.length)) return
      pending = focus
      dispatchReshape(changes)
    }

    const toolbar = document.createElement("div")
    toolbar.className = "cm-md-table-tools"
    const buttons = {
      addRow: tool("+ Row", "Add a row below"),
      addColumn: tool("+ Column", "Add a column to the right"),
      deleteRow: tool("Delete row", "Delete this row"),
      deleteColumn: tool("Delete column", "Delete this column"),
    }
    const reshapes: [HTMLButtonElement, Reshape][] = [
      [buttons.addRow, addRowBelow],
      [buttons.addColumn, addColumnRight],
      [buttons.deleteRow, deleteRow],
      [buttons.deleteColumn, deleteColumn],
    ]
    for (const [button, reshape] of reshapes) {
      // Act on press, while the cell still has focus, and keep the press to the toolbar:
      // the workspace behind moves focus on press, which would blur the cell and
      // re-render the table before a click arrives.
      button.addEventListener("pointerdown", (event) => {
        event.preventDefault()
        event.stopPropagation()
        if (!button.disabled) act(reshape)
      })
      button.addEventListener("mousedown", (event) => event.preventDefault())
      // Keyboard activation has no press.
      button.addEventListener("click", (event) => {
        if (event.detail === 0) act(reshape)
      })
      toolbar.append(button)
    }

    this.table.rows.forEach((row, rowIndex) => {
      const line = document.createElement("tr")
      cells.push([])
      for (let column = 0; column < width; column++) {
        const place = { row: rowIndex, column }
        const box = document.createElement(rowIndex === 0 ? "th" : "td")
        // A text area, not editable markup: typing changes its value, not the DOM the
        // editor watches, so the editor never mistakes it for an edit of its own.
        const cell = document.createElement("textarea")
        // A read-only viewer reads, but takes no edits.
        cell.readOnly = this.readOnly
        cell.className = "cm-md-cell"
        cell.rows = 1
        cell.spellcheck = false
        cell.value = row[column]?.text ?? ""
        cell.setAttribute("aria-label", `Row ${rowIndex + 1}, column ${column + 1}`)
        const original = cell.value
        // Set once the cell has been written on the way out, so its blur doesn't write it
        // again.
        let left = false
        const leave = (): void => {
          left = true
        }
        // Leaves the cell for another, or for the text when there's no cell to go to.
        const move = (to: Place | null): void => {
          leave()
          // Committing re-renders the table at once, so say where focus goes first.
          pending = to
          const changed = commit(view, at(), place, cell.value)
          if (changed && to) return
          pending = null
          const target = to && cells[to.row]?.[to.column]
          if (target) placeCaret(target)
          else view.focus()
        }
        // The tools act on this cell, also where the focus is on a link in it.
        const enter = (): void => {
          left = false
          active = { place, text: () => cell.value, leave }
          buttons.deleteRow.disabled = rowIndex === 0
          buttons.deleteColumn.disabled = width < 2
        }
        cell.addEventListener("focus", enter)
        cell.addEventListener("keydown", (event) => {
          // A cell is its own small editor: keys never reach the viewer's.
          event.stopPropagation()
          // One that takes no edits has nothing to write on the way out, and its formatted cells
          // no fields: the browser's own Tab goes on to the next cell or link.
          if (this.readOnly && event.key === "Tab") return
          const lastColumn = column === width - 1
          if (event.key === "Tab") {
            event.preventDefault()
            // Tab past the last cell starts a new row, as in a spreadsheet.
            if (!event.shiftKey && lastColumn && rowIndex === height - 1) {
              act((current, from) => ({
                changes: addRow(current, from.row),
                focus: { row: from.row + 1, column: 0 },
              }))
              return
            }
            const next = !event.shiftKey
              ? lastColumn
                ? { row: rowIndex + 1, column: 0 }
                : { row: rowIndex, column: column + 1 }
              : column === 0
                ? { row: rowIndex - 1, column: width - 1 }
                : { row: rowIndex, column: column - 1 }
            move(next.row >= 0 && next.row < height ? next : null)
          } else if (event.key === "Enter") {
            event.preventDefault()
            move(rowIndex + 1 < height ? { row: rowIndex + 1, column } : null)
          } else if (event.key === "Escape") {
            event.preventDefault()
            event.stopPropagation()
            cell.value = original
            cell.blur()
          }
        })
        cell.addEventListener("blur", () => {
          if (left) {
            left = false
            return
          }
          // The table was rewritten under the cell: its place is gone, and so is what
          // was typed in it.
          const start = placed()
          if (start !== null && cell.value !== original) commit(view, start, place, cell.value)
        })
        cells[rowIndex]!.push(cell)
        box.append(cell)
        let shown: HTMLElement | undefined
        const draw = (labels: Labels): void => {
          const drawn = drawInline(view.state, original, labels)
          shown?.remove()
          shown = drawn && reading(view, drawn, this.readOnly ? undefined : () => placeCaret(cell))
          if (shown) {
            shown.addEventListener("focusin", enter)
            box.prepend(shown)
          }
          // Read as it's drawn, not as it's written: in a table that takes no edits, only that.
          cell.hidden = this.readOnly && shown !== undefined
        }
        draw(this.labels)
        draws.push(draw)
        if (column === 0 && annotations) box.append(annotateButton(annotations, rowIndex))
        line.append(box)
      }
      table.append(line)
      const annotation = this.table.annotations[rowIndex]
      if (annotation && annotations)
        table.append(annotationRow(annotations, rowIndex, annotation.text))
    })
    wrapper.append(toolbar, table)
    redraws.set(wrapper, (labels) => {
      for (const draw of draws) draw(labels)
    })
    const focus = pending
    pending = null
    if (focus)
      queueMicrotask(() => {
        const target = "annotation" in focus ? fields[focus.row] : cells[focus.row]?.[focus.column]
        if (target) placeCaret(target)
      })
    return wrapper
  }
  // Cells and tools handle their own typing and clicks.
  override ignoreEvent(): boolean {
    return true
  }
}

// A cell that may link by a label: `[words][label]`, or `[label]` with no address after it.
const linksByLabel = (table: Table): boolean =>
  table.rows.some((row) => row.some((cell) => /\[[^\]]+\](?!\()/.test(cell.text)))

// The labels the document's lines define, read from those lines alone, as this runs on every
// change: the whole text is long to parse, and the editor may not have parsed its end yet.
const labelsIn = (text: string): Labels => {
  const lines = text.match(/^ {0,3}\[[^\]\n]+\]:.*$/gm)
  if (!lines) return noLabels
  const written = lines.join("\n\n")
  return referencesIn(grammar.parse(written), Text.of(written.split("\n")))
}

// The labels a table's cells use, so its links change only when theirs do.
const labelsOf = (table: Table, labels: Labels): Labels => {
  if (labels.size === 0) return noLabels
  const used = new Set<string>()
  for (const row of table.rows)
    for (const cell of row)
      for (const [, label = ""] of cell.text.matchAll(/\[([^[\]]+)\]/g))
        used.add(label.trim().toLowerCase())
  return new Map([...labels].filter(([label]) => used.has(label)))
}

const build = (state: EditorState): DecorationSet => {
  const text = state.doc.toString()
  const found = findTables(text, state.facet(rowAnnotations))
  const labels = found.some(linksByLabel) ? labelsIn(text) : noLabels
  return Decoration.set(
    found.map((table) =>
      Decoration.replace({
        widget: new TableWidget(
          table,
          state.readOnly,
          labelsOf(table, labels),
          state.facet(opensFiles),
        ),
        block: true,
      }).range(table.from, table.to),
    ),
  )
}

export const tables = StateField.define<DecorationSet>({
  create: build,
  // Also when the viewer starts or stops taking edits, or its app sets other annotations or
  // starts opening files: a table's fields and links follow.
  update: (decorations, transaction) =>
    transaction.docChanged ||
    transaction.startState.readOnly !== transaction.state.readOnly ||
    transaction.startState.facet(opensFiles) !== transaction.state.facet(opensFiles) ||
    transaction.startState.facet(rowAnnotations) !== transaction.state.facet(rowAnnotations)
      ? build(transaction.state)
      : decorations,
  provide: (field) => EditorView.decorations.from(field),
})
