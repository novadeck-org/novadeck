// The title screen with a loadout, after NIGHTHAUL's menu: the round plays behind a dark panel on
// the left, the game's name with a glitch, its tagline, a card for each weapon and ability on
// offer, how to play, and the button that starts. Resolves once the person starts; their pick
// goes to game.combat.loadout (and stays for next time).
// Words come from src/game.js (name, tagline, controls, how) and src/world.js title:
// { kicker: "Sector 9 // live", button: "Jack in", how: [["Siphon", "Stand in a green ring"], …] }.
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e }
const hex = (n) => "#" + (Number(n) >>> 0).toString(16).padStart(6, "0").slice(-6)

const CSS = `
.lo{position:absolute;inset:0;overflow-y:auto;display:flex;flex-direction:column;justify-content:safe center;gap:20px;padding:32px clamp(16px,6vw,96px);pointer-events:auto;font-family:"Chakra Petch","Rajdhani","Segoe UI",system-ui,sans-serif;color:#e9e6ff;
  background:linear-gradient(90deg,rgba(6,2,16,.94) 0%,rgba(6,2,16,.72) 34%,rgba(6,2,16,0) 68%);--line:rgba(120,110,220,.32);--dim:#8f89b8;--panel:rgba(10,6,24,.74)}
.lo>*{width:min(560px,100%);flex-shrink:0}
.lo .kick{font-family:ui-monospace,"Share Tech Mono",monospace;font-size:12px;letter-spacing:.22em;color:var(--b);text-transform:uppercase}
.lo h1{font-size:clamp(44px,8vw,96px);font-weight:700;letter-spacing:.03em;line-height:1;color:#fff;text-shadow:0 0 28px color-mix(in srgb,var(--b) 40%,transparent);margin:4px 0 8px;position:relative;display:inline-block;width:auto;max-width:100%;text-transform:uppercase}
.lo h1::before,.lo h1::after{content:attr(data-text);position:absolute;inset:0;pointer-events:none;mix-blend-mode:screen}
.lo h1::before{color:var(--b);animation:lo-ga 3.7s infinite steps(1)}
.lo h1::after{color:var(--a);animation:lo-gb 2.9s infinite steps(1)}
@keyframes lo-ga{0%,100%{transform:translate(-2px,0);clip-path:inset(0);opacity:.55}42%{transform:translate(-9px,1px);clip-path:inset(12% 0 61% 0);opacity:1}45%{transform:translate(6px,-1px);clip-path:inset(70% 0 8% 0)}48%{transform:translate(-2px,0);clip-path:inset(0);opacity:.55}}
@keyframes lo-gb{0%,100%{transform:translate(2px,0);clip-path:inset(0);opacity:.55}61%{transform:translate(10px,0);clip-path:inset(48% 0 31% 0);opacity:1}64%{transform:translate(-5px,1px);clip-path:inset(5% 0 82% 0)}67%{transform:translate(2px,0);clip-path:inset(0);opacity:.55}}
.lo .tag{font-size:17px;color:#c9c4ee;max-width:440px;line-height:1.45}
.lo .pan{background:var(--panel);border:1px solid var(--line);backdrop-filter:blur(9px);-webkit-backdrop-filter:blur(9px);clip-path:polygon(14px 0,100% 0,100% calc(100% - 14px),calc(100% - 14px) 100%,0 100%,0 14px);position:relative;padding:20px;display:flex;flex-direction:column;gap:14px}
.lo .pan::before{content:"";position:absolute;left:14px;right:0;top:0;height:2px;background:linear-gradient(90deg,var(--b),transparent 40%,transparent 60%,var(--a))}
.lo .grp{display:flex;flex-direction:column;gap:6px}
.lo .grp>span{font-size:10px;letter-spacing:.3em;color:var(--dim);font-weight:600;text-transform:uppercase}
.lo .cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px}
.lo .card{background:rgba(255,255,255,.025);border:1px solid var(--line);text-align:left;padding:9px 10px;display:flex;flex-direction:column;gap:3px;color:inherit;font:inherit;cursor:pointer;transition:background .12s,border-color .12s,transform .12s}
.lo .card b{font-size:14px;letter-spacing:.12em;text-transform:uppercase}
.lo .card span{font-size:11.5px;line-height:1.35;color:var(--dim)}
.lo .card:hover{border-color:color-mix(in srgb,var(--b) 60%,transparent);transform:translateY(-1px)}
.lo .card.on{border-color:var(--b);background:linear-gradient(160deg,color-mix(in srgb,var(--b) 18%,transparent),color-mix(in srgb,var(--a) 7%,transparent));box-shadow:inset 0 -2px 0 var(--b)}
.lo .card.on b{color:var(--b)}
.lo .card.on span{color:#cfcbee}
.lo .go{align-self:flex-start;border:0;font:inherit;font-weight:700;letter-spacing:.24em;font-size:18px;padding:13px 34px;color:#06020f;text-transform:uppercase;cursor:pointer;
  background:linear-gradient(100deg,var(--b),color-mix(in srgb,var(--b) 50%,#fff) 45%,var(--a));clip-path:polygon(12px 0,100% 0,100% calc(100% - 12px),calc(100% - 12px) 100%,0 100%,0 12px);transition:filter .12s,transform .12s}
.lo .go:hover,.lo .go:focus-visible{filter:brightness(1.2);transform:translateY(-1px);outline:none}
.lo .how{list-style:none;display:flex;flex-direction:column;gap:5px;font-size:13px;color:#b6b0de;padding:0;margin:0}
.lo .how b{display:inline-block;min-width:86px;letter-spacing:.14em;color:var(--b);text-transform:uppercase;margin-right:6px}
.lo .how li:nth-child(2) b{color:var(--a)}
.lo .keys{margin-top:6px;color:var(--dim);font-size:12px;line-height:2}
.lo kbd{font-family:ui-monospace,monospace;font-size:11px;border:1px solid var(--line);border-bottom-width:2px;padding:1px 6px;margin:0 4px 0 0;color:#e9e6ff;background:rgba(0,0,0,.4)}
.lo .keys span{margin-right:12px;white-space:nowrap}
.lo.leave{opacity:0;transition:opacity .35s}
@media (max-width:620px){.lo{background:rgba(6,2,16,.82);justify-content:flex-start}.lo .cards{grid-template-columns:1fr}}
@media (max-height:560px){.lo{padding-block:12px;gap:10px}.lo h1{font-size:44px}.lo .card span{display:none}.lo .pan{padding:12px;gap:8px}}
@media (prefers-reduced-motion:reduce){.lo h1::before,.lo h1::after{display:none}}
`

