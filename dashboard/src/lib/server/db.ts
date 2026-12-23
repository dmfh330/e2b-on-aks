import "server-only";
import pg from "pg";
import { config } from "./config";
import { badRequest, UpstreamError } from "./http";
import type {
  DbColumn,
  DbFilter,
  DbFilterOp,
  DbIndex,
  DbOverview,
  DbRows,
  DbTable,
  DbTableKind,
  DbTableSummary,
} from "@/lib/types";

// Read-only browser for the E2B PostgreSQL database (POSTGRES_CONNECTION_STRING, the same database the E2B API uses).
// Every session is forced read-only with a statement timeout, and all SQL is built here:
// identifiers are only ever taken from the catalog (never from the request), values are always bind parameters.

// Return date/time types as the exact text PostgreSQL sends instead of converting them to JS Date (avoids time zone shifts).
for (const oid of [1082, 1083, 1114, 1184, 1186, 1266]) pg.types.setTypeParser(oid, (v) => v);

const STATEMENT_TIMEOUT_MS = 15_000;
// Above this estimated row count the overview shows pg_class.reltuples instead of running count(*).
const EXACT_COUNT_LIMIT = 200_000;
const MAX_PAGE_SIZE = 500;

// Columns holding credentials or their hashes are masked whole (prefixes, lengths and masked forms stay visible).
const SECRET_COLUMN = /(^|_)(token|secret|password|credential|private_key|api_key|access_token)$|_hash$/i;
// JSON columns that embed credentials (snapshots.config: egress proxy password, injected request headers, IAM tokens)
// are shown with those keys masked.
const SECRET_JSON_COLUMN = /^config$/i;
const SECRET_KEY = /password|secret|token|credential|authorization|cookie|headers|private/i;
const REDACTED = "[redacted]";

const isRedacted = (name: string, type: string) => SECRET_COLUMN.test(name) || (SECRET_JSON_COLUMN.test(name) && /^jsonb?$/.test(type));

function maskKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(maskKeys);
  if (v === null || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET_KEY.test(k) && x !== null ? REDACTED : maskKeys(x)]));
}

function redact(column: string, value: unknown): unknown {
  if (value === null) return null;
  return SECRET_COLUMN.test(column) ? REDACTED : maskKeys(value);
}

let pool: pg.Pool | undefined;

function getPool(): pg.Pool {
  const url = config().postgres.connectionString;
  if (!url) throw new UpstreamError("PostgreSQL", 503, "POSTGRES_CONNECTION_STRING not configured");
  if (!pool) {
    // Session settings go in the startup packet, so they apply before the first query runs on a connection.
    pool = new pg.Pool({
      connectionString: url,
      max: 4,
      idleTimeoutMillis: 60_000,
      connectionTimeoutMillis: 10_000,
      application_name: "e2b-dashboard",
      options: `-c default_transaction_read_only=on -c statement_timeout=${STATEMENT_TIMEOUT_MS}`,
    });
    pool.on("error", (e) => console.error("postgres pool error", e));
  }
  return pool;
}

// Socket-level codes of an unreachable server (Node.js) and SQLSTATEs of a server that refuses connections:
// class 08 (connection exception), 53300 (too many connections), 57P01-57P03 (shutting down / starting up).
const UNAVAILABLE_CODES = /^(08|53300$|57P0[1-3]$|ECONNREFUSED$|ECONNRESET$|ENOTFOUND$|EAI_AGAIN$|ETIMEDOUT$|EHOSTUNREACH$)/;

// PostgreSQL errors caused by the request (bad filter value, unknown column...) become 400, an unreachable or
// unavailable database 503 (including pool connection timeouts, which carry no code), and the rest 502.
function wrap(e: unknown): never {
  if (e instanceof UpstreamError) throw e;
  const err = e as { code?: string; message?: string };
  const code = typeof err.code === "string" ? err.code : "";
  const message = err.message ?? String(e);
  const status = /^(22|42)/.test(code)
    ? 400
    : UNAVAILABLE_CODES.test(code) || /timeout exceeded when trying to connect|connection timeout/i.test(message)
      ? 503
      : 502;
  throw new UpstreamError("PostgreSQL", status, message);
}

async function query<R extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<R[]> {
  try {
    return (await getPool().query<R>(text, values)).rows;
  } catch (e) {
    wrap(e);
  }
}

const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;
const qualified = (schema: string, name: string) => `${ident(schema)}.${ident(name)}`;

const KINDS: Record<string, DbTableKind> = {
  r: "table",
  p: "partitioned table",
  v: "view",
  m: "materialized view",
  f: "foreign table",
};

