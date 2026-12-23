import { afterEach, describe, expect, test } from "bun:test";
import { extractBearer, isValidToken } from "./auth";

const original = process.env.DASHBOARD_TOKEN;
afterEach(() => {
  process.env.DASHBOARD_TOKEN = original;
});

describe("extractBearer", () => {
  test("reads the token of a Bearer header, case-insensitively and trimmed", () => {
    expect(extractBearer("Bearer abc123")).toBe("abc123");
    expect(extractBearer("bearer   abc123  ")).toBe("abc123");
    expect(extractBearer("BEARER abc")).toBe("abc");
  });

  test("ignores missing headers and other schemes", () => {
    expect(extractBearer(null)).toBeUndefined();
    expect(extractBearer("")).toBeUndefined();
    expect(extractBearer("Bearer")).toBeUndefined();
    expect(extractBearer("Basic dXNlcjpwYXNz")).toBeUndefined();
    expect(extractBearer("Token abc")).toBeUndefined();
  });

  test("requires the scheme at the start of the header", () => {
    expect(extractBearer("NotBearer abc")).toBeUndefined();
    expect(extractBearer("Basic dXNlcjpwYXNz Bearer abc")).toBeUndefined();
    expect(extractBearer(" Bearer abc")).toBeUndefined();
  });
});

describe("isValidToken", () => {
  test("accepts only the configured token", () => {
    process.env.DASHBOARD_TOKEN = "correct-horse-battery-staple";
    expect(isValidToken("correct-horse-battery-staple")).toBe(true);
    expect(isValidToken("correct-horse-battery-stapl")).toBe(false);
    expect(isValidToken("correct-horse-battery-staple!")).toBe(false);
    expect(isValidToken("CORRECT-HORSE-BATTERY-STAPLE")).toBe(false);
  });

  test("trims the configured token", () => {
    process.env.DASHBOARD_TOKEN = "  secret-token-value \n";
    expect(isValidToken("secret-token-value")).toBe(true);
  });

  test("rejects everything when no token is configured", () => {
    delete process.env.DASHBOARD_TOKEN;
    expect(isValidToken("anything")).toBe(false);
    process.env.DASHBOARD_TOKEN = "   ";
    expect(isValidToken("")).toBe(false);
    expect(isValidToken("   ")).toBe(false);
  });

  test("rejects a missing or empty candidate", () => {
    process.env.DASHBOARD_TOKEN = "secret-token-value";
    expect(isValidToken(undefined)).toBe(false);
    expect(isValidToken("")).toBe(false);
  });
});
