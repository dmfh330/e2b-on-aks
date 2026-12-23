import type { ConnectionInfo } from "@/lib/types";

// Code examples for the Quickstart page. Pure functions shared by the page (and runnable as plain TS for testing).
// Within each tab the steps run in order: concatenated, they form one working script against this deployment.
// Endpoints follow upstream e2b-dev/runtime spec/openapi.yml; CLI / SDK calls follow e2b-dev/E2B (@e2b/cli, e2b).

export type ExampleLang = "bash" | "python" | "javascript";

export type Example = {
  title: string;
  description?: string;
  code: string;
  /** Overrides the tab's language, e.g. for shell install commands in an SDK tab. */
  lang?: ExampleLang;
};

export type ExampleTab = {
  id: "curl" | "cli" | "python" | "javascript";
  label: string;
  lang: ExampleLang;
  intro: string;
  examples: Example[];
};

/** Port envd listens on inside every sandbox (SDK constant ENVD_PORT). */
export const ENVD_PORT = 49983;

export const API_KEY_PLACEHOLDER = "<your-team-api-key>";

/** Shell exports for the SDK and CLI, matching `terraform -chdir=terraform/platform output -raw sdk_env`. */
export function envExports(c: ConnectionInfo): string {
  return [
    `export E2B_API_URL=${c.apiUrl}`,
    `export E2B_DOMAIN=${c.domain}`,
    c.sandboxUrl && `export E2B_SANDBOX_URL=${c.sandboxUrl}`,
    `export E2B_API_KEY=${API_KEY_PLACEHOLDER}`,
  ]
    .filter(Boolean)
    .join("\n");
}

const json = (v: unknown) => JSON.stringify(v);

function curlExamples(c: ConnectionInfo, template: string): Example[] {
  const auth = `-H "X-API-Key: $E2B_API_KEY"`;
  const body = `-H "Content-Type: application/json"`;
  return [
    {
      title: "Create a sandbox",
      description: "POST /v2/sandboxes returns the new sandbox; timeout is its time to live in seconds.",
      code: `SANDBOX_ID=$(curl -s -X POST "$E2B_API_URL/v2/sandboxes" \\
  ${auth} ${body} \\
  -d '${json({ templateID: template, timeout: 300, metadata: { source: "quickstart" } })}' \\
  | jq -r .sandboxID)
echo "$SANDBOX_ID"`,
    },
    {
      title: "List sandboxes",
      description:
        "Filter by state and metadata. Results are paginated: pass the X-Next-Token response header back as nextToken.",
      code: `curl -s "$E2B_API_URL/v2/sandboxes?state=running,paused&metadata=source%3Dquickstart&limit=100" \\
  ${auth} \\
  | jq '.[] | {sandboxID, templateID, state, startedAt, endAt}'`,
    },
    {
      title: "Get a sandbox",
      code: `curl -s "$E2B_API_URL/sandboxes/$SANDBOX_ID" ${auth} | jq '{sandboxID, state, cpuCount, memoryMB, endAt}'`,
    },
    {
      title: "Extend the timeout",
      description: "The sandbox now expires 600 seconds from this request.",
      code: `curl -s -X POST "$E2B_API_URL/sandboxes/$SANDBOX_ID/timeout" \\
  ${auth} ${body} \\
  -d '${json({ timeout: 600 })}'`,
    },
    {
      title: "Read and write files",
      description: `Files go straight to envd inside the sandbox (port ${ENVD_PORT}), authenticated with the sandbox's envdAccessToken.`,
      code: `ENVD_TOKEN=$(curl -s "$E2B_API_URL/sandboxes/$SANDBOX_ID" ${auth} | jq -r .envdAccessToken)
ENVD_URL="${c.scheme}://${ENVD_PORT}-$SANDBOX_ID.$E2B_DOMAIN"

echo "hello from curl" > hello.txt
curl -s -X POST "$ENVD_URL/files?path=/home/user/hello.txt" \\
  -H "X-Access-Token: $ENVD_TOKEN" -F file=@hello.txt

curl -s "$ENVD_URL/files?path=/home/user/hello.txt" -H "X-Access-Token: $ENVD_TOKEN"`,
    },
    {
      title: "Pause and resume",
      description:
        "Pausing snapshots the sandbox to Blob storage; connecting resumes it on any orchestrator node.",
      code: `curl -s -X POST "$E2B_API_URL/sandboxes/$SANDBOX_ID/pause" ${auth}

curl -s -X POST "$E2B_API_URL/v2/sandboxes/$SANDBOX_ID/connect" \\
  ${auth} ${body} \\
  -d '${json({ timeout: 300 })}' | jq '{sandboxID, templateID}'`,
    },
    {
      title: "Kill a sandbox",
      code: `curl -s -X DELETE "$E2B_API_URL/sandboxes/$SANDBOX_ID" ${auth}`,
    },
    {
      title: "List templates",
      code: `curl -s "$E2B_API_URL/v2/templates" ${auth} | jq '.[] | {templateID, names, buildStatus}'`,
    },
  ];
}