const SYSTEM_SCHEMAS = `n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp%'`;

type RelRow = { schema: string; name: string; relkind: string; estimate: string; comment: string | null };

async function relations(only?: { schema: string; name: string }): Promise<RelRow[]> {
  return query<RelRow>(
    `SELECT n.nspname AS schema, c.relname AS name, c.relkind, c.reltuples::bigint AS estimate,
            obj_description(c.oid, 'pg_class') AS comment
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND NOT c.relispartition AND ${SYSTEM_SCHEMAS}
        AND has_table_privilege(c.oid, 'SELECT')
        AND ($1::text IS NULL OR (n.nspname = $1 AND c.relname = $2))
      ORDER BY 1, 2`,
    [only?.schema ?? null, only?.name ?? null],
  );
}

type ColRow = {
  schema: string;
  table: string;
  name: string;
  type: string;
  category: string;
  nullable: boolean;
  default: string | null;
  comment: string | null;
};

async function columns(only?: { schema: string; name: string }): Promise<ColRow[]> {
  return query<ColRow>(
    `SELECT n.nspname AS schema, c.relname AS table, a.attname AS name,
            format_type(a.atttypid, a.atttypmod) AS type, t.typcategory AS category,
            NOT a.attnotnull AS nullable, pg_get_expr(d.adbin, d.adrelid) AS default,
            col_description(c.oid, a.attnum) AS comment
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_type t ON t.oid = a.atttypid
       LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r', 'p', 'v', 'm', 'f') AND ${SYSTEM_SCHEMAS}
        AND ($1::text IS NULL OR (n.nspname = $1 AND c.relname = $2))
      ORDER BY n.nspname, c.relname, a.attnum`,
    [only?.schema ?? null, only?.name ?? null],
  );
}

type ConRow = {
  schema: string;
  table: string;
  type: "p" | "f" | "u";
  name: string;
  cols: string[];
  fschema: string | null;
  ftable: string | null;
  fcols: string[] | null;
};

async function constraints(only?: { schema: string; name: string }): Promise<ConRow[]> {
  const cols = (rel: string, keys: string) =>
    `ARRAY(SELECT a.attname::text FROM unnest(${keys}) WITH ORDINALITY k(attnum, ord)
             JOIN pg_attribute a ON a.attrelid = ${rel} AND a.attnum = k.attnum ORDER BY k.ord)`;
  return query<ConRow>(
    `SELECT n.nspname AS schema, c.relname AS table, con.contype AS type, con.conname AS name,
            ${cols("con.conrelid", "con.conkey")} AS cols,
            fn.nspname AS fschema, fc.relname AS ftable,
            CASE WHEN con.contype = 'f' THEN ${cols("con.confrelid", "con.confkey")} END AS fcols
       FROM pg_constraint con
       JOIN pg_class c ON c.oid = con.conrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_class fc ON fc.oid = con.confrelid
       LEFT JOIN pg_namespace fn ON fn.oid = fc.relnamespace
      WHERE con.contype IN ('p', 'f', 'u') AND ${SYSTEM_SCHEMAS}
        AND ($1::text IS NULL OR (n.nspname = $1 AND c.relname = $2))
      ORDER BY con.conname`,
    [only?.schema ?? null, only?.name ?? null],
  );
}

function buildTables(rels: RelRow[], cols: ColRow[], cons: ConRow[]): DbTable[] {
  const key = (s: string, t: string) => `${s}\u0000${t}`;
  const colsBy = Map.groupBy(cols, (c) => key(c.schema, c.table));
  const consBy = Map.groupBy(cons, (c) => key(c.schema, c.table));

  return rels.map((r) => {
    const tableCons = consBy.get(key(r.schema, r.name)) ?? [];
    const pk = tableCons.find((c) => c.type === "p")?.cols ?? [];
    const fks = tableCons.filter((c) => c.type === "f");
    const unique = new Set(tableCons.filter((c) => c.type === "u" && c.cols.length === 1).map((c) => c.cols[0]));
    const columns = (colsBy.get(key(r.schema, r.name)) ?? []).map((c): DbColumn => {
      const fk = fks.find((f) => f.cols.length === 1 && f.cols[0] === c.name);
      return {
        name: c.name,
        type: c.type,
        category: c.category,
        nullable: c.nullable,
        default: c.default,
        comment: c.comment,
        primaryKey: pk.includes(c.name),
        unique: unique.has(c.name),
        ...(isRedacted(c.name, c.type) ? { redacted: true } : {}),
        references: fk?.ftable ? { schema: fk.fschema!, table: fk.ftable, column: fk.fcols?.[0] ?? "" } : undefined,
      };
    });
    return {
      schema: r.schema,
      name: r.name,
      kind: KINDS[r.relkind] ?? "table",
      comment: r.comment,
      rowEstimate: Number(r.estimate),
      primaryKey: pk,
      columns,
      foreignKeys: fks.map((f) => ({
        name: f.name,
        columns: f.cols,
        references: { schema: f.fschema ?? "", table: f.ftable ?? "", columns: f.fcols ?? [] },
      })),
      indexes: [],
    };
  });
}

