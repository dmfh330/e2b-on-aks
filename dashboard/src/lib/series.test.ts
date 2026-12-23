import { describe, expect, test } from "bun:test";
import { nearestIndex, withGaps } from "./series";

describe("withGaps", () => {
  test("keeps evenly spaced samples, including jitter", () => {
    const points = [{ t: 0 }, { t: 30 }, { t: 60 }, { t: 120 }, { t: 150 }];
    expect(withGaps(points)).toEqual(points);
  });

  test("breaks the line where samples are missing", () => {
    const points = [{ t: 0 }, { t: 30 }, { t: 60 }, { t: 600 }, { t: 630 }];
    expect(withGaps(points).map((p) => p.t)).toEqual([0, 30, 60, 90, 600, 630]);
  });

  test("handles empty and very short input", () => {
    expect(withGaps([])).toEqual([]);
    expect(withGaps([{ t: 5 }, { t: 500 }])).toEqual([{ t: 5 }, { t: 500 }]);
  });
});

describe("nearestIndex", () => {
  test("matches across different sample intervals", () => {
    expect(nearestIndex([0, 30, 60], 40)).toBe(1);
    expect(nearestIndex([0, 30, 60], 60)).toBe(2);
    expect(nearestIndex([0, 30, 60], 1000)).toBe(2);
  });

  test("returns -1 without values or a target", () => {
    expect(nearestIndex([], 10)).toBe(-1);
    expect(nearestIndex([0, 30], Number.NaN)).toBe(-1);
  });
});
