import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
import { openSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { setTimeout as delay } from "node:timers/promises"
import { promisify } from "node:util"

import { app, BrowserWindow, dialog, ipcMain, nativeImage, screen } from "electron"

import { ComputerGuard } from "../../src/main/computer/guard.ts"
import { InputPages } from "../../src/main/computer/input-pages.ts"

const [binary, desktop, output] = process.argv.slice(-3)
// Only an explicit workflow step on a GitHub-hosted runner has a disposable real desktop.
const hosted =
  process.env.RUNNER_ENVIRONMENT === "github-hosted" && process.env.COMPUTER_SMOKE_HOSTED === "1"
if (desktop === "x11") app.disableHardwareAcceleration()
let cover
const windows = new InputPages(
  ipcMain,
  () =>
    BrowserWindow.getAllWindows()
      .filter((window) => window !== cover)
      .map((window) => window.webContents),
  () => true,
)
const guard = new ComputerGuard(app, windows)
ipcMain.handle("smoke:round-trip", () => true)
const page = `<!doctype html>
<style>
  body { display: grid; justify-items: center; gap: 30px; padding: 45px; font: 20px sans-serif }
  button { width: 200px; height: 80px; background: #fa13b3; border: 0 }
  input { font: inherit }
</style>
<button aria-label="Focus the field"></button>
<input readonly><section hidden>Terminal view</section>
<script>
  const button = document.querySelector("button")
  const field = document.querySelector("input")
  let clicks = 0, wheels = 0, keys = 0, allowed = 0
  let agentClicks = 0, agentWheels = 0, agentDrags = 0, agentKeys = 0, delivered = 0
  const { computerActing, computerRefused, trackComputer, onComputerDrain, roundTrip } = window.novadeck
  onComputerDrain(async () => {await roundTrip()})
  const answer = () => {
    if (computerActing()) computerRefused("Only the person can answer this request.")
    else allowed++
  }
  button.onclick = () => {
    if (window.ask) return answer()
    if (computerActing()) {
      agentClicks++
      document.querySelector("section").hidden = false
    }
    clicks++
    field.readOnly = false
    field.focus()
  }
  window.onmousemove = (event) => {
    if (computerActing() && event.buttons === 1) agentDrags++
  }
  let agentDrop = ""
  window.prepareDrop = () => {
    button.draggable = true
    button.ondragstart = (event) => event.dataTransfer.setData("text/plain", "deck")
    field.ondragover = (event) => event.preventDefault()
    field.ondrop = (event) => {
      event.preventDefault()
      if (computerActing()) agentDrop = event.dataTransfer.getData("text/plain")
    }
    const center = (node) => {
      const rect = node.getBoundingClientRect()
      return rect.y + rect.height / 2
    }
    return center(field) - center(button)
  }
  window.askForApproval = () => {
    window.ask = true
    button.draggable = false
    button.removeAttribute("aria-label")
    button.textContent = "Allow"
    button.focus()
  }
  window.onwheel = () => {
    if (computerActing()) agentWheels++
    wheels++
  }
  window.onkeydown = (event) => {
    keys++
    if (computerActing()) {
      agentKeys++
      trackComputer(roundTrip().then(() => {delivered++}))
    }
    if (window.ask && event.key === "Enter") answer()
  }
  window.seen = () => ({ clicks, wheels, keys, text: field.value, allowed, agentDrop,
    agentClicks, agentKeys, agentWheels, agentDrags, delivered, view: !document.querySelector("section").hidden })
</script>`

// Read the helper's screenshot in its own pixel coordinates, even on a scaled display.
// The button has no text or border. Look for its longest horizontal run of pink.
const target = ({ png, mime, width, height }, name) => {
  const bytes = Buffer.from(png, "base64")
  assert.ok(mime === "image/png" || mime === "image/jpeg")
  if (process.platform === "linux" || hosted) {
    writeFileSync(join(output, name + (mime === "image/jpeg" ? ".jpg" : ".png")), bytes)
  }
  const picture = nativeImage.createFromBuffer(bytes)
  assert.deepEqual(picture.getSize(), { width, height })
  assert.ok(Math.max(width, height) <= 1536)
  const pixels = picture.toBitmap()
  let first, last
  for (let y = 0; y < height; y++) {
    let run = 0
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const pink = pixels[i + 2] > 220 && pixels[i + 1] < 48 && Math.abs(pixels[i] - 179) < 30
      run = pink ? run + 1 : 0
      if (run >= 20 && (!first || run >= first.run)) {
        if (!first || run > first.run) first = { x, y, run }
        last = y
      }
    }
  }
  assert.ok(first && last - first.y > 5, `${name}: no pink button in the screenshot`)
  return {
    point: { x: first.x - Math.floor(first.run / 2), y: Math.floor((first.y + last) / 2) },
    width,
    height,
  }
}