async function exactCount(schema: string, name: string, estimate: number): Promise<{ rows: number; exact: boolean }> {
  if (estimate > EXACT_COUNT_LIMIT) return { rows: estimate, exact: false };
  try {
    const [r] = await query<{ n: string }>(`SELECT count(*) AS n FROM ${qualified(schema, name)}`);
    return { rows: Number(r.n), exact: true };
  } catch {
    // e.g. timeout on a heavy view: fall back to the planner estimate.
    return { rows: Math.max(estimate, 0), exact: false };
  }
}

function target() {
  const url = config().postgres.connectionString;
  try {
    const u = new URL(url ?? "");
    return { host: u.hostname, database: decodeURIComponent(u.pathname.replace(/^\//, "")), user: decodeURIComponent(u.username) };
  } catch {
    return { host: "", database: "", user: "" };
  }
}

/** `counts: false` skips count(*) and reports planner estimates, for callers that only need the table list. */
export async function dbOverview({ counts = true } = {}): Promise<DbOverview> {
  if (!config().postgres.connectionString) {
    return { enabled: false, reason: "POSTGRES_CONNECTION_STRING not configured" };
  }
  const [rels, cols, [ver]] = await Promise.all([
    relations(),
    columns(),
    query<{ version: string }>("SELECT current_setting('server_version') AS version"),
  ]);
  const colCount = new Map<string, number>();
  for (const c of cols) colCount.set(`${c.schema}.${c.table}`, (colCount.get(`${c.schema}.${c.table}`) ?? 0) + 1);

  const tables = await Promise.all(
    rels.map(async (r): Promise<DbTableSummary> => {
      const { rows, exact } = counts
        ? await exactCount(r.schema, r.name, Number(r.estimate))
        : { rows: Math.max(Number(r.estimate), 0), exact: false };
      return {
        schema: r.schema,
        name: r.name,
        kind: KINDS[r.relkind] ?? "table",
        comment: r.comment,
        columnCount: colCount.get(`${r.schema}.${r.name}`) ?? 0,
        rows,
        rowsExact: exact,
      };
    }),
  );
  return { enabled: true, ...target(), serverVersion: ver?.version ?? "", tables };
}

export async function dbTable(schema: string, name: string): Promise<DbTable> {
  const only = { schema, name };
  const [rels, cols, cons, idx] = await Promise.all([
    relations(only),
    columns(only),
    constraints(only),
    query<DbIndex>(
      `SELECT indexname AS name, indexdef AS definition FROM pg_indexes WHERE schemaname = $1 AND tablename = $2 ORDER BY 1`,
      [schema, name],
    ),
  ]);
  const [table] = buildTables(rels, cols, cons);
  if (!table) throw new UpstreamError("PostgreSQL", 404, `Table ${schema}.${name} not found`);
  return { ...table, indexes: idx };
}

// ---- Row browsing ----

const FILTER_OPS: DbFilterOp[] = ["eq", "neq", "contains", "not_contains", "gt", "gte", "lt", "lte", "is_null", "not_null"];

// Categories (pg_type.typcategory) compared with their native type: numeric, date/time, boolean, enum, network.
// Everything else (text, uuid, json, arrays...) is compared as text, which accepts any input.
const NATIVE = new Set(["N", "D", "B", "E", "I", "T"]);

type RowsQuery = {
  limit: number;
  offset: number;
  sort?: string;
  dir: "asc" | "desc";
  search?: string;
  filters: DbFilter[];
};

/**
 * Parses and validates the `filters` query parameter: a JSON array of { column, op, value? } with a known operator
 * and a string value (or none). Column names are checked against the catalog later, in dbRows().
 */
export function parseFilters(raw: string | null): DbFilter[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw || "[]");
  } catch {
    throw badRequest("filters must be a JSON array");
  }
  if (!Array.isArray(parsed)) throw badRequest("filters must be a JSON array");
  return parsed.map((f: unknown, i): DbFilter => {
    if (typeof f !== "object" || f === null || Array.isArray(f)) throw badRequest(`filter ${i + 1} must be an object`);
    const { column, op, value } = f as Record<string, unknown>;
    if (typeof column !== "string" || !column) throw badRequest(`filter ${i + 1}: column must be a non-empty string`);
    if (typeof op !== "string" || !FILTER_OPS.includes(op as DbFilterOp)) throw badRequest(`filter ${i + 1}: unknown operator`);
    if (value != null && typeof value !== "string") throw badRequest(`filter ${i + 1}: value must be a string`);
    return { column, op: op as DbFilterOp, ...(value != null ? { value } : {}) };
  });
}

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

export async function dbRows(schema: string, name: string, q: RowsQuery): Promise<DbRows> {
  const table = await dbTable(schema, name);
  const byName = new Map(table.columns.map((c) => [c.name, c]));
  const values: unknown[] = [];
  const param = (v: unknown) => {
    values.push(v);
    return `$${values.length}`;
  };

  const where: string[] = [];
  for (const f of q.filters) {
    const col = byName.get(f.column);
    if (!col) throw new UpstreamError("PostgreSQL", 400, `Unknown column ${f.column}`);
    if (!FILTER_OPS.includes(f.op)) throw new UpstreamError("PostgreSQL", 400, `Unknown operator ${f.op}`);
    if (col.redacted && f.op !== "is_null" && f.op !== "not_null") {
      throw new UpstreamError("PostgreSQL", 400, `Column ${col.name} is redacted and only supports empty / not empty filters`);
    }
    const c = ident(col.name);
    const native = NATIVE.has(col.category);
    const v = f.value ?? "";
    switch (f.op) {
      case "is_null":
        where.push(`${c} IS NULL`);
        break;
      case "not_null":
        where.push(`${c} IS NOT NULL`);
        break;
      case "contains":
        where.push(`${c}::text ILIKE '%' || ${param(likeEscape(v))} || '%'`);
        break;
      case "not_contains":
        where.push(`(${c} IS NULL OR ${c}::text NOT ILIKE '%' || ${param(likeEscape(v))} || '%')`);
        break;
      default: {
        const op = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" }[f.op];
        // col.type comes from format_type() in the catalog, never from the request.
        where.push(native ? `${c} ${op} ${param(v)}::${col.type}` : `${c}::text ${op} ${param(v)}`);
      }
    }
  }
  const search = q.search?.trim();
  const searchable = table.columns.filter((c) => !c.redacted);
  if (search && searchable.length) {
    const p = param(`%${likeEscape(search)}%`);
    where.push(`(${searchable.map((c) => `${ident(c.name)}::text ILIKE ${p}`).join(" OR ")})`);
  }

  const from = `FROM ${qualified(schema, name)}${where.length ? ` WHERE ${where.join(" AND ")}` : ""}`;
  const sortCol = q.sort && byName.has(q.sort) && !byName.get(q.sort)!.redacted ? q.sort : undefined;
  const dir = q.dir === "desc" ? "DESC" : "ASC";
  // The primary key breaks ties, so OFFSET pages neither repeat nor skip rows.
  const order = sortCol
    ? ` ORDER BY ${[`${ident(sortCol)} ${dir} NULLS LAST`, ...table.primaryKey.filter((k) => k !== sortCol).map(ident)].join(", ")}`
    : table.primaryKey.length
      ? ` ORDER BY ${table.primaryKey.map(ident).join(", ")}`
      : "";
  const limit = Math.min(Math.max(1, Math.floor(q.limit) || 50), MAX_PAGE_SIZE);
  const offset = Math.max(0, Math.floor(q.offset) || 0);

  const [rows, total] = await Promise.all([
    query(`SELECT * ${from}${order} LIMIT ${limit + 1} OFFSET ${offset}`, values),
    query<{ n: string }>(`SELECT count(*) AS n ${from}`, values)
      .then(([r]) => Number(r.n))
      .catch(() => null),
  ]);

  return {
    columns: table.columns,
    rows: rows
      .slice(0, limit)
      .map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, byName.get(k)?.redacted ? redact(k, v) : serialize(v)]))),
    total,
    hasMore: rows.length > limit,
    limit,
    offset,
  };
}

// Make driver values JSON-safe: bytea → \x hex (truncated), Date → ISO string.
function serialize(v: unknown): unknown {
  if (Buffer.isBuffer(v)) {
    const hex = v.subarray(0, 64).toString("hex");
    return `\\x${hex}${v.length > 64 ? `… (${v.length} bytes)` : ""}`;
  }
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(serialize);
  return v;
}
