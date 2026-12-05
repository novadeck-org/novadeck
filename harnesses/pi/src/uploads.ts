// The names of a JPEG's file, as browsers give each the type `image/jpeg`.
const jpeg = new Set(["jpg", "jpeg", "jpe", "jfif", "pjpeg", "pjp"])

/**
 * An image's type by its file's name, as the runner saves a pasted or dropped file in its uploads
 * folder (`<data>/uploads/<uuid>/<name>`): a PNG, JPEG, GIF or WebP, as the runner reads an image
 * back (`transcript-images.ts`), whatever the extension's case. A file keeps its own name, and the
 * chat takes an image by the type the browser gives it, which is `image/jpeg` for each of
 * `jpeg`'s other names too (`photo.jfif`, as Chrome and Edge save one on Windows): those are JPEGs
 * here as well, or the chat's image would never show as attached. Any other file, such as a text
 * file dropped on the terminal, is none: its path stays the person's words, as Claude Code, Codex,
 * Antigravity and opencode leave a path that is no image. Both the box (box.ts) and the transcript
 * (transcripts.ts) read a pasted path by this, so the two agree.
 */
export const imageMime = (name: string): string | null => {
  const extension = /\.([A-Za-z0-9]+)"?$/.exec(name)?.[1]?.toLowerCase()
  return extension === "png"
    ? "image/png"
    : extension !== undefined && jpeg.has(extension)
      ? "image/jpeg"
      : extension === "gif"
        ? "image/gif"
        : extension === "webp"
          ? "image/webp"
          : null
}
