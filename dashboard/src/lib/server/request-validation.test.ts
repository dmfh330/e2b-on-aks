import { describe, expect, test } from "bun:test";
import { egressReview } from "./egress-review";
import { parseSandboxId, UpstreamError } from "./http";
import { filter } from "./observability";
import { parseRange } from "./range";

function status(fn: () => unknown): number | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof UpstreamError ? e.status : -1;
  }
  return undefined;
}

async function asyncStatus(promise: Promise<unknown>): Promise<number | undefined> {
  try {
    await promise;
  } catch (e) {
    return e instanceof UpstreamError ? e.status : -1;
  }
  return undefined;
}

describe("parseRange", () => {
  test("turns a known range into a window ending now", () => {
    const before = Math.floor(Date.now() / 1000);
    const { range, start, end } = parseRange("6h");
    expect(range).toBe("6h");
    expect(end).toBeGreaterThanOrEqual(before);
    expect(end - start).toBe(6 * 3600);
    expect(parseRange(null).range).toBe("24h");
    expect(parseRange(null, "7d").range).toBe("7d");
  });

  test("rejects anything else with a 400", () => {
    for (const value of ["", "2h", "1d", "24H", "1h; DROP", "constructor"]) expect(status(() => parseRange(value))).toBe(400);
  });
});

describe("filter", () => {
  test("returns trimmed values and an empty string when absent", () => {
    const q = new URLSearchParams({ template: "  base  ", sandbox: "i1abc" });
    expect(filter(q, "template")).toBe("base");
    expect(filter(q, "sandbox")).toBe("i1abc");
    expect(filter(q, "service")).toBe("");
  });

  test("rejects control characters and overlong values", () => {
    expect(status(() => filter(new URLSearchParams({ sandbox: "a\u0000b" }), "sandbox"))).toBe(400);
    expect(status(() => filter(new URLSearchParams({ sandbox: "a\nb" }), "sandbox"))).toBe(400);
    expect(status(() => filter(new URLSearchParams({ sandbox: "x".repeat(201) }), "sandbox"))).toBe(400);
    expect(filter(new URLSearchParams({ sandbox: "x".repeat(200) }), "sandbox")).toHaveLength(200);
  });
});

describe("parseSandboxId", () => {
  test("accepts E2B sandbox IDs, with or without a client suffix", () => {
    expect(parseSandboxId("iah4n4ak25ajrx890k885")).toBe("iah4n4ak25ajrx890k885");
    expect(parseSandboxId("iah4n4ak25ajrx890k885-6532622b")).toBe("iah4n4ak25ajrx890k885-6532622b");
  });

  test("rejects anything that could change the upstream path", () => {
    for (const id of ["", "../nodes", "a/b", "a?b=1", "a b", "a%2F", "x".repeat(65)]) {
      expect(status(() => parseSandboxId(id))).toBe(400);
    }
  });
});

describe("egressReview input", () => {
  const now = () => Math.floor(Date.now() / 1000);
  const review = (params: Record<string, string>) => egressReview(new URLSearchParams(params));

  test("accepts only an exact hostname or IP address as destination", async () => {
    for (const destination of [
      "https://example.com",
      "example.com:443",
      "example.com/path",
      "exa mple.com",
      "-bad.example.com",
      "a..b",
      `${"a".repeat(64)}.com`,
      `${"a.".repeat(127)}com`,
    ]) {
      expect(await asyncStatus(review({ range: "1h", destination }))).toBe(400);
    }
  });

  test("requires a past window of at most 30 days", async () => {
    const t = now();
    const cases: Record<string, string>[] = [
      { start: String(t - 3600) },
      { end: String(t) },
      { start: String(t), end: String(t - 3600) },
      { start: String(t - 3600), end: String(t + 3600) },
      { start: String(t - 31 * 86400), end: String(t - 60) },
      { start: "0", end: String(t - 60) },
      { start: "1.5", end: String(t - 60) },
      { start: "abc", end: String(t - 60) },
      { range: "2h" },
    ];
    for (const params of cases) expect(await asyncStatus(review(params))).toBe(400);
  });
});
