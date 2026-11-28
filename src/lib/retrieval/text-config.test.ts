import { describe, expect, it } from "vitest"
import { STORED_TSV_CONFIG, textSearchConfigFor } from "./text-config"

describe("textSearchConfigFor", () => {
  it("maps ISO codes, regional variants and underscores to Postgres configs", () => {
    expect(textSearchConfigFor("de")).toBe("german")
    expect(textSearchConfigFor("en-GB")).toBe("english")
    expect(textSearchConfigFor("pt_BR")).toBe("portuguese")
    expect(textSearchConfigFor(" FR ")).toBe("french")
    expect(textSearchConfigFor("nb")).toBe("norwegian")
  })

  it("accepts a Postgres config name and falls back to simple for unknown or missing languages", () => {
    expect(textSearchConfigFor("spanish")).toBe("spanish")
    expect(textSearchConfigFor("ja")).toBe("simple")
    expect(textSearchConfigFor("zh-CN")).toBe("simple")
    expect(textSearchConfigFor("klingon")).toBe("simple")
    expect(textSearchConfigFor(null)).toBe("simple")
    expect(textSearchConfigFor("")).toBe("simple")
  })

  it("knows which configuration the stored tsvector column uses", () => {
    expect(STORED_TSV_CONFIG).toBe("german")
  })
})
