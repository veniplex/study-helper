import { createTranslator } from "next-intl"
import { describe, expect, it } from "vitest"
import de from "../../../messages/de.json"
import en from "../../../messages/en.json"
import { placeText } from "./locator-text"

const tEn = createTranslator({
  locale: "en",
  messages: en,
  namespace: "topics",
}) as unknown as Parameters<typeof placeText>[1]
const tDe = createTranslator({
  locale: "de",
  messages: de,
  namespace: "topics",
}) as unknown as Parameters<typeof placeText>[1]

describe("placeText", () => {
  it("words a slide in both languages", () => {
    expect(placeText("slide 13", tEn)).toBe("slide 13")
    expect(placeText("slide 13", tDe)).toBe("Folie 13")
  })

  it("words page ranges", () => {
    expect(placeText("pp. 4–5", tEn)).toBe("pp. 4 to 5")
    expect(placeText("p. 4", tDe)).toBe("S. 4")
  })

  it("keeps timestamps as clock times and unknown labels as stored", () => {
    expect(placeText("12:30", tDe)).toBe("12:30")
    expect(placeText("Chapter 3", tEn)).toBe("Chapter 3")
    expect(placeText(null, tEn)).toBeNull()
  })
})
