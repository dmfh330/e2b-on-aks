// Read-only browser of the E2B PostgreSQL database.

export type DbTableKind = "table" | "partitioned table" | "view" | "materialized view" | "foreign table";

export type DbColumn = {
  name: string;
  /** format_type(), e.g. "timestamp with time zone", "text[]" */
  type: string;
  /** pg_type.typcategory: N numeric, S string, D date/time, B boolean, U user-defined (uuid, json), A array, E enum... */
  category: string;
  nullable: boolean;
  default: string | null;
  comment: string | null;
  primaryKey: boolean;
  unique: boolean;
  /** Holds credentials: values are masked, and the column cannot be searched, filtered by value or sorted. */
  redacted?: boolean;
  references?: { schema: string; table: string; column: string };
};

export type DbIndex = { name: string; definition: string };

type DbForeignKey = {
  name: string;
  columns: string[];
  references: { schema: string; table: string; columns: string[] };
};

export type DbTableSummary = {
  schema: string;
  name: string;
  kind: DbTableKind;
  comment: string | null;
  columnCount: number;
  rows: number;
  /** false when rows is the planner estimate (large tables, or count(*) timed out) */
  rowsExact: boolean;
};

export type DbOverview =
  | { enabled: false; reason: string }
  | { enabled: true; host: string; database: string; user: string; serverVersion: string; tables: DbTableSummary[] };

export type DbTable = {
  schema: string;
  name: string;
  kind: DbTableKind;
  comment: string | null;
  rowEstimate: number;
  primaryKey: string[];
  columns: DbColumn[];
  foreignKeys: DbForeignKey[];
  indexes: DbIndex[];
};

export type DbFilterOp = "eq" | "neq" | "contains" | "not_contains" | "gt" | "gte" | "lt" | "lte" | "is_null" | "not_null";

export type DbFilter = { column: string; op: DbFilterOp; value?: string };

export type DbRows = {
  columns: DbColumn[];
  rows: Record<string, unknown>[];
  /** null when count(*) timed out */
  total: number | null;
  hasMore: boolean;
  limit: number;
  offset: number;
};
