import { describe, expect, it } from "vitest";
import { leavingShift, nextShift, shiftPeriod, shiftPeriods } from "../src/modules/shopfloor/handover.rules";

const day = { id: "D", code: "D", startTime: "07:00", endTime: "19:00", breaks: [], weekdays: [1, 2, 3, 4, 5, 6, 7] };
const night = { id: "N", code: "N", startTime: "19:00", endTime: "07:00", breaks: [], weekdays: [1, 2, 3, 4, 5, 6, 7] };
const local = (d: string, hm: string) => new Date(`${d}T${hm}:00`);

describe("shift handover rules", () => {
  const periods = shiftPeriods("2026-12-14", "2026-12-16", [day, night], []);

  it("puts a night shift on the day it starts", () => {
    expect(shiftPeriod("2026-12-15", night)).toEqual({ start: local("2026-12-15", "19:00"), end: local("2026-12-16", "07:00") });
  });

  it("the leaving shift is the one running, else the last that ended", () => {
    expect(leavingShift(periods, local("2026-12-15", "18:30"))).toMatchObject({ day: "2026-12-15", shiftId: "D" });
    expect(leavingShift(periods, local("2026-12-16", "02:00"))).toMatchObject({ day: "2026-12-15", shiftId: "N" });
    // Closed day: the last shift that ended hands over.
    const closed = shiftPeriods("2026-12-14", "2026-12-16", [day], [{ day: "2026-12-16", kind: "CLOSED", shiftIds: [] }]);
    expect(leavingShift(closed, local("2026-12-16", "10:00"))).toMatchObject({ day: "2026-12-15", shiftId: "D" });
    expect(leavingShift([], local("2026-12-16", "10:00"))).toBeNull();
  });

  it("the next shift is the first one starting after it", () => {
    const d = leavingShift(periods, local("2026-12-15", "18:30"))!;
    expect(nextShift(periods, d)).toMatchObject({ day: "2026-12-15", shiftId: "N" });
    const n = leavingShift(periods, local("2026-12-16", "02:00"))!;
    expect(nextShift(periods, n)).toMatchObject({ day: "2026-12-16", shiftId: "D" });
  });
});
