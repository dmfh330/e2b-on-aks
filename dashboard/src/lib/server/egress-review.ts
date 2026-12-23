import "server-only";
import { isIP } from "node:net";
import { egressRules as rules } from "@/lib/abuse-rules";
import type { EgressReview, SandboxScanAssessment, ScanPattern } from "@/lib/types";
import { chQuery, chQueryOptional, clickhouseEnabled } from "./clickhouse";
import { badRequest } from "./http";
import { parseRange } from "./range";

// A flush is counted once, in the half-open window containing its last verdict.
const inWindow = `last_seen >= toDateTime({start:UInt32}) AND last_seen < toDateTime({end:UInt32})`;
const bucket = `intDiv(toUnixTimestamp(last_seen), ${rules.bucketSeconds}) * ${rules.bucketSeconds}`;
const hostname = `lower(trim(TRAILING '.' FROM ifNull(server_name, '')))`;
const allowDecision = `decision IN ('allow', 'allowed')`;
const allowed = `sumIf(connections, ${allowDecision})`;

// Exclude local, multicast, documentation and other special-purpose addresses from scan candidates.
const nonPublic = [
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
  "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24",
  "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4", "2001:db8::/32", "2001:2::/48", "3fff::/20",
];
const publicIp = `(isIPv4String(address) OR isIPAddressInRange(address, '2000::/3'))
  AND NOT arrayExists(cidr -> isIPAddressInRange(address, cidr), [${nonPublic.map((cidr) => `'${cidr}'`).join(",")}])`;

// Keep the strongest pattern per requested sandbox, even below threshold, to
// distinguish observed activity from an empty or unavailable audit.
function scanPatterns(start: number, end: number, ids?: string[]) {
  // Per-sandbox lookups treat a missing audit table as no recorded egress; the review page reports it as an error.
  return (ids ? chQueryOptional<ScanPattern> : chQuery<ScanPattern>)(`
    WITH if(isIPv4String(destination_ip), destination_ip, toString(toIPv6OrDefault(destination_ip))) AS address
    SELECT team_id AS team, sandbox_id AS sandbox, ${bucket} AS bucket, pattern,
      if(pattern = 'hosts', toString(destination_port), address) AS target,
      uniqExact(if(pattern = 'hosts', address, toString(destination_port))) AS distinctTargets,
      sum(connections) AS attempts, ${allowed} AS allowed
    FROM default.sandbox_egress ARRAY JOIN ['hosts', 'ports'] AS pattern
    WHERE ${inWindow} AND ${publicIp} AND destination_port > 0 AND connections > 0
      ${ids ? "AND sandbox_id IN {ids:Array(String)}" : ""}
    GROUP BY team, sandbox, bucket, pattern, target
    ${ids ? "" : `HAVING distinctTargets >= ${rules.scanDistinctTargets}`}
    ORDER BY distinctTargets DESC, bucket DESC, team, sandbox, pattern, target
    ${ids ? "LIMIT 1 BY sandbox" : "LIMIT 50"}`, { start, end, ids });
}

// The sandbox list refreshes every 10 seconds; reuse last-hour scan results per sandbox for a minute.
const SCAN_CACHE_MS = 60_000;
const scanCache = new Map<string, { expires: number; value: SandboxScanAssessment }>();

export async function scanAssessments(ids: string[]) {
  const now = Date.now();
  for (const [id, e] of scanCache) if (e.expires <= now) scanCache.delete(id);
  const results = new Map<string, SandboxScanAssessment>();
  const misses = ids.filter((id) => {
    const hit = scanCache.get(id);
    if (hit) results.set(id, hit.value);
    return !hit;
  });
  const fresh = await loadScanAssessments(misses);
  for (const [id, value] of fresh) {
    results.set(id, value);
    if (value.status !== "unavailable") scanCache.set(id, { expires: now + SCAN_CACHE_MS, value });
  }
  return results;
}

async function loadScanAssessments(ids: string[], { start, end }: { start: number; end: number } = parseRange("1h")) {
  const results = new Map<string, SandboxScanAssessment>();
  if (!clickhouseEnabled()) {
    for (const id of ids) results.set(id, { status: "unavailable" });
    return results;
  }
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    try {
      const patterns = await scanPatterns(start, end, batch);
      for (const id of batch) results.set(id, { status: "no-public-audit" });
      for (const row of patterns) results.set(row.sandbox, row.distinctTargets >= rules.scanDistinctTargets
        ? { status: "suspected", evidence: row } : { status: "no-signal" });
    } catch (error) {
      console.error("Sandbox scan assessment failed", error);
      for (const id of batch) results.set(id, { status: "unavailable" });
    }
  }
  return results;
}