const test = async (window) => {
  const child = spawn(binary, [], {
    stdio: ["pipe", "pipe", openSync(join(output, "helper.log"), "w")],
  })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const stop = () => child.kill()
  const options = (kind) => ({ kind, deadline: Date.now() + 18000, stop })
  let id = 0
  const send = async (op, data = {}) => {
    if (process.platform !== "linux" && !["open", "screenshot", "close"].includes(op)) {
      assert.ok(window.isFocused(), "The smoke window lost focus. Stopping input.")
    }
    console.log(`> ${op}`, data.text?.length > 100 ? data.text.length : data)
    child.stdin.write(JSON.stringify({ id: ++id, op, ...data }) + "\n")
    const { value } = await lines.next()
    assert.ok(value, `The helper exited during ${op}. Check helper.log.`)
    const reply = JSON.parse(value)
    assert.equal(reply.id, id, `${op}: unexpected reply or event ${reply.event}`)
    assert.ok(reply.ok, `${op}: ${reply.code}: ${reply.message}`)
    return reply
  }
  const seen = () => window.webContents.executeJavaScript("seen()")
  const capture = async (name) => target(await send("screenshot"), name)
  const timer = setTimeout(() => {
    console.error(`Timed out at request ${id}. Check helper.log.`)
    stop()
    app.exit(1)
  }, 60000)
  try {
    const [opened] = await Promise.all([
      send("open"),
      process.platform === "linux" &&
        process.env.SMOKE_PORTAL &&
        promisify(execFile)("/usr/bin/python3", [process.env.SMOKE_PORTAL]),
    ])
    const expected = {
      GNOME: "wayland-portal",
      KDE: "wayland-portal",
      darwin: "macos",
      win32: "windows",
    }
    assert.equal(opened.system, expected[desktop] ?? desktop)
    console.log("Opened", opened.system, opened.screen)
    window.focus()
    // A cold GPU process can leave a mapped window blank until the first frame.
    await window.webContents.executeJavaScript(
      "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))",
    )
    await delay(700)
    const { point, width, height } = await capture("before")
    if (process.platform !== "linux") {
      // A similarly coloured patch in another app must never become the test target.
      const display = screen.getPrimaryDisplay().bounds
      const bounds = window.getContentBounds()
      // On Retina the screenshot can have more pixels than open reported in points.
      const x = display.x + (point.x * display.width) / width - bounds.x
      const y = display.y + (point.y * display.height) / height - bounds.y
      assert.ok(
        await window.webContents.executeJavaScript(
          `document.elementFromPoint(${x}, ${y}) === document.querySelector("button")`,
        ),
        "The pink button must be visible on the primary display.",
      )
    }
    const click = () => send("click", { ...point, button: "left", count: 1 })
    const type = () => send("type", { text: "deck" })
    const wheel = () => send("scroll", { ...point, down: 1, right: 0 })
    const ordinary = async (name, count) => {
      await click()
      await delay(150)
      await type()
      await wheel()
      await capture(name)
      const state = await seen()
      console.log(name, state)
      assert.equal(state.clicks, count)
      assert.equal(state.text, "deck".repeat(count))
      assert.ok(state.wheels >= count)
      return state
    }

    await ordinary("ordinary", 1)
    await guard.run(click, options("click"))
    await guard.run(type, options("type"))
    await guard.run(wheel, options("scroll"))
    await capture("acting")
    const marked = await seen()
    assert.equal(marked.view, true)
    assert.equal(marked.agentClicks, 1)
    assert.equal(marked.agentKeys, 4)
    assert.equal(marked.text, "deckdeck")
    assert.ok(marked.agentWheels > 0)
    assert.equal(marked.delivered, 4)
    await ordinary("after", 3)
    if (desktop === "darwin") {
      // The drop stays inside the test page. Convert the field offset from
      // logical points to pixels in the latest screenshot, including on Retina.
      const offset = await window.webContents.executeJavaScript("prepareDrop()")
      const toY = point.y + Math.round((offset * height) / screen.getPrimaryDisplay().bounds.height)
      await guard.run(() => send("drag", { ...point, toX: point.x, toY }), options("drag"))
      assert.equal((await seen()).agentDrop, "deck", "The page missed the agent's drop")
      await window.webContents.executeJavaScript("askForApproval()")
      await assert.rejects(guard.run(click, options("click")), /Only the person/)
      await assert.rejects(
        guard.run(() => send("key", { keys: "Enter" }), options("key")),
        /Only the person/,
      )
      assert.equal((await seen()).allowed, 0, "The agent answered a personal request")
    }
    if (desktop === "x11") {
      await guard.run(
        () => send("drag", { ...point, toX: point.x + 60, toY: point.y + 80 }),
        options("drag"),
      )
      assert.ok((await seen()).agentDrags > 0)
      const text = "a".repeat(8188) + "END\n"
      const typeText = (part) => send("type", { text: part })
      const paste = (value) =>
        guard.type(value, typeText, options("type"), () => send("check", { text: value }))
      const beforeCheck = id
      await assert.rejects(paste("a".repeat(255) + "\n" + "b".repeat(43) + "👍"), /👍/)
      assert.equal(id, beforeCheck + 1, "The helper received input before rejecting the paste")
      await window.webContents.executeJavaScript("window.ask = true")
      await assert.rejects(guard.run(click, options("click")), /Only the person/)
      const before = await seen()
      // Keep the main thread busy as X11 queues the entire paste, including Enter.
      const busy = setInterval(() => {
        const until = performance.now() + 50
        while (performance.now() < until) {
          /* simulate synchronous work */
        }
      }, 100)
      try {
        await assert.rejects(paste(text), /Only the person/)
        await assert.rejects(
          guard.run(() => typeText(text), options("type")),
          /Only the person/,
        )
      } finally {
        clearInterval(busy)
      }
      await delay(500)
      const after = await seen()
      assert.equal(after.allowed, 0)
      assert.equal(after.keys - before.keys, after.agentKeys - before.agentKeys)
      assert.equal(after.delivered, after.agentKeys)
      assert.ok(after.agentKeys - before.agentKeys >= text.length * 2)
      console.log("Agent keys delivered with no approvals", after.agentKeys)
    }
    if (desktop === "GNOME") {
      // A covered window may get neither frames nor foreground timers.
      const measure = async (label) => {
        await delay(500)
        const times = []
        for (let i = 0; i < 5; i++) {
          const start = performance.now()
          // eslint-disable-next-line no-await-in-loop -- Measure one action at a time.
          await guard.run(() => send("move", { x: point.x + i, y: point.y }), options("move"))
          times.push(Math.round(performance.now() - start))
        }
        console.log(label, "action times (ms)", times)
      }
      await measure("Visible")
      cover = new BrowserWindow({ show: false, frame: false })
      await cover.loadURL("data:text/html,<body style='background:grey'>")
      cover.maximize()
      cover.show()
      await measure("Covered")
      await assert.rejects(capture("covered"), /no pink button/)
      cover.destroy()
      window.minimize()
      await measure("Minimized")
      await assert.rejects(capture("minimized"), /no pink button/)
    }
    await send("close")
    if (desktop === "x11" || desktop === "darwin") {
      assert.equal((await send("open")).system, opened.system)
      if (desktop === "darwin") {
        const beforeCheck = await seen()
        await send("check", { text: "Zażółć 👍" })
        await capture("reopened")
        assert.deepEqual(await seen(), beforeCheck, "Text preflight sent input")
      }
      await send("close")
    }
    console.log(`PASS: ${desktop} captured the window and marked agent input without blocking it.`)
  } finally {
    clearTimeout(timer)
    child.stdin.end()
    if (child.exitCode === null && !child.signalCode) {
      const kill = setTimeout(() => child.kill("SIGKILL"), 2000)
      await once(child, "exit")
      clearTimeout(kill)
    }
  }
}

const main = async () => {
  await app.whenReady()
  if (process.platform !== "linux" && !hosted) {
    const choice = await dialog.showMessageBox({
      buttons: ["Cancel", "Run test"],
      message:
        desktop === "darwin"
          ? "Capture your primary screen and test clicks, typing, scrolling and a text drop?"
          : "Capture your primary screen and send clicks, typing and scrolling?",
      detail:
        "Close other apps and leave the mouse and keyboard alone during the test. Screenshots stay in memory.",
      defaultId: 0,
      cancelId: 0,
    })
    if (!choice.response) throw new Error("Smoke test cancelled.")
  }
  const window = new BrowserWindow({
    width: 520,
    height: 330,
    show: false,
    frame: false,
    webPreferences: { preload: join(__dirname, "preload.cjs") },
  })
  await Promise.all([
    once(window, "ready-to-show"),
    window.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(page)),
  ])
  window.show()
  await test(window)
}
main().then(
  () => app.exit(0),
  (error) => {
    console.error(error)
    app.exit(1)
  },
)
