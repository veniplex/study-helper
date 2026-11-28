import { describe, expect, it } from "vitest"
import { localDayKey, localDayWindow, resolveZone, shiftDayKey, startOfLocalDay } from "./day"

const H = 3_600_000
const hours = (w: { start: Date; end: Date }) => (w.end.getTime() - w.start.getTime()) / H

describe("localDayWindow", () => {
  it("Berlin, ordinary winter day (UTC+1)", () => {
    const w = localDayWindow("Europe/Berlin", new Date("2026-11-28T23:30:00Z"))
    expect(w.dayKey).toBe("2026-11-29") // already tomorrow in Berlin
    expect(w.start.toISOString()).toBe("2026-11-28T23:00:00.000Z")
    expect(w.end.toISOString()).toBe("2026-11-29T23:00:00.000Z")
  })

  it("Berlin, DST start (23 h) and end (25 h)", () => {
    const spring = localDayWindow("Europe/Berlin", new Date("2026-03-29T12:00:00Z"))
    expect(spring.start.toISOString()).toBe("2026-03-28T23:00:00.000Z")
    expect(spring.end.toISOString()).toBe("2026-03-29T22:00:00.000Z")
    expect(hours(spring)).toBe(23)
    const autumn = localDayWindow("Europe/Berlin", new Date("2026-10-25T12:00:00Z"))
    expect(autumn.start.toISOString()).toBe("2026-10-24T22:00:00.000Z")
    expect(hours(autumn)).toBe(25)
  })

  it("Los Angeles (behind UTC) in the evening is still today", () => {
    const w = localDayWindow("America/Los_Angeles", new Date("2026-11-29T05:00:00Z"))
    expect(w.dayKey).toBe("2026-11-28")
    expect(w.start.toISOString()).toBe("2026-11-28T08:00:00.000Z")
    expect(hours(localDayWindow("America/Los_Angeles", new Date("2026-03-08T20:00:00Z")))).toBe(23)
  })

  it("zones far ahead (+14) and behind (−11), and half-hour offsets", () => {
    const kiri = localDayWindow("Pacific/Kiritimati", new Date("2026-11-28T11:00:00Z"))
    expect(kiri.dayKey).toBe("2026-11-29")
    expect(kiri.start.toISOString()).toBe("2026-11-28T10:00:00.000Z")
    const pago = localDayWindow("Pacific/Pago_Pago", new Date("2026-11-28T10:00:00Z"))
    expect(pago.dayKey).toBe("2026-11-27")
    expect(pago.start.toISOString()).toBe("2026-11-27T11:00:00.000Z")
    const kolkata = localDayWindow("Asia/Kolkata", new Date("2026-11-28T20:00:00Z"))
    expect(kolkata.dayKey).toBe("2026-11-29")
    expect(kolkata.start.toISOString()).toBe("2026-11-28T18:30:00.000Z")
  })

  it("a day whose midnight does not exist starts at the first existing instant", () => {
    // Chile springs forward at 00:00 → 01:00 (first Sunday of September 2026).
    const start = startOfLocalDay("2026-09-06", "America/Santiago")
    expect(localDayKey(start, "America/Santiago")).toBe("2026-09-06")
    expect(localDayKey(new Date(start.getTime() - 1), "America/Santiago")).toBe("2026-09-05")
    expect(start.toISOString()).toBe("2026-09-06T04:00:00.000Z") // 01:00 local, UTC−3
  })

  it("contains its own instant and is contiguous", () => {
    for (const tz of ["Europe/Berlin", "America/New_York", "Australia/Lord_Howe", "UTC"]) {
      const now = new Date("2026-04-05T14:00:00Z")
      const w = localDayWindow(tz, now)
      expect(w.start.getTime()).toBeLessThanOrEqual(now.getTime())
      expect(w.end.getTime()).toBeGreaterThan(now.getTime())
      expect(startOfLocalDay(shiftDayKey(w.dayKey, 1), tz).getTime()).toBe(w.end.getTime())
    }
  })

  it("falls back to the server zone for null or unknown zones", () => {
    const server = Intl.DateTimeFormat().resolvedOptions().timeZone
    expect(resolveZone(null)).toBe(server)
    expect(resolveZone("Mars/Olympus")).toBe(server)
    expect(localDayWindow("Mars/Olympus", new Date()).timeZone).toBe(server)
  })
})
