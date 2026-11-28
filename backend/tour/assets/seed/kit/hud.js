// The arena's HUD on top of ui.js: the standings board, a feed of what happened, name tags over
// every actor, and markers that point at what matters when it's off screen. Feed, toasts and
// markers after NIGHTHAUL's hud.js.
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e }
const hex = (c) => (typeof c === "string" ? c : c?.getHexString ? "#" + c.getHexString() : "#" + (Number(c) >>> 0).toString(16).padStart(6, "0").slice(-6))

const CSS = `
.ar-board{min-width:210px;padding:8px 10px;display:flex;flex-direction:column;gap:2px;animation:kit-in .45s cubic-bezier(.2,.9,.3,1.2) both}
.ar-board .head{font-size:10px;font-weight:800;letter-spacing:.18em;text-transform:uppercase;opacity:.6;padding:0 4px 4px}
.ar-row{position:relative;display:grid;grid-template-columns:18px 10px 1fr auto;align-items:center;gap:8px;height:26px;padding:0 6px;border-radius:8px;font-size:14px;font-weight:600;transition:transform .35s cubic-bezier(.2,.9,.3,1.1),background .3s}
.ar-row .rk{font-size:11px;opacity:.55;font-variant-numeric:tabular-nums}
.ar-row .dot{width:9px;height:9px;border-radius:50%;background:var(--c);box-shadow:0 0 8px var(--c)}
.ar-row .nm{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:120px}
.ar-row .sc{font-variant-numeric:tabular-nums;font-weight:800}
.ar-row.me{background:color-mix(in srgb,var(--c) 22%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--c) 55%,transparent)}
.ar-row.bump .sc{animation:kit-pop .32s cubic-bezier(.2,.9,.3,1.6)}
.ar-feed{position:absolute;left:18px;bottom:18px;display:flex;flex-direction:column-reverse;gap:6px;max-width:min(420px,60vw)}
.ar-feed div{padding:6px 12px;border-radius:10px;font-size:13px;font-weight:600;animation:kit-up .3s ease both;transition:opacity .6s}
.ar-feed div.old{opacity:0}
.ar-feed b{font-weight:800}
.ar-tags{position:absolute;inset:0}
.ar-tag{position:absolute;left:0;top:0;transform:translate(-50%,-100%);display:flex;flex-direction:column;align-items:center;gap:2px;white-space:nowrap;will-change:transform}
.ar-tag .n{font-size:11px;font-weight:800;letter-spacing:.06em;color:#fff;text-shadow:0 0 6px var(--c),0 1px 2px #000;opacity:.92}
.ar-tag .t{font-size:11px;font-weight:800;padding:1px 7px;border-radius:99px;background:color-mix(in srgb,var(--c) 70%,#000);color:#fff;box-shadow:0 0 10px var(--c)}
.ar-tag .t:empty{display:none}
.ar-tag.me .n{font-size:12px}
.ar-mark{position:absolute;left:0;top:0;transform:translate(-50%,-50%);display:flex;flex-direction:column;align-items:center;gap:3px;will-change:transform}
.ar-mark .pin{width:14px;height:14px;border:2px solid var(--c);border-radius:50%;box-shadow:0 0 10px var(--c),inset 0 0 6px var(--c)}
.ar-mark .lab{font-size:10px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;color:#fff;text-shadow:0 0 8px var(--c),0 1px 2px #000}
.ar-mark.edge .pin{border:0;border-radius:0;box-shadow:none;width:0;height:0;border-left:8px solid transparent;border-right:8px solid transparent;border-bottom:14px solid var(--c);filter:drop-shadow(0 0 6px var(--c));transform:rotate(var(--r))}
.ar-big{position:absolute;left:0;right:0;top:40%;text-align:center;font-size:clamp(60px,14vw,180px);font-weight:900;font-style:italic;color:#fff;text-shadow:0 0 40px var(--a),0 6px 0 rgba(0,0,0,.35);animation:ar-count .9s cubic-bezier(.2,.9,.3,1.2) both;pointer-events:none}
@keyframes ar-count{0%{opacity:0;transform:scale(2.2)}25%{opacity:1;transform:scale(1)}80%{opacity:1}100%{opacity:0;transform:scale(.8)}}
.kit-ui .kit-title{background:radial-gradient(ellipse 70% 55% at 50% 50%,rgba(8,4,24,.25),rgba(8,4,24,.78) 90%)}
.kit-ui .kit-title .orb{opacity:.18}
.ar-results{text-align:left;display:flex;flex-direction:column;min-width:min(380px,84vw);padding:6px 18px}
.ar-results .ar-row{height:38px;font-size:17px;grid-template-columns:24px 12px 1fr auto;animation:kit-up .5s ease both}
.ar-results .ar-row .nm{max-width:none}
@media (max-width:560px){.ar-board{min-width:160px}.ar-row .nm{max-width:80px}.ar-feed{left:10px;bottom:10px}}
`

