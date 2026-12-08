import { http, HttpResponse } from "msw"
import { setupServer } from "msw/node"
import { afterAll, afterEach, beforeAll } from "vitest"

import { context, describe, expect, it } from "../test"
import { frameServed, viewerFrameUrl } from "./viewer-frame"

// The viewers' frame page: beside the app's, or over the tunnel, by the hash the page names,
// from the relay, which may be too old to have it.

const origin = "https://cc5gqlek2e2rhfy6rnliqgvlrp.novadeck.link"
const hash = "a".repeat(64)
const framePath = `/loader/viewer-frame/${hash}.html`

// A page at `/app/`, the tunnel form (naming its frame) or the app's own.
const pageOf = (frame?: string): Document =>
  new DOMParser().parseFromString(
    `<!doctype html><html><head><base href="${origin}/app/">${
      frame === undefined ? "" : `<meta name="novadeck-viewer-frame" content="${frame}">`
    }</head><body></body></html>`,
    "text/html",
  )

const asked: string[] = []
const server = setupServer()
beforeAll(() => server.listen({ onUnhandledFrame: "error" }))
afterEach(() => {
  server.resetHandlers()
  asked.splice(0)
})
afterAll(() => server.close())

const relayAnswers = (status: number) =>
  server.use(
    http.head(`${origin}${framePath}`, ({ request }) => {
      asked.push(request.method)
      return new HttpResponse(null, { status })
    }),
  )

describe("the viewers' frame page", () => {
  context("served with the app", () => {
    it("is beside the app's page, and there without asking", async () => {
      const page = pageOf()
      expect(viewerFrameUrl(page)).toBe(`${origin}/app/viewer-frame.html`)
      expect(await frameServed(page)).toBe(true)
      expect(asked).toEqual([])
    })
  })

  context("over the tunnel", () => {
    it("is where the page names it, on the relay", () => {
      expect(viewerFrameUrl(pageOf(framePath))).toBe(`${origin}${framePath}`)
    })

    it("is there where the relay has it, asked once a page", async () => {
      relayAnswers(200)
      const page = pageOf(framePath)
      expect(await frameServed(page)).toBe(true)
      expect(await frameServed(page)).toBe(true)
      expect(asked).toEqual(["HEAD"])
    })

    it("isn't, where the relay has no frame by that hash", async () => {
      relayAnswers(404)
      expect(await frameServed(pageOf(framePath))).toBe(false)
    })

    it("counts as there where the relay can't be reached, so the viewer says what went wrong", async () => {
      server.use(http.head(`${origin}${framePath}`, () => HttpResponse.error()))
      expect(await frameServed(pageOf(framePath))).toBe(true)
    })

    it("asks again after no answer, so a relay back up still says it has no frame", async () => {
      const page = pageOf(framePath)
      server.use(http.head(`${origin}${framePath}`, () => HttpResponse.error()))
      expect(await frameServed(page)).toBe(true)
      relayAnswers(404)
      expect(await frameServed(page)).toBe(false)
      expect(asked).toEqual(["HEAD"])
    })
  })
})
