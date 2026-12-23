import { beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { DbFilter } from "@/lib/types";

// A fake pg.Pool that records every query and answers catalog lookups for one table, public.users.
type Call = { text: string; values: unknown[] };
const calls: Call[] = [];
const poolOptions: Record<string, unknown>[] = [];
let rows: Record<string, unknown>[] = [];
let failWith: unknown;

const COLUMNS = [
  { name: "id", type: "integer", category: "N", nullable: false },
  { name: "email", type: "text", category: "S", nullable: true },
  { name: "created_at", type: "timestamp with time zone", category: "D", nullable: false },
  { name: 'odd"name', type: "text", category: "S", nullable: true },
];
// Extra credential columns, added by the redaction tests only.
let extraColumns: typeof COLUMNS = [];

function answer(text: string, values: unknown[]) {
  // Catalog lookups are scoped by bind parameters ($1 schema, $2 name; null for all tables). The fake knows public.users.
  const catalog = /pg_class|pg_attribute|pg_constraint|pg_indexes/.test(text);
  if (catalog && values.length === 2 && values[0] !== null && (values[0] !== "public" || values[1] !== "users")) return [];
  if (text.includes("FROM pg_class c JOIN pg_namespace")) {
    return [{ schema: "public", name: "users", relkind: "r", estimate: "3", comment: null }];
  }
  if (text.includes("FROM pg_attribute")) {
    return [...COLUMNS, ...extraColumns].map((c) => ({ schema: "public", table: "users", default: null, comment: null, ...c }));
  }
  if (text.includes("FROM pg_constraint")) {
    return [{ schema: "public", table: "users", type: "p", name: "users_pkey", cols: ["id"], fschema: null, ftable: null, fcols: null }];
  }
  if (text.includes("FROM pg_indexes")) return [];
  if (text.startsWith("SELECT count(*)")) return [{ n: String(rows.length) }];
  if (text.startsWith("SELECT *")) return rows;
  throw new Error(`unexpected query: ${text}`);
}

mock.module("pg", () => ({
  default: {
    types: { setTypeParser: () => {} },
    Pool: class {
      constructor(options: Record<string, unknown>) {
        poolOptions.push(options);
      }
      on() {}
      async query(text: string, values: unknown[] = []) {
        calls.push({ text, values });
        if (failWith && text.startsWith("SELECT *")) throw failWith;
        return { rows: answer(text, values) };
      }
    },
  },
}));

Object.assign(process.env, {
  E2B_API_URL: "http://api.example.invalid",
  E2B_ADMIN_TOKEN: "admin",
  E2B_API_KEY: "key",
  POSTGRES_CONNECTION_STRING: "postgresql://reader@db.example.invalid/e2b",
});

let db: typeof import("./db");
let UpstreamError: typeof import("./http").UpstreamError;
beforeAll(async () => {
  db = await import("./db");
  ({ UpstreamError } = await import("./http"));
});

beforeEach(() => {
  calls.length = 0;
  rows = [{ id: 1 }, { id: 2 }, { id: 3 }];
  failWith = undefined;
  extraColumns = [];
});

const base = { limit: 50, offset: 0, dir: "asc" as const, filters: [] as DbFilter[] };
const rowQuery = () => calls.find((c) => c.text.startsWith("SELECT *"))!;

async function rejection(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (e) {
    return e as InstanceType<typeof UpstreamError>;
  }
  throw new Error("expected the promise to reject");
}

describe("connection", () => {
  test("every session is read-only with a statement timeout", async () => {
    await db.dbRows("public", "users", base);
    expect(poolOptions).toHaveLength(1);
    expect(poolOptions[0].options).toContain("default_transaction_read_only=on");
    expect(poolOptions[0].options).toMatch(/statement_timeout=\d+/);
  });
});

describe("dbRows", () => {
  test("binds filter values as parameters and casts native types from the catalog", async () => {
    await db.dbRows("public", "users", { ...base, filters: [{ column: "id", op: "gte", value: "2" }] });
    const q = rowQuery();
    expect(q.text).toBe(`SELECT * FROM "public"."users" WHERE "id" >= $1::integer ORDER BY "id" LIMIT 51 OFFSET 0`);
    expect(q.values).toEqual(["2"]);
  });

  test("never puts a filter value into the SQL text", async () => {
    const value = `x'; DROP TABLE users; --`;
    await db.dbRows("public", "users", { ...base, filters: [{ column: "email", op: "eq", value }] });
    const q = rowQuery();
    expect(q.text).not.toContain("DROP");
    expect(q.text).toContain(`"email"::text = $1`);
    expect(q.values).toEqual([value]);
  });

  test("escapes LIKE wildcards in contains filters and search", async () => {
    await db.dbRows("public", "users", {
      ...base,
      search: " 50%_off ",
      filters: [{ column: "email", op: "not_contains", value: "a\\b" }],
    });
    const q = rowQuery();
    expect(q.text).toContain(`("email" IS NULL OR "email"::text NOT ILIKE '%' || $1 || '%')`);
    expect(q.values).toEqual(["a\\\\b", "%50\\%\\_off%"]);
  });

  test("search covers every column with one parameter and quotes odd identifiers", async () => {
    await db.dbRows("public", "users", { ...base, search: "bob" });
    const q = rowQuery();
    expect(q.text).toContain(`"id"::text ILIKE $1 OR "email"::text ILIKE $1`);
    expect(q.text).toContain(`"odd""name"::text ILIKE $1`);
    expect(q.values).toEqual(["%bob%"]);
  });

  test("null checks take no parameter", async () => {
    await db.dbRows("public", "users", { ...base, filters: [{ column: "email", op: "is_null" }, { column: "id", op: "not_null" }] });
    const q = rowQuery();
    expect(q.text).toContain(`WHERE "email" IS NULL AND "id" IS NOT NULL`);
    expect(q.values).toEqual([]);
  });

  test("rejects columns that are not in the catalog, including injection attempts", async () => {
    for (const column of ["nope", `id" OR 1=1 --`, "ID"]) {
      calls.length = 0;
      const err = await rejection(db.dbRows("public", "users", { ...base, filters: [{ column, op: "eq", value: "1" }] }));
      expect(err).toBeInstanceOf(UpstreamError);
      expect(err.status).toBe(400);
      expect(calls.some((c) => c.text.startsWith("SELECT *"))).toBe(false);
    }
  });

  test("rejects unknown operators even if they slip past parseFilters", async () => {
    const op = "eq; DROP" as DbFilter["op"];
    const err = await rejection(db.dbRows("public", "users", { ...base, filters: [{ column: "id", op, value: "1" }] }));
    expect(err.status).toBe(400);
  });

  test("sorts only by known columns, otherwise by the primary key", async () => {
    await db.dbRows("public", "users", { ...base, sort: "email", dir: "desc" });
    expect(rowQuery().text).toContain(`ORDER BY "email" DESC NULLS LAST`);
    calls.length = 0;
    await db.dbRows("public", "users", { ...base, sort: `email"; DROP TABLE users; --`, dir: "desc" });
    expect(rowQuery().text).toContain(`ORDER BY "id" LIMIT`);
  });

  test("clamps the page size and offset", async () => {
    await db.dbRows("public", "users", { ...base, limit: 100_000, offset: -5 });
    expect(rowQuery().text).toEndWith("LIMIT 501 OFFSET 0");
    calls.length = 0;
    await db.dbRows("public", "users", { ...base, limit: Number.NaN, offset: 7.9 });
    expect(rowQuery().text).toEndWith("LIMIT 51 OFFSET 7");
  });

  test("fetches one extra row to tell whether there are more", async () => {
    rows = [{ id: 1 }, { id: 2 }, { id: 3 }];
    const page = await db.dbRows("public", "users", { ...base, limit: 2 });
    expect(page.rows).toHaveLength(2);
    expect(page.hasMore).toBe(true);
    expect(page.total).toBe(3);
  });

  test("makes driver values JSON-safe", async () => {
    rows = [{ id: 1, blob: Buffer.from([0xde, 0xad, 0xbe, 0xef]), big: Buffer.alloc(100), at: new Date(Date.UTC(2026, 0, 2, 3, 4, 5)) }];
    const [row] = (await db.dbRows("public", "users", base)).rows;
    expect(row.blob).toBe("\\xdeadbeef");
    expect(row.big).toStartWith(`\\x${"00".repeat(64)}`);
    expect(row.big).toEndWith("(100 bytes)");
    expect(row.at).toBe("2026-01-02T03:04:05.000Z");
  });

  test("maps PostgreSQL errors to HTTP statuses", async () => {
    const cases: [unknown, number][] = [
      [Object.assign(new Error("invalid input syntax for type integer"), { code: "22P02" }), 400],
      [Object.assign(new Error("column does not exist"), { code: "42703" }), 400],
      [Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }), 503],
      [Object.assign(new Error("the database system is starting up"), { code: "57P03" }), 503],
      [new Error("timeout exceeded when trying to connect"), 503],
      [Object.assign(new Error("internal error"), { code: "XX000" }), 502],
    ];
    for (const [error, status] of cases) {
      failWith = error;
      const err = await rejection(db.dbRows("public", "users", base));
      expect(err).toBeInstanceOf(UpstreamError);
      expect(err.status).toBe(status);
    }
  });

  test("returns 404 for a table that is not in the catalog, looked up by bind parameters", async () => {
    const name = `users" UNION SELECT 1 --`;
    const err = await rejection(db.dbRows("public", name, base));
    expect(err.status).toBe(404);
    const lookups = calls.filter((c) => c.text.includes("pg_class"));
    expect(lookups.length).toBeGreaterThan(0);
    for (const c of lookups) {
      expect(c.text).not.toContain("UNION");
      expect(c.values).toEqual(["public", name]);
    }
    expect(calls.some((c) => c.text.startsWith("SELECT *"))).toBe(false);
  });
});

