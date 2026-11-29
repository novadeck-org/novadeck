// The arena's HUD on top of ui.js, in NIGHTHAUL's look (public/css/style.css, js/hud.js): the
// standings board, a feed of what happened, name tags with health over every actor, markers that
// point at what matters when it's off screen, and the vitals (health, gun, dash, ability).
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
.ar-feed{position:absolute;right:12px;top:72px;display:flex;flex-direction:column;align-items:flex-end;gap:4px;max-width:min(420px,60vw)}
.kit-ui .ar-feed div{padding:4px 10px;font-size:13px;font-weight:600;animation:kit-up .2s ease both;transition:opacity .6s;clip-path:none;border:0;border-right:2px solid var(--a);white-space:pre}
.ar-feed div.old{opacity:0}
.ar-feed b{font-weight:800}
.ar-tags{position:absolute;inset:0}
.ar-tag{position:absolute;left:0;top:0;transform:translate(-50%,-100%);display:flex;flex-direction:column;align-items:center;gap:2px;white-space:nowrap;will-change:transform}
.ar-tag .n{font-size:11px;font-weight:800;letter-spacing:.06em;color:#fff;text-shadow:0 0 6px var(--c),0 1px 2px #000;opacity:.92}
.ar-tag .t{font-size:11px;font-weight:800;padding:1px 7px;border-radius:99px;background:color-mix(in srgb,var(--c) 70%,#000);color:#fff;box-shadow:0 0 10px var(--c)}
.ar-tag .t:empty{display:none}
.ar-tag .hp{width:34px;height:3px;background:rgba(0,0,0,.6);order:3}
.ar-tag .hp i{display:block;height:100%;background:var(--c);box-shadow:0 0 6px var(--c);transform-origin:left}
.ar-tag .hp.off{display:none}
/* NIGHTHAUL's panels and type over ui.js's glass */
.kit-ui{font-family:"Chakra Petch","Rajdhani","Segoe UI",system-ui,sans-serif;--line:rgba(120,110,220,.32);--dim:#8f89b8}
.kit-ui .kit-glass{background:rgba(10,6,24,.74);border:1px solid var(--line);border-radius:0;box-shadow:none;backdrop-filter:blur(9px);-webkit-backdrop-filter:blur(9px);clip-path:polygon(10px 0,100% 0,100% calc(100% - 10px),calc(100% - 10px) 100%,0 100%,0 10px)}
.kit-ui .kit-count .lab,.kit-ui .kit-bar .row{letter-spacing:.28em;color:var(--dim);opacity:1;font-weight:600;font-size:10px}
.kit-ui .kit-count .val{font-family:ui-monospace,"Share Tech Mono",monospace;font-weight:400}
.kit-ui .kit-timer{background:none;border:0;clip-path:none;backdrop-filter:none;-webkit-backdrop-filter:none;flex-direction:column-reverse;align-items:center;gap:2px;padding:0;text-shadow:0 0 10px rgba(0,0,0,.9)}
.kit-ui .kit-timer .val{font-size:32px;letter-spacing:.08em;text-shadow:0 0 10px rgba(0,0,0,.9)}
.kit-ui .kit-timer .lab{font-size:9px;letter-spacing:.4em}
.kit-ui .kit-timer.urgent{animation:none}
.kit-ui .kit-timer.urgent .val{color:#ff3b5c;animation:ar-blink 1s steps(2) infinite}
@keyframes ar-blink{50%{opacity:.45}}
.kit-ui .ar-board{border-top:2px solid transparent;border-image:linear-gradient(90deg,var(--b),transparent 40%,transparent 60%,var(--a)) 1}
.kit-ui .ar-row{border-radius:0;font-size:13px;height:22px}
.kit-ui .ar-row .sc{font-family:ui-monospace,monospace;font-weight:400}
.kit-ui .ar-row.me{background:rgba(255,255,255,.09);box-shadow:none}
.kit-ui .ar-board .head{letter-spacing:.28em;color:var(--dim);opacity:1}
.kit-ui .kit-toast{border-radius:0}
/* vitals: health, the gun, the dash and the ability, bottom centre */
.ar-vit{position:absolute;left:50%;bottom:14px;transform:translateX(-50%);width:min(430px,92vw);display:flex;flex-direction:column;gap:8px}
.ar-hp{display:flex;align-items:center;gap:9px}
.ar-hp .bar{flex:1;height:13px;background:rgba(8,4,18,.82);border:1px solid var(--line);position:relative;transform:skewX(-18deg);overflow:hidden}
.ar-hp i{position:absolute;inset:1px;transform-origin:left;transition:transform .12s}
.ar-hp .lag{background:rgba(255,255,255,.55);transition:transform .6s .3s}
.ar-hp .fill{background:linear-gradient(90deg,color-mix(in srgb,var(--b) 70%,#000),var(--b))}
.ar-hp.low .fill{background:linear-gradient(90deg,#b0103a,#ff3b5c)}
.ar-hp .num{font-family:ui-monospace,monospace;width:32px;text-align:right;font-size:17px;text-shadow:0 0 6px #000}
.ar-slots{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:8px}
.ar-slot{position:relative;overflow:hidden;background:rgba(10,6,24,.74);border:1px solid var(--line);padding:5px 9px;display:flex;justify-content:space-between;align-items:center;font-size:12px;letter-spacing:.12em;text-transform:uppercase}
.ar-slot b,.ar-slot small{position:relative}
.ar-slot small{font-family:ui-monospace,monospace;font-size:9px;color:var(--dim);letter-spacing:0}
.ar-slot i{position:absolute;inset:0;background:rgba(0,0,0,.62);transform-origin:bottom;border-top:1px solid var(--b)}
.ar-slot.ready{border-color:color-mix(in srgb,var(--b) 65%,transparent)}
.ar-slot.ready b{color:var(--b)}
.ar-slot.active{box-shadow:0 0 16px var(--b);background:color-mix(in srgb,var(--b) 22%,transparent)}
.ar-slot.gun b{color:var(--a)}
.kit-ui.has-overlay .ar-vit{opacity:0}
.ar-cross{position:fixed;left:0;top:0;width:26px;height:26px;margin:-13px 0 0 -13px;pointer-events:none;border:2px solid var(--b);border-radius:50%;opacity:.8;box-shadow:0 0 8px var(--b);display:none}
.ar-cross::after{content:"";position:absolute;left:50%;top:50%;width:4px;height:4px;margin:-2px 0 0 -2px;background:#fff;border-radius:50%}
.ar-cross.hit{border-color:#fff;transform:scale(1.3)}
.ar-death{position:absolute;left:50%;bottom:120px;transform:translateX(-50%);text-align:center;text-shadow:0 2px 10px #000;display:none}
.ar-death h2{font-size:clamp(20px,3vw,30px);letter-spacing:.3em;color:#ff3b5c;margin:0;text-transform:uppercase}
.ar-death p{margin:4px 0 0;font-family:ui-monospace,monospace;color:var(--dim)}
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
  const tr = ui.root.querySelector(".kit-tl") ?? hud
  const tags = el("div", "ar-tags"), feedBox = el("div", "ar-feed")
  hud.prepend(tags)
  hud.append(feedBox)

  // ---- the standings
  let board = null
  const rows = new Map()
  const standings = (actors, title = "Standings") => {
    if (!board) { board = el("div", "ar-board kit-glass"); board.append(el("div", "head", title)); tr.prepend(board) }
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
      const hp = el("span", "hp off"); hp.append(el("i")); t.append(hp)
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
      const show = a.alive && !(a.camo && !a.isPlayer) && s.visible && s.x > -40 && s.x < w + 40 && s.y > -40 && s.y < h + 40
      t.style.display = show ? "flex" : "none"
      if (!show) continue
      t.style.transform = `translate(${s.x}px,${s.y}px) translate(-50%,-100%)`
      if (t._name !== a.name) { t.children[1].textContent = a.name; t._name = a.name }
      const tag = a.tag == null ? "" : String(a.tag)
      if (t._tag !== tag) { t.firstChild.textContent = tag; t._tag = tag }
      // Health, once it matters: hurt, or in a game with guns.
      const k = a.hp / a.maxHp, hpOn = k < 0.999 || !!a.weapon
      if (t._hp !== k || t._hpOn !== hpOn) { t.children[2].classList.toggle("off", !hpOn); t.children[2].firstChild.style.transform = `scaleX(${Math.max(0, k)})`; t._hp = k; t._hpOn = hpOn }
    }
    for (const [a, t] of tagged) if (!actors.includes(a)) { t.remove(); tagged.delete(a) }
    // Markers: on the thing when it's on screen, at the screen's edge pointing to it when not.
    for (const m of marks) {
      const p = m.target, x = p?.view?.x ?? p?.x, z = p?.view?.z ?? p?.z
      if (!Number.isFinite(x) || p?.removed || m.o.hidden) { m.el.style.display = "none"; continue }
      const s = stage.worldToScreen({ x, y: m.o.height ?? 2.5, z })
      // The edges, kept clear of the clock and the board at the top and the vitals at the bottom.
      const pad = 34, top = 76, bottom = 96
      const inside = s.visible && s.x > pad && s.x < w - pad && s.y > top && s.y < h - bottom
      m.el.style.display = "flex"
      m.el.classList.toggle("edge", !inside)
      let sx = s.x, sy = s.y
      if (!inside) {
        let dx = s.x - w / 2, dy = s.y - h / 2
        if (!s.visible) { dx = -dx; dy = -dy }
        const k = Math.min((w / 2 - pad) / Math.abs(dx || 1e-6), (dy < 0 ? h / 2 - top : h / 2 - bottom) / Math.abs(dy || 1e-6))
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

  // ---- the vitals: health with a lagging bar, then a slot each for the gun, the dash, the ability
  const vitals = (game) => {
    const c = game.combat
    const box = el("div", "ar-vit")
    const hpRow = el("div", "ar-hp"), bar = el("div", "bar"), lag = el("i", "lag"), fill = el("i", "fill"), num = el("span", "num")
    bar.append(lag, fill); hpRow.append(bar, num)
    const slots = el("div", "ar-slots")
    const slot = (cls, label, key) => { const s = el("div", `ar-slot ${cls}`), i = el("i"); s.append(i, el("b", "", label), el("small", "", key)); slots.append(s); return { s, i, b: s.children[1] } }
    const showHp = c.on || game.rules.hp === true
    const gun = c.on ? slot("gun", "", "LMB") : null
    const dash = slot("", "Dash", "Space")
    const ab = Object.keys(c.abilities).length ? slot("", "", "Q") : null
    if (showHp) box.append(hpRow)
    box.append(slots)
    hud.append(box)
    const cross = el("div", "ar-cross"); ui.root.append(cross)
    const death = el("div", "ar-death"), dh = el("h2", "", "Down"), dp = el("p"); death.append(dh, dp); hud.append(death)
    let mouse = false, lastHp = 1
    addEventListener("pointermove", (e) => { if (e.pointerType !== "mouse") return; mouse = true; cross.style.transform = `translate(${e.clientX}px,${e.clientY}px)` })
    const cool = (o, left, total, active) => {
      o.i.style.transform = `scaleY(${total > 0 ? Math.min(1, left / total) : 0})`
      o.s.classList.toggle("ready", left <= 0)
      o.s.classList.toggle("active", !!active)
    }
    return {
      update() {
        const p = game.player
        const k = Math.max(0, p.hp / p.maxHp)
        if (k !== lastHp) { fill.style.transform = lag.style.transform = `scaleX(${k})`; num.textContent = String(Math.ceil(p.hp)); hpRow.classList.toggle("low", k < 0.35); lastHp = k }
        if (gun) { const w = c.arm.weapon(p); gun.b.textContent = w?.name ?? ""; cool(gun, p.fireCd ?? 0, w?.cooldown ?? 0) }
        cool(dash, p.dashCd, p.dashCooldown, p.dashing)
        if (ab) { const a = c.arm.ability(p); ab.b.textContent = a?.name ?? ""; cool(ab, p.abilCd ?? 0, a?.cooldown ?? 0, (p.abilT ?? 0) > 0) }
        cross.style.display = mouse && c.on && game.phase === "play" ? "block" : "none"
        const down = !p.alive && game.phase === "play"
        death.style.display = down ? "block" : "none"
        if (down) dp.textContent = p.lastHitBy && p.lastHitBy !== p ? `by ${p.lastHitBy.name}` : ""
      },
    }
  }

  return { standings, feed, mark, place, big, results, clear, vitals, get board() { return board } }
}
