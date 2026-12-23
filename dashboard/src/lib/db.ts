// Shared helpers for the Database pages (client and server).
import type { DbColumn, DbFilter, DbFilterOp } from "@/lib/types";

/**
 * Link to the table browser, optionally with initial filters.
 * Uses the query string instead of dynamic segments so the console stays statically prerendered.
 */
export function tableHref(schema: string, name: string, filters?: DbFilter[]): string {
  const p = new URLSearchParams({ table: `${schema}.${name}` });
  if (filters?.length) p.set("where", JSON.stringify(filters));
  return `/database?${p}`;
}

/** Splits "schema.table" at the first dot (schema names in E2B have no dots; table names may). */
export function parseTableParam(v: string | null): { schema: string; name: string } | null {
  if (!v) return null;
  const i = v.indexOf(".");
  return i > 0 && i < v.length - 1 ? { schema: v.slice(0, i), name: v.slice(i + 1) } : null;
}

export const FILTER_OP_LABELS: Record<DbFilterOp, string> = {
  eq: "=",
  neq: "≠",
  contains: "contains",
  not_contains: "does not contain",
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  is_null: "is null",
  not_null: "is not null",
};

/** Operators that take no value. */
export const UNARY_OPS: DbFilterOp[] = ["is_null", "not_null"];

/** Operators offered for a column (ordering comparisons only for numbers and date/time). */
export function opsFor(col: DbColumn | undefined): DbFilterOp[] {
  const base: DbFilterOp[] = ["eq", "neq", "contains", "not_contains"];
  const ordered = col && ["N", "D"].includes(col.category) ? (["gt", "gte", "lt", "lte"] as DbFilterOp[]) : [];
  return [...base, ...ordered, ...(col?.nullable === false ? [] : UNARY_OPS)];
}
