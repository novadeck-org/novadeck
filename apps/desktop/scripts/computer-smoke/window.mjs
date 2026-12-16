import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
import { openSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { setTimeout as delay } from "node:timers/promises"
import { promisify } from "node:util"

import { app, BrowserWindow, dialog, nativeImage, screen } from "electron"

const [binary, desktop, output] = process.argv.slice(-3)
// Only an explicit workflow step on a GitHub-hosted runner has a disposable real desktop.
const hosted =
  process.env.RUNNER_ENVIRONMENT === "github-hosted" && process.env.COMPUTER_SMOKE_HOSTED === "1"
const testDrop = desktop === "win32" || desktop === "darwin"
if (desktop === "x11") app.disableHardwareAcceleration()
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
  window.prepareDrop = () => {
    button.draggable = true
    button.ondragstart = (event) => event.dataTransfer.setData("text/plain", "deck")
    // Give the native drag several motion events over the drop target.
    field.style.height = "110px"
    field.ondragover = (event) => event.preventDefault()
    window.dropped = new Promise((resolve) => {
      field.ondrop = (event) => {
        event.preventDefault()
        resolve(event.dataTransfer.getData("text/plain"))
      }
    })
    // Starting at the previous click position can count as a triple click
    // and select text instead of starting a drag.
    const source = button.getBoundingClientRect()
    const rect = field.getBoundingClientRect()
    return { startX: source.x + source.width * 0.75, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  }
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
    // A console window would cover the target and steal its keyboard focus.
    windowsHide: true,
    stdio: ["pipe", "pipe", openSync(join(output, "helper.log"), "w")],
  })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const stop = () => child.kill()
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
      // Retina screenshots can contain more pixels than the screen has points.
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

    await ordinary("first", 1)
    await ordinary("second", 2)
    if (testDrop) {
      const field = await window.webContents.executeJavaScript("prepareDrop()")
      const bounds = window.getContentBounds()
      const display = screen.getPrimaryDisplay().bounds
      const screenX = (x) => Math.round(((bounds.x + x - display.x) * width) / display.width)
      const toY = Math.round(((bounds.y + field.y - display.y) * height) / display.height)
      await send("drag", { x: screenX(field.startX), y: point.y, toX: screenX(field.x), toY })
      const dropped = await Promise.race([
        window.webContents.executeJavaScript("window.dropped"),
        delay(3000, null),
      ])
      assert.equal(dropped, "deck", "The page missed the drop")
    }
    await send("close")
    if (desktop === "x11" || desktop === "darwin") {
      assert.equal((await send("open")).system, opened.system)
      if (desktop === "darwin") {
        await capture("reopened")
        await window.webContents.executeJavaScript("document.querySelector('input').select()")
        await send("type", { text: "Zażółć 👍" })
        await capture("typed")
        assert.equal((await seen()).text, "Zażółć 👍")
      }
      await send("close")
    }
    console.log(`PASS: ${desktop} captured the window and clicked, typed and scrolled in it.`)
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
      message: testDrop
        ? "Capture your primary screen and test clicks, typing, scrolling and a text drop?"
        : "Capture your primary screen and send clicks, typing and scrolling?",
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
