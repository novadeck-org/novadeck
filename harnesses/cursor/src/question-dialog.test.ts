import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import type { RequestFacts } from "@novadeck/harness-core/dialogs"
import { describe, expect, it } from "vitest"

import { questions } from "./question-dialog.js"

const here = dirname(fileURLToPath(import.meta.url))
const fixture = readFileSync(join(here, "fixtures/cursor.question.txt"), "utf8")
  .split("\n")
  .map((row) => row.replace(/\n$/, ""))

const request: RequestFacts = {
  kind: "question",
  tool: "ask_user_question",
  input: {
    questions: [
      {
        id: "Color",
        prompt: "Which color should the button be?",
        allow_multiple: false,
        options: [
          { id: "Blue", label: "Blue" },
          { id: "Green", label: "Green" },
        ],
      },
    ],
  },
  cwd: null,
  home: null,
}

describe("Grok Build's ask_user_question card", () => {
  it("reads the probed card as a questions dialog", () => {
    const read = questions(fixture, request)
    expect(read?.dialog).toEqual({
      type: "questions",
      chat: "field",
      questions: [
        {
          id: "Color",
          header: "Color",
          question: "Which color should the button be?",
          options: [
            { id: "Blue", label: "Blue", description: null },
            { id: "Green", label: "Green", description: null },
          ],
          multiSelect: false,
          text: true,
        },
      ],
    })
    expect(read?.keys({ type: "questions", dialog: "q", answers: [{ question: "Color", options: ["Green"] }] })).toEqual([
      { press: "2" },
      { press: "\r" },
    ])
    expect(
      read?.keys({
        type: "questions",
        dialog: "q",
        answers: [{ question: "Color", options: [], text: "Purple" }],
      }),
    ).toEqual([
      { press: "z" },
      { type: "Purple" },
      expect.objectContaining({ why: "the typed answer on the free-text row" }),
      { press: "\r" },
    ])
    expect(read?.keys({ type: "chat", dialog: "q", text: "Why blue?" })).toEqual([
      { press: "z" },
      { type: "Why blue?" },
      expect.objectContaining({ why: "the typed answer on the free-text row" }),
      { press: "\r" },
    ])
  })

  it("refuses a card that is not this call's prompt", () => {
    expect(
      questions(fixture, {
        ...request,
        input: {
          questions: [
            {
              id: "Color",
              prompt: "Which size?",
              options: [
                { id: "Blue", label: "Blue" },
                { id: "Green", label: "Green" },
              ],
            },
          ],
        },
      }),
    ).toBeUndefined()
  })
})
