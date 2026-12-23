import { listTemplates } from "@/lib/server/e2b";
import { handle } from "@/lib/server/http";

export const GET = handle(() => listTemplates());
