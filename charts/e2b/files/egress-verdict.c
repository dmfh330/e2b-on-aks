// Read-only uprobes on the RecordDecision call sites of a released E2B
// orchestrator (linux/amd64). Every offset below is a -D define taken from the
// profile in egress-profiles.json whose SHA256 matches the running executable;
// scripts/derive-egress-profile.py derives the profile from the binary's DWARF.
#include <uapi/linux/ptrace.h>

struct go_string { const char *data; u64 len; };
struct event {
    u64 mono_ns;
    u32 ipv4;
    u16 port;
    u8 allowed;
    char match[8], team[37], sandbox[65], execution[65], template[65], build[65], hostname[254];
};

BPF_PERCPU_ARRAY(scratch, struct event, 1);
BPF_PERF_OUTPUT(verdicts);
BPF_ARRAY(read_failures, u64, 1);

// Go strings are length-delimited. Never read into the following string.
#define COPY(dst, src) do { \
    u64 n = (src).len; \
    if (n >= sizeof(dst)) goto invalid; \
    if (n && bpf_probe_read_user(dst, n, (src).data)) goto invalid; \
    (dst)[n] = 0; \
} while (0)

#define LOAD(dst, addr) bpf_probe_read_user(&(dst), sizeof(dst), (void *)(addr))

static __always_inline int record(struct pt_regs *ctx, int with_hostname, int allowed) {
    int zero = 0;
    struct event *e = scratch.lookup(&zero);
    if (!e) return 0;
    // The caller's frame pointer is CFA-16; egressConn is passed on the stack
    // at CONN_FRAME_OFF. Identity lives in Sandbox.Metadata.Runtime.
    u64 conn = ctx->bp + CONN_FRAME_OFF;
    u64 sbx = 0, meta = 0, ip = 0, ip_len = 0, port = 0;
    struct go_string tpl = {}, sandbox = {}, execution = {}, team = {}, build = {};
    if (LOAD(sbx, conn + CONN_SBX_OFF) ||
        LOAD(ip, conn + CONN_IP_OFF) ||
        LOAD(ip_len, conn + CONN_IP_OFF + 8) ||
        bpf_probe_read_user(&port, CONN_PORT_SIZE, (void *)(conn + CONN_PORT_OFF)) ||
        LOAD(meta, sbx + SBX_METADATA_OFF)) goto invalid;
    u64 rt = meta + METADATA_RUNTIME_OFF;
    if (LOAD(tpl, rt + RT_TEMPLATE_OFF) || LOAD(sandbox, rt + RT_SANDBOX_OFF) ||
        LOAD(execution, rt + RT_EXECUTION_OFF) || LOAD(team, rt + RT_TEAM_OFF) ||
        LOAD(build, rt + RT_BUILD_OFF)) goto invalid;
    if (ip_len != 16 || port == 0 || port > 65535) goto invalid;
    // getOriginalDst returns net.IPv4 (16-byte IPv4-mapped representation).
    if (bpf_probe_read_user(&e->ipv4, 4, (void *)(ip + 12))) goto invalid;
    e->port = port;
    e->allowed = allowed;
    e->mono_ns = bpf_ktime_get_ns();
    COPY(e->sandbox, sandbox);
    COPY(e->execution, execution);
    COPY(e->template, tpl);
    COPY(e->build, build);
    COPY(e->team, team);
    // RecordDecision(ctx, decision, protocol, matchType): matchType is in R10/R11.
    struct go_string match = {(char *)ctx->r10, ctx->r11};
    COPY(e->match, match);
    e->hostname[0] = 0;
    if (with_hostname) {
        struct go_string host = {};
        if (LOAD(host.data, ctx->bp + HOST_PTR_OFF) || LOAD(host.len, ctx->bp + HOST_LEN_OFF)) goto invalid;
        COPY(e->hostname, host);
    }
    verdicts.perf_submit(ctx, e, sizeof(*e));
    return 0;
invalid:
    read_failures.atomic_increment(zero);
    return 0;
}

int domain_allow(struct pt_regs *ctx) { return record(ctx, 1, 1); }
int domain_block(struct pt_regs *ctx) { return record(ctx, 1, 0); }
int cidr_allow(struct pt_regs *ctx) { return record(ctx, 0, 1); }
int cidr_block(struct pt_regs *ctx) { return record(ctx, 0, 0); }
