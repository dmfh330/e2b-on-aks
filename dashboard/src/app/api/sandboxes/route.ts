import { withAbuseAssessments } from "@/lib/server/abuse-monitoring";
import { listSandboxesWithNodes } from "@/lib/server/e2b";
import { handle } from "@/lib/server/http";

export const GET = handle(async () => withAbuseAssessments(await listSandboxesWithNodes()));
