import { describe, expect, it } from "../../test"
import { jxrFits, pngSize } from "./preview"

// A single image offset in the JPEG XR directory and the start of its codestream.
const header = (short: boolean) => {
  const view = new DataView(new ArrayBuffer(52))
  view.setUint32(0, 0x4949bc01)
  view.setUint32(4, 8, true)
  view.setUint16(8, 1, true)
  view.setUint16(10, 0xbcc0, true)
  view.setUint32(18, 32, true)
  view.setUint32(32, 0x574d5048)
  view.setUint32(36, 0x4f544f00)
  if (short) view.setUint8(42, 0x80)
  return view
}

describe("Image size checks before decoding", () => {
  it("checks short and long JPEG XR sizes, stored as the last pixel index", () => {
    const short = header(true)
    short.setUint16(44, 8191)
    short.setUint16(46, 4095)
    expect(jxrFits(short)).toBe(true)
    short.setUint16(46, 4096)
    expect(jxrFits(short)).toBe(false)
    const long = header(false)
    long.setUint32(44, 511)
    long.setUint32(48, 255)
    expect(jxrFits(long)).toBe(true)
    long.setUint32(48, 0xffffffff)
    expect(jxrFits(long)).toBe(false)
  })

  it("refuses a truncated or misdirected JPEG XR directory", () => {
    const data = header(true)
    for (let length = 0; length < 48; length++)
      expect(jxrFits(new DataView(data.buffer, 0, length))).toBe(false)
    data.setUint32(18, 0xffffffff, true)
    expect(jxrFits(data)).toBe(false)
    data.setUint32(4, 0xffffffff, true)
    expect(jxrFits(data)).toBe(false)
  })

  it("reads PNG dimensions only from the PNG header", () => {
    const data = new DataView(new ArrayBuffer(24))
    data.setUint32(16, 5000)
    data.setUint32(20, 3200)
    expect(pngSize(data)).toBeUndefined()
    data.setUint32(0, 0x89504e47)
    data.setUint32(4, 0x0d0a1a0a)
    data.setUint32(8, 13)
    data.setUint32(12, 0x49484452)
    expect(pngSize(data)).toEqual({ width: 5000, height: 3200 })
  })
})