const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(`kit.${k}`)) ?? d } catch { return d } },
  set: (k, v) => { try { localStorage.setItem(`kit.${k}`, JSON.stringify(v)) } catch {} },
}

// "WASD move" → a key cap and its words.
const control = (text) => {
  const s = el("span")
  const m = /^(\S+)\s+(.*)$/.exec(text)
  if (!m) { s.textContent = text; return s }
  s.append(el("kbd", "", m[1]), document.createTextNode(m[2]))
  return s
}

export const loadout = (ui, game, title, audio) => {
  if (!document.getElementById("kit-loadout-style")) { const s = el("style"); s.id = "kit-loadout-style"; s.textContent = CSS; document.head.append(s) }
  const words = title.words ?? {}
  const look = game.stage.look ?? {}
  const root = el("div", "lo")
  root.style.setProperty("--a", hex(look.accent ?? 0xff2bd6))
  root.style.setProperty("--b", hex(look.accent2 ?? 0x19e6ff))
  const head = el("header")
  head.append(el("p", "kick", words.kicker ?? `${game.rules.bots ?? 5} rivals · ${Math.round((game.rules.roundSeconds ?? 120) / 60)} minute round`))
  const h1 = el("h1", "", title.name)
  h1.dataset.text = title.name
  head.append(h1)
  if (title.tagline) head.append(el("p", "tag", title.tagline))
  root.append(head)

  const pan = el("div", "pan")
  const c = game.combat
  const pickRow = (label, table, key) => {
    const keys = Object.keys(table)
    if (!keys.length) return
    const saved = store.get(key)
    if (keys.includes(saved)) c.loadout[key] = saved
    const grp = el("div", "grp"), cards = el("div", "cards")
    grp.append(el("span", "", label), cards)
    for (const k of keys) {
      const b = el("button", "card")
      b.type = "button"
      b.append(el("b", "", table[k].name), el("span", "", table[k].desc ?? ""))
      b.classList.toggle("on", c.loadout[key] === k)
      b.addEventListener("click", () => {
        c.loadout[key] = k
        store.set(key, k)
        for (const o of cards.children) o.classList.toggle("on", o === b)
        audio?.play("ui_click", { volume: 0.6 })
      })
      b.addEventListener("mouseenter", () => audio?.play("ui_hover", { volume: 0.4 }))
      cards.append(b)
    }
    pan.append(grp)
  }
  pickRow(game.words.weapon ?? "Weapon", c.weapons, "weapon")
  pickRow(game.words.ability ?? "Ability", c.abilities, "ability")
  const go = el("button", "go", words.button ?? "Deploy")
  go.type = "button"
  pan.append(go)
  root.append(pan)

  const how = el("ol", "how")
  for (const line of words.how ?? game.rules.how ?? []) {
    const li = el("li")
    if (Array.isArray(line)) li.append(el("b", "", line[0]), document.createTextNode(line[1] ?? ""))
    else li.textContent = line
    how.append(li)
  }
  const controls = title.controls ?? ["WASD move", "Mouse aim & fire", "J fire", "Space dash", "Q ability"]
  const keys = el("li", "keys")
  for (const t of controls) keys.append(control(t))
  how.append(keys)
  root.append(how)
  ui.root.append(root)
  ui.root.classList.add("has-overlay")
  setTimeout(() => go.focus({ preventScroll: true }), 50)

  return new Promise((resolve) => {
    const done = () => {
      removeEventListener("keydown", onKey, true)
      ui.root.classList.remove("has-overlay")
      audio?.play("ui_click")
      root.classList.add("leave")
      setTimeout(() => root.remove(), 400)
      resolve(c.loadout)
    }
    const onKey = (e) => { if (e.code === "Enter") { e.preventDefault(); e.stopPropagation(); done() } }
    go.addEventListener("click", done)
    addEventListener("keydown", onKey, true)
  })
}
