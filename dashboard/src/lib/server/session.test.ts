import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { FLOW, SESSION, entraConfig, principal, principalFromClaims, seal, unseal, type Principal } from "./session";
import { allowed } from "./http";

const env = {
  DASHBOARD_AUTH_MODE: "entra",
  DASHBOARD_ENTRA_TENANT_ID: "11111111-1111-4111-8111-111111111111",
  DASHBOARD_ENTRA_CLIENT_ID: "22222222-2222-4222-8222-222222222222",
  DASHBOARD_ORIGIN: "https://dashboard.example.invalid",
  DASHBOARD_SESSION_KEY: "test".repeat(12),
  DASHBOARD_TOKEN: "test-only",
};
const previous = { ...process.env };
beforeEach(() => { Object.assign(process.env, env); });
afterEach(() => {
  for (const key of Object.keys(env)) {
    if (previous[key] === undefined) delete process.env[key];
    else process.env[key] = previous[key];
  }
});

describe("Entra access", () => {
  test("only the configured tenant, client and assigned roles qualify", () => {
    const { tenant, client, issuer } = entraConfig();
    const claims = { tid: tenant, iss: issuer, aud: client, sub: "example", roles: ["Operator", "Viewer"],
      exp: Math.floor(Date.now() / 1000) + 60 };
    expect(principalFromClaims(claims)?.role).toBe("Operator");
    expect(principalFromClaims(claims)?.actor).not.toContain("example");
    for (const change of [{ roles: [] }, { roles: ["Admin"] }, { tid: "other" }, { iss: "other" },
      { aud: "other" }, { sub: "" }, { exp: 0 }]) expect(principalFromClaims({ ...claims, ...change })).toBeNull();
  });

  test("a short-lived session is distinct from the sign-in transaction", async () => {
    const cookie = await seal(SESSION, { role: "Viewer", actor: "sample" }, 60);
    const req = new NextRequest(env.DASHBOARD_ORIGIN, { headers: { cookie: `${SESSION}=${cookie}` } });
    expect(await principal(req)).toEqual({ mode: "entra", actor: "sample", role: "Viewer" });
    expect(await unseal(FLOW, cookie)).toBeNull();
    expect(await unseal(SESSION, await seal(SESSION, {}, -1))).toBeNull();
    process.env.DASHBOARD_SESSION_KEY = "next".repeat(12);
    expect(await principal(req)).toBeNull();
  });

  test("token mode is exclusive", async () => {
    const req = new Request(env.DASHBOARD_ORIGIN, { headers: { authorization: `Bearer ${env.DASHBOARD_TOKEN}` } });
    expect(await principal(req)).toBeNull();
    process.env.DASHBOARD_AUTH_MODE = "token";
    expect((await principal(req))?.role).toBe("Administrator");
  });

  test("permission levels and write origins are enforced together", () => {
    const viewer: Principal = { mode: "entra", role: "Viewer", actor: "sample" };
    const op = { ...viewer, role: "Operator" } as const;
    const admin = { ...viewer, role: "Administrator" } as const;
    const read = new Request(env.DASHBOARD_ORIGIN);
    const write = new Request(env.DASHBOARD_ORIGIN, { method: "POST", headers: { origin: env.DASHBOARD_ORIGIN } });
    expect(allowed(viewer, read)).toBe(true);
    expect(allowed(viewer, write, "Operator")).toBe(false);
    expect(allowed(op, read, "Administrator")).toBe(false);
    expect(allowed(op, write, "Operator")).toBe(true);
    expect(allowed(op, write)).toBe(false);
    expect(allowed(admin, write)).toBe(true);
    expect(allowed(admin, new Request(env.DASHBOARD_ORIGIN, { method: "POST" }))).toBe(false);
  });
});
