import { describe, expect, test } from "bun:test";
import { clientIp, isBlocked, recordFailure } from "./throttle";

describe("clientIp", () => {
  test("uses the entry added by the ingress, not one the client supplied", () => {
    expect(clientIp("1.1.1.1, 203.0.113.7")).toBe("203.0.113.7");
    expect(clientIp(null)).toBe("unknown");
  });
});

describe("throttle", () => {
  test("blocks an address after 20 failures until the window passes", () => {
    for (let i = 0; i < 19; i++) recordFailure("a", 1000);
    expect(isBlocked("a", 1000)).toBe(false);
    recordFailure("a", 1000);
    expect(isBlocked("a", 1000)).toBe(true);
    expect(isBlocked("b", 1000)).toBe(false);
    expect(isBlocked("a", 1000 + 5 * 60_000)).toBe(false);
  });
});