function cliExamples(template: string): Example[] {
  return [
    {
      title: "Install",
      description: "Requires Node.js. Sandbox and template commands authenticate with E2B_API_KEY; no e2b auth login needed.",
      code: `npm install -g @e2b/cli
e2b --version`,
    },
    {
      title: "Create a sandbox",
      description: "Without --detach the CLI opens an interactive terminal in the new sandbox.",
      code: `SANDBOX_ID=$(e2b sandbox create ${template} --detach --timeout 300)
echo "$SANDBOX_ID"`,
    },
    {
      title: "List sandboxes",
      description: "Shows running sandboxes by default.",
      code: `e2b sandbox list
e2b sandbox list --state running,paused --format json`,
    },
    {
      title: "Run a command",
      code: `e2b sandbox exec "$SANDBOX_ID" -- uname -a`,
    },
    {
      title: "Show sandbox details",
      code: `e2b sandbox info "$SANDBOX_ID"`,
    },
    {
      title: "Pause and resume",
      code: `e2b sandbox pause "$SANDBOX_ID"
e2b sandbox resume "$SANDBOX_ID"`,
    },
    {
      title: "Open a terminal",
      description: "Interactive shell in an existing sandbox; exit with Ctrl+D.",
      code: `e2b sandbox connect "$SANDBOX_ID"`,
    },
    {
      title: "Kill a sandbox",
      code: `e2b sandbox kill "$SANDBOX_ID"`,
    },
    {
      title: "List templates",
      code: `e2b template list`,
    },
  ];
}

function pythonExamples(c: ConnectionInfo, template: string): Example[] {
  return [
    {
      title: "Install",
      description: "The SDK reads the E2B_* environment variables above.",
      code: `pip install e2b`,
      lang: "bash",
    },
    {
      title: "Create a sandbox and run a command",
      code: `from e2b import Sandbox, SandboxQuery, SandboxState

sbx = Sandbox.create("${template}", timeout=300, metadata={"source": "quickstart"})
print(sbx.sandbox_id)

result = sbx.commands.run("echo hello from $(hostname) && uname -r")
print(result.stdout)`,
    },
    {
      title: "Read and write files",
      code: `sbx.files.write("/home/user/hello.txt", "hello from Python")
print(sbx.files.read("/home/user/hello.txt"))`,
    },
    {
      title: "List sandboxes",
      code: `paginator = Sandbox.list(
    query=SandboxQuery(state=[SandboxState.RUNNING], metadata={"source": "quickstart"})
)
for info in paginator.next_items():
    print(info.sandbox_id, info.template_id, info.state)`,
    },
    {
      title: "Expose a port",
      description: "Each sandbox port is reachable at <port>-<sandboxID>.<domain>.",
      code: `sbx.commands.run("python3 -m http.server 8000", background=True)
print(f"${c.scheme}://{sbx.get_host(8000)}")`,
    },
    {
      title: "Extend the timeout",
      code: `sbx.set_timeout(600)  # seconds from now`,
    },
    {
      title: "Pause and resume",
      description: "Connecting to a paused sandbox resumes it, possibly on a different node.",
      code: `sbx.pause()
sbx = Sandbox.connect(sbx.sandbox_id)
print(sbx.files.read("/home/user/hello.txt"))`,
    },
    {
      title: "Kill a sandbox",
      code: `sbx.kill()
# or by ID: Sandbox.kill("<sandbox-id>")`,
    },
  ];
}

function javascriptExamples(c: ConnectionInfo, template: string): Example[] {
  return [
    {
      title: "Install",
      description: "The SDK reads the E2B_* environment variables above. Examples use ES modules (top-level await).",
      code: `npm install e2b`,
      lang: "bash",
    },
    {
      title: "Create a sandbox and run a command",
      code: `import { Sandbox } from 'e2b'

let sbx = await Sandbox.create('${template}', { timeoutMs: 300_000, metadata: { source: 'quickstart' } })
console.log(sbx.sandboxId)

const result = await sbx.commands.run('echo hello from $(hostname) && uname -r')
console.log(result.stdout)`,
    },
    {
      title: "Read and write files",
      code: `await sbx.files.write('/home/user/hello.txt', 'hello from JavaScript')
console.log(await sbx.files.read('/home/user/hello.txt'))`,
    },
    {
      title: "List sandboxes",
      code: `const paginator = Sandbox.list({ query: { state: ['running'], metadata: { source: 'quickstart' } } })
for (const info of await paginator.nextItems()) {
  console.log(info.sandboxId, info.templateId, info.state)
}`,
    },
    {
      title: "Expose a port",
      description: "Each sandbox port is reachable at <port>-<sandboxID>.<domain>.",
      code: `await sbx.commands.run('python3 -m http.server 8000', { background: true })
console.log(\`${c.scheme}://\${sbx.getHost(8000)}\`)`,
    },
    {
      title: "Extend the timeout",
      code: `await sbx.setTimeout(600_000) // milliseconds from now`,
    },
    {
      title: "Pause and resume",
      description: "Connecting to a paused sandbox resumes it, possibly on a different node.",
      code: `await sbx.pause()
sbx = await Sandbox.connect(sbx.sandboxId)
console.log(await sbx.files.read('/home/user/hello.txt'))`,
    },
    {
      title: "Kill a sandbox",
      code: `await sbx.kill()
// or by ID: await Sandbox.kill('<sandbox-id>')`,
    },
  ];
}

export function buildExamples(c: ConnectionInfo, template: string): ExampleTab[] {
  return [
    {
      id: "curl",
      label: "curl",
      lang: "bash",
      intro:
        "Call the E2B REST API directly (needs curl and jq). Running commands uses envd's streaming RPC, so use the CLI or an SDK for that.",
      examples: curlExamples(c, template),
    },
    {
      id: "cli",
      label: "E2B CLI",
      lang: "bash",
      intro: "Manage sandboxes and templates from a terminal with the official E2B CLI.",
      examples: cliExamples(template),
    },
    {
      id: "python",
      label: "Python SDK",
      lang: "python",
      intro: "The official e2b package on PyPI (sync API shown; AsyncSandbox offers the same methods).",
      examples: pythonExamples(c, template),
    },
    {
      id: "javascript",
      label: "JavaScript SDK",
      lang: "javascript",
      intro: "The official e2b package on npm, for Node.js and TypeScript.",
      examples: javascriptExamples(c, template),
    },
  ];
}
