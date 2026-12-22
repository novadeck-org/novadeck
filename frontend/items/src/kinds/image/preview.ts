import wasm from "@discourse/jxr/codec/dec/jxr_dec.wasm?url"

// Limit automatic reads in the taskbar and folder grid, as the runner does for the grid.
export const maxStillBytes = 32 * 1024 * 1024

// A small compressed file can still ask for a huge bitmap. Check the dimensions before
// decoding a streamed image, including a JPEG XR tile the folder loads automatically.
const fits = (width: number, height: number, megapixels: number): boolean =>
  width > 0 &&
  height > 0 &&
  width <= 32768 &&
  height <= 32768 &&
  width * height <= megapixels * 1024 * 1024

export const pngSize = (data: DataView): { width: number; height: number } | undefined => {
  if (
    data.byteLength < 24 ||
    data.getUint32(0) !== 0x89504e47 ||
    data.getUint32(4) !== 0x0d0a1a0a ||
    data.getUint32(12) !== 0x49484452
  )
    return undefined
  return { width: data.getUint32(16), height: data.getUint32(20) }
}

export const isJxr = (data: DataView): boolean =>
  data.byteLength >= 4 && data.getUint32(0) === 0x4949bc01

// JPEG XR stores offsets in a little-endian directory. Check what the decoder will
// allocate from the WMPHOTO stream itself, including a separate alpha plane.
export const jxrFits = (data: DataView): boolean => {
  if (data.byteLength < 8 || !isJxr(data)) return false
  const directory = data.getUint32(4, true)
  if (directory + 2 > data.byteLength) return false
  const count = data.getUint16(directory, true)
  if (directory + 2 + count * 12 > data.byteLength) return false
  let image = false
  for (let i = 0; i < count; i++) {
    const field = directory + 2 + i * 12
    const tag = data.getUint16(field, true)
    if (tag !== 0xbcc0 && tag !== 0xbcc2) continue
    const start = data.getUint32(field + 8, true)
    if (
      start + 16 > data.byteLength ||
      data.getUint32(start) !== 0x574d5048 ||
      data.getUint32(start + 4) !== 0x4f544f00
    )
      return false
    const short = (data.getUint8(start + 10) & 0x80) !== 0
    if (!short && start + 20 > data.byteLength) return false
    const width = short ? data.getUint16(start + 12) : data.getUint32(start + 12)
    const height = short ? data.getUint16(start + 14) : data.getUint32(start + 16)
    if (!fits(width + 1, height + 1, 32)) return false
    if (tag === 0xbcc0) image = true
  }
  return image
}

const decodeJxr = (bytes: ArrayBuffer, signal: AbortSignal): Promise<Blob | null> =>
  new Promise((resolve) => {
    const worker = new Worker(new URL("./jxr-worker.ts", import.meta.url), { type: "module" })
    const finish = (result: Blob | null) => {
      clearTimeout(timer)
      signal.removeEventListener("abort", stop)
      worker.terminate()
      resolve(result)
    }
    const stop = () => finish(null)
    const timer = setTimeout(stop, 30_000)
    signal.addEventListener("abort", stop, { once: true })
    worker.addEventListener("error", stop)
    worker.addEventListener("messageerror", stop)
    worker.addEventListener("message", (event: MessageEvent<Blob | null>) => finish(event.data))
    worker.postMessage({ bytes, wasm: new URL(wasm, location.href).href }, [bytes])
  })

export const imagePreview = async (blob: Blob, signal: AbortSignal): Promise<Blob | null> => {
  if (signal.aborted) return null
  if (blob.type === "image/jxr") {
    const bytes = await blob.arrayBuffer()
    return !signal.aborted && jxrFits(new DataView(bytes)) ? decodeJxr(bytes, signal) : null
  }
  const size = pngSize(new DataView(await blob.slice(0, 24).arrayBuffer()))
  return size && fits(size.width, size.height, 128) ? blob : null
}

// Keep a small raster for both the tile and Quick look, with the original measurements
// for the latter. The full-size picture is only kept while its pane is open.
export const imageStill = async (blob: Blob, signal: AbortSignal) => {
  const png = await imagePreview(blob, signal)
  if (!png || signal.aborted) return null
  const size = pngSize(new DataView(await png.slice(0, 24).arrayBuffer()))
  if (!size) return null
  const scale = Math.min(1, 960 / Math.max(size.width, size.height))
  const width = Math.max(1, Math.round(size.width * scale))
  const height = Math.max(1, Math.round(size.height * scale))
  const bitmap = await createImageBitmap(png, { resizeWidth: width, resizeHeight: height })
  try {
    if (signal.aborted) return null
    const canvas = new OffscreenCanvas(width, height)
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0)
    return {
      blob: await canvas.convertToBlob({ type: "image/webp", quality: 0.9 }),
      dimensions: size,
    }
  } finally {
    bitmap.close()
  }
}
