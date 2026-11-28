import { describe, expect, it } from "vitest"
import { strToU8, zipSync } from "fflate"
import { OFFICE_ZIP_LIMITS, safeUnzip, ZipLimitError } from "./zip"

const LIMITS = { maxEntries: 10, maxTotalBytes: 1024 * 1024, maxEntryBytes: 512 * 1024 }

/** A zip whose one entry inflates to `size` zero bytes but costs a few KB. */
function bomb(name: string, size: number): Uint8Array {
  return zipSync({ [name]: [new Uint8Array(size), { level: 9 }] })
}

describe("safeUnzip", () => {
  it("extracts only the included entries", () => {
    const zip = zipSync({
      "ppt/slides/slide1.xml": strToU8("<a:t>one</a:t>"),
      "ppt/media/image1.png": strToU8("not needed"),
      "docProps/app.xml": strToU8("x"),
    })
    const out = safeUnzip(zip, {
      limits: LIMITS,
      include: (n) => /^ppt\/slides\/slide\d+\.xml$/.test(n),
    })
    expect(Object.keys(out)).toEqual(["ppt/slides/slide1.xml"])
    expect(new TextDecoder().decode(out["ppt/slides/slide1.xml"])).toBe("<a:t>one</a:t>")
  })

  it("never inflates entries that are not included", () => {
    const zip = zipSync({
      "a.xml": strToU8("fine"),
      "b.bin": [strToU8("filler ".repeat(500)), { level: 9 }],
    })
    // Corrupt b.bin's deflate stream: inflating it would throw.
    const second = indexOfSecondHeader(zip)
    const nameLen = zip[second + 26]! | (zip[second + 27]! << 8)
    const extraLen = zip[second + 28]! | (zip[second + 29]! << 8)
    const dataStart = second + 30 + nameLen + extraLen
    for (let i = 0; i < 8; i++) zip[dataStart + i] = 0xff
    expect(() => safeUnzip(zip, { limits: LIMITS, include: () => true })).toThrow()
    const out = safeUnzip(zip, { limits: LIMITS, include: (n) => n === "a.xml" })
    expect(Object.keys(out)).toEqual(["a.xml"])
  })

  it("rejects an honest bomb from the central directory, before inflating anything", () => {
    const zip = bomb("ppt/slides/slide1.xml", 64 * 1024 * 1024)
    expect(zip.length).toBeLessThan(200 * 1024)
    const started = Date.now()
    expect(() => safeUnzip(zip, { limits: LIMITS })).toThrow(ZipLimitError)
    // Inflating 64 MB would take far longer than reading a central directory.
    expect(Date.now() - started).toBeLessThan(500)
  }, 30_000)

  it("rejects a header that lies about the uncompressed size, by counting real output", () => {
    const zip = bomb("ppt/slides/slide1.xml", 64 * 1024 * 1024)
    // Patch the declared uncompressed size to 1000 bytes in local and central header.
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
    for (let i = 0; i < zip.length - 4; i++) {
      const sig = view.getUint32(i, true)
      if (sig === 0x04034b50) view.setUint32(i + 22, 1000, true)
      if (sig === 0x02014b50) view.setUint32(i + 24, 1000, true)
    }
    expect(() => safeUnzip(zip, { limits: LIMITS })).toThrow(ZipLimitError)
  }, 30_000)

  it("rejects an archive with too many entries", () => {
    const files: Record<string, Uint8Array> = {}
    for (let i = 0; i < 11; i++) files[`f${i}.xml`] = strToU8("x")
    expect(() => safeUnzip(zipSync(files), { limits: LIMITS })).toThrow(/too many files/)
  })

  it("counts only the entries countsTowardLimit accepts", () => {
    const files: Record<string, Uint8Array> = {}
    for (let i = 0; i < 20; i++) files[`__MACOSX/f${i}`] = strToU8("x")
    files["real.txt"] = strToU8("y")
    const out = safeUnzip(zipSync(files), {
      limits: LIMITS,
      include: (n) => !n.startsWith("__MACOSX/"),
      countsTowardLimit: (n) => !n.startsWith("__MACOSX/"),
    })
    expect(Object.keys(out)).toEqual(["real.txt"])
  })

  it("handles empty and stored (uncompressed) entries", () => {
    const zip = zipSync({ "a.txt": [strToU8("stored"), { level: 0 }], "b.txt": new Uint8Array(0) })
    const out = safeUnzip(zip, { limits: OFFICE_ZIP_LIMITS })
    expect(new TextDecoder().decode(out["a.txt"])).toBe("stored")
    expect(out["b.txt"]?.length ?? 0).toBe(0)
  })
})

function indexOfSecondHeader(zip: Uint8Array): number {
  let found = 0
  for (let i = 0; i < zip.length - 4; i++) {
    if (zip[i] === 0x50 && zip[i + 1] === 0x4b && zip[i + 2] === 0x03 && zip[i + 3] === 0x04) {
      if (++found === 2) return i
    }
  }
  throw new Error("second local header not found")
}
