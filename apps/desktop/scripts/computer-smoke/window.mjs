import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
import { openSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { setTimeout as delay } from "node:timers/promises"
import { promisify } from "node:util"

import { app, BrowserWindow, dialog, ipcMain, nativeImage, screen } from "electron"

import { guardDrops } from "../../src/main/computer/drops.ts"
import { ComputerGuard } from "../../src/main/computer/guard.ts"

const [binary, desktop, output] = process.argv.slice(-3)
// Only an explicit workflow step on a GitHub-hosted runner has a disposable real desktop.
const hosted =
  process.env.RUNNER_ENVIRONMENT === "github-hosted" && process.env.COMPUTER_SMOKE_HOSTED === "1"
if (desktop === "x11") app.disableHardwareAcceleration()
const guard = new ComputerGuard(app)
guardDrops(app, ipcMain, guard, join(__dirname, "guard-drops.cjs"))
const page = `<!doctype html>
<style>
  body { display: grid; justify-items: center; gap: 30px; padding: 45px; font: 20px sans-serif }
  button { width: 200px; height: 80px; background: #fa13b3; border: 0 }
  input { font: inherit }
</style>
<button aria-label="Focus the field"></button>
<input readonly>
<script>
  const button = document.querySelector("button")
  const field = document.querySelector("input")
  let clicks = 0, wheels = 0, keys = 0
  button.onclick = () => {
    clicks++
    field.readOnly = false
    field.focus()
  }
  window.onwheel = () => wheels++
  window.onkeydown = () => keys++
  window.seen = () => ({ clicks, wheels, keys, text: field.value })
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

    const before = await ordinary("ordinary", 1)
    const clickResult = await guard.run(click, options("click"))
    const typeResult = await guard.run(type, options("type"))
    const scrollResult = await guard.scroll(
      point,
      (x, y) => send("move", { x, y }),
      wheel,
      options("scroll"),
    )
    await capture("guarded")
    const blocked = [clickResult.blocked, typeResult.blocked, scrollResult.blocked]
    console.log("Guard refused click, typing and scroll", blocked)
    assert.deepEqual(await seen(), before, "Input reached the page with the guard on")
    assert.ok(
      blocked.every((n) => n > 0),
      "The guard missed an action",
    )
    const after = await ordinary("after", 2)
    if (desktop === "x11") {
      const text = "a".repeat(8188) + "END\n"
      const typeText = (part) => send("type", { text: part })
      const paste = (value) =>
        guard.type(value, typeText, options("type"), () => send("check", { text: value }))
      const beforeCheck = id
      await assert.rejects(paste("a".repeat(255) + "\n" + "b".repeat(43) + "👍"), /👍/)
      assert.equal(id, beforeCheck + 1, "The helper received input before rejecting the paste")
      const chunked = await paste(text)
      assert.equal(chunked.blocked, 256, "Typing continued past the first blocked chunk")
      // Even if the helper queues every key at once, wait for the full Electron backlog.
      const raw = await guard.run(() => typeText(text), options("type"))
      assert.ok(raw.blocked >= text.length)
      await delay(500)
      assert.deepEqual(await seen(), after, "Keys escaped the guard, possibly including Enter")
      window.hide()
      await drops(() => send("drag", { x: 160, y: 80, toX: 640, toY: 80 }), options)
    }
    await send("close")
    if (desktop === "x11" || desktop === "darwin") {
      assert.equal((await send("open")).system, opened.system)
      if (desktop === "darwin") {
        await send("check", { text: "Zażółć 👍" })
        await capture("reopened")
        assert.deepEqual(await seen(), after, "Text preflight sent input")
      }
      await send("close")
    }
    console.log(`PASS: ${desktop} captured the window and delivered input only outside the guard.`)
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

// Xvfb has no window manager. Source and target are 600 pixels apart on a
// 1920-wide desktop, with input coordinates scaled to a screenshot width of 1536.
const drops = async (drag, options) => {
  const source = spawn(
    process.execPath,
    [
      "--no-sandbox",
      "--ozone-platform=x11",
      "--user-data-dir=" + join(app.getPath("home"), "source"),
      join(__dirname, "source.cjs"),
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  )
  try {
    await once(source.stdout, "data")
    await dropTarget(false, drag, options)
    await dropTarget(true, drag, options)
  } finally {
    source.kill()
  }
}

const url = (html) => "data:text/html," + encodeURIComponent(html)
const dropTarget = async (pane, drag, options) => {
  const window = new BrowserWindow({
    x: 600,
    y: 0,
    width: 500,
    height: 300,
    frame: false,
    webPreferences: { webviewTag: pane },
  })
  const fieldUrl = url('<textarea id="field" style="width:95%;height:260px"></textarea>')
  try {
    const attached = pane && once(window.webContents, "did-attach-webview")
    await window.loadURL(
      pane
        ? url(
            `<webview partition="persist:pages" style="width:100%;height:100%" src="${fieldUrl}"></webview>`,
          )
        : fieldUrl,
    )
    const contents = attached ? (await attached)[1] : window.webContents
    const value = () => contents.executeJavaScript("document.querySelector('textarea').value")
    await delay(500)
    // An X11 drag can miss. Prove the same gesture inserts text without the guard.
    for (let i = 0; i < 5; i++) {
      // eslint-disable-next-line no-await-in-loop -- Retry only if the previous drag missed.
      await drag()
      // eslint-disable-next-line no-await-in-loop -- Let Chromium deliver the drop.
      await delay(350)
      // eslint-disable-next-line no-await-in-loop -- Check each attempt.
      if (await value()) break
    }
    assert.equal(await value(), "DROPPED")
    await contents.executeJavaScript("document.querySelector('textarea').value = ''")
    let blocked = 0
    for (let i = 0; i < 3; i++) {
      // eslint-disable-next-line no-await-in-loop -- Drag one item at a time.
      blocked += (await guard.run(drag, options("drag"))).blocked
      // eslint-disable-next-line no-await-in-loop -- Wait for any late drop.
      await delay(350)
    }
    assert.ok(blocked > 0, "No drag reached the guard")
    assert.equal(await value(), "", "A drop reached Novadeck")
    console.log("Blocked drag events", pane ? "page pane" : "window", blocked)
  } finally {
    window.destroy()
  }
}

const main = async () => {
  await app.whenReady()
  if (process.platform !== "linux" && !hosted) {
    const choice = await dialog.showMessageBox({
      buttons: ["Cancel", "Run test"],
      message: "Capture your primary screen and send clicks, typing and scrolling?",
      detail:
        "Close other apps and leave the mouse and keyboard alone during the test. Screenshots stay in memory.",
      defaultId: 0,
      cancelId: 0,
    })
    if (!choice.response) throw new Error("Smoke test cancelled.")
  }
  const window = new BrowserWindow({ width: 520, height: 330, show: false, frame: false })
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
