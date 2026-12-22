import decode, { init } from "@discourse/jxr/decode.js"

// This worker sees one file. Terminating it frees the decoder's heap, including after
// a bad file, and cancels work when the person moves on to another image.
const convert = async (bytes: ArrayBuffer, wasm: string): Promise<Blob> => {
  await init({ locateFile: () => wasm })
  const image = await decode(bytes)
  const canvas = new OffscreenCanvas(image.width, image.height)
  canvas.getContext("2d")!.putImageData(image, 0, 0)
  return canvas.convertToBlob()
}

self.addEventListener(
  "message",
  async ({ data }: MessageEvent<{ bytes: ArrayBuffer; wasm: string }>) => {
    const png = await convert(data.bytes, data.wasm).catch(() => null)
    // eslint-disable-next-line unicorn/require-post-message-target-origin -- This dedicated worker has only its owner.
    self.postMessage(png)
  },
)