describe("parseFilters", () => {
  test("accepts well-formed filters", () => {
    expect(db.parseFilters(null)).toEqual([]);
    expect(db.parseFilters("")).toEqual([]);
    expect(db.parseFilters(`[{"column":"id","op":"eq","value":"1"},{"column":"email","op":"is_null"}]`)).toEqual([
      { column: "id", op: "eq", value: "1" },
      { column: "email", op: "is_null" },
    ]);
  });

  test("rejects malformed input with a 400", () => {
    for (const raw of [
      "not json",
      `{"column":"id"}`,
      `[1]`,
      `[[]]`,
      `[{"column":"","op":"eq"}]`,
      `[{"column":"id","op":"like"}]`,
      `[{"column":"id","op":"eq","value":1}]`,
    ]) {
      let status: number | undefined;
      try {
        db.parseFilters(raw);
      } catch (e) {
        status = (e as InstanceType<typeof UpstreamError>).status;
      }
      expect(status).toBe(400);
    }
  });
});

describe("redaction", () => {
  beforeEach(() => {
    extraColumns = [
      { name: "api_key_hash", type: "text", category: "S", nullable: false },
      { name: "api_key_prefix", type: "text", category: "S", nullable: false },
      { name: "config", type: "jsonb", category: "U", nullable: true },
    ];
    rows = [
      {
        id: 1,
        api_key_hash: "deadbeef",
        api_key_prefix: "e2b_",
        config: { network: { egress: { egressProxyPassword: "p4ss", rules: [{ transform: { headers: { Authorization: "x" } } }] } }, version: "v1" },
      },
    ];
  });

  test("masks credential columns and keys inside config", async () => {
    const [row] = (await db.dbRows("public", "users", base)).rows;
    expect(row.api_key_hash).toBe("[redacted]");
    expect(row.api_key_prefix).toBe("e2b_");
    expect(row.config).toEqual({
      network: { egress: { egressProxyPassword: "[redacted]", rules: [{ transform: { headers: "[redacted]" } }] } },
      version: "v1",
    });
    expect(JSON.stringify(row)).not.toContain("p4ss");
  });

  test("keeps redacted columns out of search, filters and sorting", async () => {
    await db.dbRows("public", "users", { ...base, search: "dead", sort: "api_key_hash" });
    expect(rowQuery().text).not.toContain('"api_key_hash"');
    expect(rowQuery().text).not.toContain('"config"');
    await expect(
      db.dbRows("public", "users", { ...base, filters: [{ column: "config", op: "contains", value: "p4" }] }),
    ).rejects.toThrow("redacted");
  });
});
