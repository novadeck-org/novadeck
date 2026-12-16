import type { MessagingProfile } from "@novadeck/harness-core/harness"

// What the plugin should return for Novadeck deliveries (shape TBD; probes will pin this).
const deliver = (delivery: string): string => `${JSON.stringify({ deliver: delivery })}\n`

/**
 * How Grok Build takes part in agents' messaging through Novadeck's plugin. Payload shapes are not
 * probed yet; events follow Cursor hook names mapped to Novadeck relay events in `plugin.ts`.
 */
export const messaging: MessagingProfile = {
  exitCommands: ["/exit", "/quit"],
  asks: { Stop: "stop", UserPromptSubmit: "prompt", PostToolUse: "tool" },
  silent: { "*": "{}\n" },
  stop: deliver,
  prompt: deliver,
  call: deliver,
  reinjectPerCall: false,
  root: "binding",
  lasting: ["stop", "prompt", "tool"],
  silentOnFailure: false,
  // Escape only parks the scrollback; Shift+X dismisses the card and the turn goes on with
  // a declined answer (user-guide/03-keyboard-shortcuts.md). setAside Send puts the words
  // through the free-text row (`chat: "field"`); setAside Stop presses Shift+X.
  questionEscape: "skips",
  questionDismiss: "X",
  promptsInBackground: true,
  toolsAtTurnStart: false,
}