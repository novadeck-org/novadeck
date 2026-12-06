// A sign-in code as the person types it: 16 of Crockford's base32 letters, shown in four groups
// of four. Dashes go in as they type; a pasted sign-in link is left whole, since the page reads
// the code out of it (`page.signIn` takes either).

const codeLength = 16
const groupLength = 4

// Whether what was typed is a whole link rather than a code.
export const isLink = (typed: string): boolean => /[:/#=]/.test(typed)

// What the code field shows for what was typed.
export const formatCode = (typed: string): string => {
  if (isLink(typed)) return typed.trim()
  const letters = typed
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .slice(0, codeLength)
  return (letters.match(new RegExp(`.{1,${groupLength}}`, "g")) ?? []).join("-")
}

// Whether there's enough to send: a whole code, or a link.
export const isComplete = (typed: string): boolean =>
  isLink(typed) || typed.replace(/-/g, "").length === codeLength
