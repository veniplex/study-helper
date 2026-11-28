import { describe, expect, it } from "vitest"
import { DEFAULT_REMINDER_HOUR, localHour, reminderDue, usersDueNow } from "./reminder-time"

describe("reminder hour", () => {
  // 2026-07-01 05:30 UTC: 07:30 in Berlin (CEST), 22:30 the day before in Los Angeles, 14:30 in Tokyo.
  const at = new Date("2026-07-01T05:30:00Z")

  it("reads the local hour in the user's zone", () => {
    expect(localHour(at, "Europe/Berlin")).toBe(7)
    expect(localHour(at, "America/Los_Angeles")).toBe(22)
    expect(localHour(at, "Asia/Tokyo")).toBe(14)
  })

  it("is due once the local clock has reached the hour", () => {
    expect(reminderDue(at, "Europe/Berlin")).toBe(true)
    expect(reminderDue(new Date("2026-07-01T04:59:00Z"), "Europe/Berlin")).toBe(false)
    expect(reminderDue(at, "Asia/Tokyo")).toBe(false) // 14:30 is past the morning window
  })

  it("selects users across time zones and skips those already reminded for their local day", () => {
    const users = [
      { userId: "berlin", timeZone: "Europe/Berlin" },
      { userId: "la", timeZone: "America/Los_Angeles" },
      { userId: "tokyo", timeZone: "Asia/Tokyo" },
    ]
    const due = usersDueNow(users, at, new Set())
    // Berlin: 07:30, in the window. Los Angeles (22:30) and Tokyo (14:30) are past their morning.
    expect(due.map((d) => d.userId)).toEqual(["berlin"])
    expect(usersDueNow(users, at, new Set()).find((d) => d.userId === "berlin")!.dayKey).toBe("2026-07-01")
    expect(usersDueNow(users, at, new Set(["berlin|2026-07-01"])).map((d) => d.userId)).not.toContain("berlin")
  })

  it("a user in a zone where it is still night is not due, and becomes due later the same day", () => {
    const night = new Date("2026-07-01T10:00:00Z") // 03:00 in New York
    expect(reminderDue(night, "America/New_York")).toBe(false)
    expect(reminderDue(new Date("2026-07-01T11:00:00Z"), "America/New_York")).toBe(true) // 07:00 EDT
  })

  it("falls back to the server zone for none or an unknown zone", () => {
    const server = localHour(at, null)
    expect(localHour(at, "Not/AZone")).toBe(server)
    expect(reminderDue(at, undefined)).toBe(server >= DEFAULT_REMINDER_HOUR && server < DEFAULT_REMINDER_HOUR + 5)
  })

  it("handles the DST change: 07:00 local exists once, every day", () => {
    // Berlin springs forward on 2026-03-29: 05:00 UTC is 07:00 CEST.
    expect(reminderDue(new Date("2026-03-29T04:59:00Z"), "Europe/Berlin")).toBe(false)
    expect(reminderDue(new Date("2026-03-29T05:00:00Z"), "Europe/Berlin")).toBe(true)
    // The day before: UTC+1, 06:00 UTC is 07:00.
    expect(reminderDue(new Date("2026-03-28T05:59:00Z"), "Europe/Berlin")).toBe(false)
    expect(reminderDue(new Date("2026-03-28T06:00:00Z"), "Europe/Berlin")).toBe(true)
  })

  it("a tick later in the morning does not remind a user who was already reminded that local day", () => {
    const later = new Date("2026-07-01T08:00:00Z") // 10:00 in Berlin
    expect(usersDueNow([{ userId: "u", timeZone: "Europe/Berlin" }], later, new Set(["u|2026-07-01"]))).toEqual([])
    expect(usersDueNow([{ userId: "u", timeZone: "Europe/Berlin" }], later, new Set())).toEqual([{ userId: "u", dayKey: "2026-07-01" }])
    // ... but past local midnight the next day's reminder is a new key.
    const next = new Date("2026-07-02T05:30:00Z")
    expect(usersDueNow([{ userId: "u", timeZone: "Europe/Berlin" }], next, new Set(["u|2026-07-01"]))).toEqual([{ userId: "u", dayKey: "2026-07-02" }])
  })
})