export const createHud = (ui, stage) => {
  if (!document.getElementById("ar-hud-style")) {
    const s = el("style"); s.id = "ar-hud-style"; s.textContent = CSS; document.head.append(s)
  }
  const hud = ui.root.querySelector(".kit-hud") ?? ui.root
  const tr = ui.root.querySelector(".kit-tr") ?? hud
  const tags = el("div", "ar-tags"), feedBox = el("div", "ar-feed")
  hud.prepend(tags)
  hud.append(feedBox)

  // ---- the standings
  let board = null
  const rows = new Map()
  const standings = (actors, title = "Standings") => {
    if (!board) { board = el("div", "ar-board kit-glass"); board.append(el("div", "head", title)); tr.append(board) }
    board.firstChild.textContent = title
    const sorted = [...actors].sort((a, b) => b.score - a.score)
    sorted.forEach((a, i) => {
      let r = rows.get(a)
      if (!r) {
        r = el("div", "ar-row"); r.append(el("span", "rk"), el("span", "dot"), el("span", "nm"), el("span", "sc"))
        r.style.setProperty("--c", hex(a.color)); r.classList.toggle("me", !!a.isPlayer)
        board.append(r); rows.set(a, r); r._score = null
      }
      r.children[0].textContent = String(i + 1)
      r.children[2].textContent = a.name
      const shown = Math.round(a.score)
      if (r._score !== null && shown > r._score) { r.classList.remove("bump"); void r.offsetWidth; r.classList.add("bump") }
      if (r._score !== shown) r.children[3].textContent = String(shown)
      r._score = shown
      r.style.order = String(i + 1)
    })
    for (const [a, r] of rows) if (!actors.includes(a)) { r.remove(); rows.delete(a) }
    board.style.display = "flex"
  }

  // ---- the feed: lines of words, names in their colours
  const feed = (parts) => {
    const line = el("div", "kit-glass")
    for (const p of Array.isArray(parts) ? parts : [parts]) {
      if (p && typeof p === "object" && p.name) { const b = el("b", "", p.name); b.style.color = hex(p.color); line.append(b) }
      else line.append(document.createTextNode(String(p ?? "")))
    }
    feedBox.prepend(line)
    while (feedBox.children.length > 5) feedBox.lastChild.remove()
    setTimeout(() => line.classList.add("old"), 5000)
    setTimeout(() => line.remove(), 5700)
  }

  // ---- name tags and markers, placed every frame
  const tagged = new Map()
  const tagFor = (a) => {
    let t = tagged.get(a)
    if (!t) {
      t = el("div", "ar-tag"); t.append(el("span", "t"), el("span", "n"))
      t.style.setProperty("--c", hex(a.color)); t.classList.toggle("me", !!a.isPlayer)
      tags.append(t); tagged.set(a, t)
    }
    return t
  }
  const marks = new Set()
  const mark = (target, o = {}) => {
    const m = el("div", "ar-mark"); m.append(el("div", "pin"), el("div", "lab", o.label ?? ""))
    m.style.setProperty("--c", hex(o.color ?? 0xffffff))
    tags.append(m)
    const entry = { target, el: m, o, remove: () => { m.remove(); marks.delete(entry) } }
    entry.set = (p) => { if (p.label != null) m.lastChild.textContent = p.label; if (p.color != null) m.style.setProperty("--c", hex(p.color)); Object.assign(o, p) }
    marks.add(entry)
    return entry
  }

  const place = (actors) => {
    const w = innerWidth, h = innerHeight
    for (const a of actors) {
      const t = tagFor(a)
      const s = stage.worldToScreen({ x: a.view.x, y: 2.1, z: a.view.z })
      const show = a.alive && s.visible && s.x > -40 && s.x < w + 40 && s.y > -40 && s.y < h + 40
      t.style.display = show ? "flex" : "none"
      if (!show) continue
      t.style.transform = `translate(${s.x}px,${s.y}px) translate(-50%,-100%)`
      if (t._name !== a.name) { t.lastChild.textContent = a.name; t._name = a.name }
      const tag = a.tag == null ? "" : String(a.tag)
      if (t._tag !== tag) { t.firstChild.textContent = tag; t._tag = tag }
    }
    for (const [a, t] of tagged) if (!actors.includes(a)) { t.remove(); tagged.delete(a) }
    // Markers: on the thing when it's on screen, at the screen's edge pointing to it when not.
    for (const m of marks) {
      const p = m.target, x = p?.view?.x ?? p?.x, z = p?.view?.z ?? p?.z
      if (!Number.isFinite(x) || p?.removed || m.o.hidden) { m.el.style.display = "none"; continue }
      const s = stage.worldToScreen({ x, y: m.o.height ?? 2.5, z })
      const pad = 34
      const inside = s.visible && s.x > pad && s.x < w - pad && s.y > pad && s.y < h - pad
      m.el.style.display = "flex"
      m.el.classList.toggle("edge", !inside)
      let sx = s.x, sy = s.y
      if (!inside) {
        let dx = s.x - w / 2, dy = s.y - h / 2
        if (!s.visible) { dx = -dx; dy = -dy }
        const k = Math.min((w / 2 - pad) / Math.abs(dx || 1e-6), (h / 2 - pad) / Math.abs(dy || 1e-6))
        sx = w / 2 + dx * k; sy = h / 2 + dy * k
        m.el.style.setProperty("--r", `${Math.atan2(dy, dx) + Math.PI / 2}rad`)
      }
      m.el.style.transform = `translate(${sx}px,${sy}px) translate(-50%,-50%)`
    }
  }

  // ---- the big centre word (countdowns)
  const big = (text, color) => {
    const b = el("div", "ar-big", String(text))
    if (color != null) b.style.setProperty("--a", hex(color))
    ui.root.append(b)
    setTimeout(() => b.remove(), 900)
  }

  // ---- the results table for the end screen
  const results = (actors, words = {}) => {
    const box = el("div", "ar-results kit-glass")
    ;[...actors].sort((a, b) => b.score - a.score).forEach((a, i) => {
      const r = el("div", "ar-row"); r.style.setProperty("--c", hex(a.color)); r.classList.toggle("me", !!a.isPlayer)
      r.style.animationDelay = 0.4 + i * 0.09 + "s"
      r.append(el("span", "rk", String(i + 1)), el("span", "dot"), el("span", "nm", a.name), el("span", "sc", `${Math.round(a.score)}${words.unit ? " " + words.unit : ""}`))
      box.append(r)
    })
    return box
  }

  const clear = () => {
    feedBox.textContent = ""
    for (const m of [...marks]) m.remove()
  }

  return { standings, feed, mark, place, big, results, clear, get board() { return board } }
}