export async function egressReview(search: URLSearchParams): Promise<EgressReview> {
  // An explicit start/end window takes precedence, so range is only validated when it is used.
  const range = parseRange(search.has("start") ? null : search.get("range"));
  const start = search.has("start") ? Number(search.get("start")) : range.start;
  const end = search.has("end") ? Number(search.get("end")) : range.end;
  if (search.has("start") !== search.has("end") || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)
    || start <= 0 || end <= start || end > range.end || end - start > 30 * 86400) {
    throw badRequest("Choose a past start and end time, up to 30 days apart");
  }
  const input = (search.get("destination") ?? "").trim();
  const destination = input.toLowerCase().replace(/\.$/, "");
  const ip = isIP(destination) !== 0;
  if (input && !ip && (destination.length > 253 || !destination.split(".").every(
    (label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
  ))) throw badRequest("Enter an exact hostname or IP address, without a URL or port");

  const params = { start, end, destination };
  const site = ip ? `{destination:String}` : `coalesce(nullIf(${hostname}, ''), destination_ip)`;
  const match = ip ? `toIPv6OrNull(destination_ip) = toIPv6OrNull({destination:String})` : `${hostname} = {destination:String}`;
  const where = destination ? `${inWindow} AND ${match}` : inWindow;
  const [sites, sandboxes, sweeps] = await Promise.all([
    chQuery<EgressReview["sites"][number]>(`
      WITH buckets AS (
        SELECT ${site} AS site, team_id AS team, ${bucket} AS bucket,
          ${allowed} AS admitted, sum(connections) AS verdicts,
          uniqExactState(sandbox_id) AS ids, uniqExactIf(sandbox_id, ${allowDecision}) AS active,
          min(first_seen) AS firstSeen, max(last_seen) AS lastSeen
        FROM default.sandbox_egress WHERE ${where} GROUP BY site, team, bucket
      ), shares AS (
        SELECT *, sum(admitted) OVER (PARTITION BY site, bucket) AS bucketTotal FROM buckets
      ), streaks AS (
        SELECT *, countIf(bucket >= {start:UInt32} AND bucket + ${rules.bucketSeconds} <= {end:UInt32}
          AND admitted >= ${rules.siteMinAllowed} AND active >= ${rules.siteMinSandboxes} AND admitted >= ${rules.siteMinShare} * bucketTotal)
          OVER (PARTITION BY team, site ORDER BY bucket
            RANGE BETWEEN ${(rules.siteConsecutiveBuckets - 1) * rules.bucketSeconds} PRECEDING AND CURRENT ROW) AS streak
        FROM shares
      ), teams AS (
        SELECT site, team, uniqExactMerge(ids) AS sandboxes, sum(admitted) AS allowed, sum(verdicts) AS attempts,
          toUnixTimestamp(min(firstSeen)) AS first, toUnixTimestamp(max(lastSeen)) AS last,
          maxIf(bucket + ${rules.bucketSeconds}, streak = ${rules.siteConsecutiveBuckets}) AS reviewAt
        FROM streaks GROUP BY site, team
      )
      SELECT *, sum(allowed) OVER (PARTITION BY site) AS siteAllowed FROM teams
      ORDER BY (reviewAt > 0) DESC, allowed DESC, attempts DESC, site, team LIMIT 50`, params),
    destination ? chQuery<EgressReview["sandboxes"][number]>(`
      SELECT team_id AS team, sandbox_id AS sandbox, ${allowed} AS allowed, sum(connections) AS attempts,
        toUnixTimestamp(min(first_seen)) AS first, toUnixTimestamp(max(last_seen)) AS last
      FROM default.sandbox_egress WHERE ${where} GROUP BY team, sandbox
      ORDER BY allowed DESC, attempts DESC, team, sandbox LIMIT 100`, params) : [],
    destination ? [] : scanPatterns(start, end),
  ]);
  // Only an empty destination lookup needs a second query to distinguish no match from no coverage.
  const hasAudit = sites.length > 0 || (!!destination && (await chQuery<{ found: number }>(
    `SELECT 1 AS found FROM default.sandbox_egress WHERE ${inWindow} LIMIT 1`, params,
  )).length > 0);
  const scans = await loadScanAssessments(sandboxes.map((r) => r.sandbox), { start, end });
  return { start, end, hasAudit, sites, sweeps, sandboxes: sandboxes.map((r) => ({ ...r, scanAssessment: scans.get(r.sandbox) })) };
}
