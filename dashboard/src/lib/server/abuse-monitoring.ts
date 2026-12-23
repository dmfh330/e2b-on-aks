import "server-only";
import type { Sandbox } from "@/lib/types";
import { scanAssessments } from "./egress-review";
import { miningAssessments } from "./mining-assessment";

/** Attach independent abuse signals to the sandboxes returned by the E2B API. */
export async function withAbuseAssessments<T extends Pick<Sandbox, "sandboxID" | "state">>(sandboxes: T[]) {
  const [mining, scans] = await Promise.all([
    miningAssessments(sandboxes),
    scanAssessments(sandboxes.map(({ sandboxID }) => sandboxID)),
  ]);
  return sandboxes.map((sandbox) => ({
    ...sandbox,
    miningAssessment: mining.get(sandbox.sandboxID),
    scanAssessment: scans.get(sandbox.sandboxID),
  }));
}
