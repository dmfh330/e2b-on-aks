import "server-only";
import { config } from "./config";
import { UpstreamError } from "./http";

// Read-only ClickHouse client over the HTTP interface (CLICKHOUSE_URL, user "dashboard" with a readonly profile).
// All SQL lives in src/lib/server/observability.ts; request values are only ever passed as typed query parameters
// ({name:Type} placeholders + param_name), never concatenated into the SQL text.

const TIMEOUT_MS = 20_000;

export function clickhouseEnabled(): boolean {
  return !!config().clickhouse.url;
}

type Params = Record<string, string | number | (string | number)[] | undefined>;

function encodeParam(v: string | number | (string | number)[]): string {
  if (Array.isArray(v))
    return `[${v.map((x) => (typeof x === "number" ? String(x) : `'${x.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`)).join(",")}]`;
  return String(v);
}

/** Runs a SELECT and returns its rows (FORMAT JSON, 64-bit integers unquoted by the user's profile). */
export async function chQuery<R>(sql: string, params: Params = {}): Promise<R[]> {
  const { url, user, password } = config().clickhouse;
  if (!url) throw new UpstreamError("ClickHouse", 503, "CLICKHOUSE_URL not configured");
  const qs = new URLSearchParams({ default_format: "JSON", output_format_json_quote_64bit_integers: "0" });
  for (const [k, v] of Object.entries(params)) if (v !== undefined) qs.set(`param_${k}`, encodeParam(v));

  let res: Response;
  try {
    res = await fetch(`${url}/?${qs}`, {
      method: "POST",
      body: sql,
      headers: { "X-ClickHouse-User": user, "X-ClickHouse-Key": password ?? "" },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new UpstreamError("ClickHouse", 502, e instanceof Error ? e.message : String(e));
  }
  const text = await res.text();
  if (!res.ok) {
    // Error text looks like "Code: 60. DB::Exception: Unknown table ... (UNKNOWN_TABLE) (version ...)".
    const msg = text.replace(/\s*\(version [^)]*\)\s*$/, "").trim().slice(0, 500);
    throw new UpstreamError("ClickHouse", res.status === 400 || res.status === 404 ? 400 : 502, msg || `${res.status}`);
  }
  try {
    return (JSON.parse(text) as { data: R[] }).data;
  } catch {
    throw new UpstreamError("ClickHouse", 502, "invalid JSON response");
  }
}

/** Like chQuery but an unknown table/database (e.g. the otel schema not created yet) yields no rows. */
export async function chQueryOptional<R>(sql: string, params: Params = {}): Promise<R[]> {
  try {
    return await chQuery<R>(sql, params);
  } catch (e) {
    if (e instanceof UpstreamError && /UNKNOWN_(TABLE|DATABASE)/.test(e.message)) return [];
    throw e;
  }
}
