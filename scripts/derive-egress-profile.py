#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = ["pyelftools==0.33", "capstone==5.0.9"]
# ///
"""从 E2B 发布的 orchestrator 二进制推导出站审计探针 profile。

用法：
  uv run scripts/derive-egress-profile.py v0.32.0            # 下载并推导，打印 profile
  uv run scripts/derive-egress-profile.py v0.32.0 --write    # 写入 charts/e2b/files/egress-profiles.json
  uv run scripts/derive-egress-profile.py --binary ./orchestrator --version v0.32.0

推导内容全部来自二进制本身（符号表、DWARF、反汇编），任何一项与探针假设不符都会报错退出，
不会生成可能错误归因的 profile：
- tcpfirewall.domainHandler / cidrOnlyHandler 中调用 (*Metrics).RecordDecision 的指令偏移，
  并按传入的 decision 常量（"allowed"/"blocked"）区分放行和拦截；
- 两个 handler 的栈帧：标准 Go 帧指针序言（bp = CFA-16）、egressConn 参数位于 CFA、
  调用点上 hostname 两个字段所在的栈槽；
- RecordDecision 的 matchType 参数在入口处位于 R10/R11；
- egressConn、sandbox.Sandbox、sandbox.Metadata、sandboxtypes.RuntimeMetadata 的字段偏移。
"""

import argparse
import hashlib
import json
from pathlib import Path
import re
import sys
import tempfile
import urllib.request

from capstone import CS_ARCH_X86, CS_MODE_64, Cs
from elftools.dwarf.dwarf_expr import DWARFExprParser
from elftools.dwarf.locationlists import BaseAddressEntry, LocationEntry, LocationParser
from elftools.elf.elffile import ELFFile

BUCKET = "https://storage.googleapis.com/e2b-artifact-binaries"
REPO = Path(__file__).resolve().parent.parent
PROFILES = REPO / "charts/e2b/files/egress-profiles.json"
PKG = "github.com/e2b-dev/infra/packages/"
FW = PKG + "orchestrator/pkg/tcpfirewall."
HANDLERS = {"domainHandler": "domain", "cidrOnlyHandler": "cidr"}
RECORD = FW + "(*Metrics).RecordDecision"


class Mismatch(Exception):
    pass


def require(cond, message):
    if not cond:
        raise Mismatch(message)


def download(version, directory):
    url = f"{BUCKET}/orchestrator/{version}/orchestrator"
    path = Path(directory) / "orchestrator"
    print(f"下载 {url}", file=sys.stderr)
    urllib.request.urlretrieve(url, path)
    with urllib.request.urlopen(url + ".sha256") as response:
        expected = response.read().decode().split()[0]
    actual = hashlib.sha256(path.read_bytes()).hexdigest()
    require(actual == expected, f"sha256 与发布的 sidecar 不一致：{actual} != {expected}")
    return path


def read_vaddr(elf, address, size):
    for section in elf.iter_sections():
        start = section["sh_addr"]
        if section["sh_type"] != "SHT_NOBITS" and start <= address < start + section["sh_size"]:
            offset = section["sh_offset"] + address - start
            elf.stream.seek(offset)
            return elf.stream.read(size)
    raise Mismatch(f"地址 {address:#x} 不在任何已加载的节中")


def symbols(elf):
    table = elf.get_section_by_name(".symtab")
    require(table is not None, "二进制没有 .symtab")
    wanted = {FW + name for name in HANDLERS} | {RECORD}
    found = {s.name: (s["st_value"], s["st_size"]) for s in table.iter_symbols() if s.name in wanted}
    require(set(found) == wanted, f"缺少符号：{sorted(wanted - set(found))}")
    return found


def call_sites(elf, syms):
    """返回 {handler: [(offset, decision)]}，并检查 Go 帧指针序言。"""
    cs = Cs(CS_ARCH_X86, CS_MODE_64)
    record = syms[RECORD][0]
    result = {}
    for handler in HANDLERS:
        start, size = syms[FW + handler]
        insns = list(cs.disasm(read_vaddr(elf, start, size), start))
        head = [(i.mnemonic, i.op_str) for i in insns[:8]]
        require(("push", "rbp") in head and ("mov", "rbp, rsp") in head,
                f"{handler} 的序言不是 push rbp; mov rbp, rsp（bp 不再等于 CFA-16）")
        sites = []
        for index, insn in enumerate(insns):
            if insn.mnemonic != "call" or insn.op_str != hex(record):
                continue
            decision_ptr = decision_len = None
            for prev in reversed(insns[max(0, index - 24):index]):
                m = re.fullmatch(r"rdi, \[rip ([+-]) (0x[0-9a-f]+)\]", prev.op_str)
                if prev.mnemonic == "lea" and m and decision_ptr is None:
                    disp = int(m.group(2), 16) * (1 if m.group(1) == "+" else -1)
                    decision_ptr = prev.address + prev.size + disp
                m = re.fullmatch(r"esi, (0x[0-9a-f]+|\d+)", prev.op_str)
                if prev.mnemonic == "mov" and m and decision_len is None:
                    decision_len = int(m.group(1), 0)
            require(decision_ptr is not None and decision_len is not None,
                    f"{handler}+{insn.address - start:#x}：找不到 decision 实参（rdi/esi）")
            decision = read_vaddr(elf, decision_ptr, decision_len).decode()
            require(decision in ("allowed", "blocked"), f"{handler}：未知 decision {decision!r}")
            sites.append((insn.address - start, decision))
        require(sorted(d for _, d in sites) == ["allowed", "blocked"],
                f"{handler} 应恰好各有一次 allowed/blocked 调用，实际 {sites}")
        result[handler] = sorted(sites)
    return result


def name_of(die):
    attr = die.attributes.get("DW_AT_name")
    return attr.value.decode() if attr else None


def dwarf_info(elf, syms, sites):
    dwarf = elf.get_dwarf_info()
    exprs = DWARFExprParser(dwarf.structs)
    locations = LocationParser(dwarf.location_lists())
    types, subprograms = {}, {}
    type_names = {
        FW + "egressConn",
        PKG + "orchestrator/pkg/sandbox.Sandbox",
        PKG + "orchestrator/pkg/sandbox.Metadata",
        PKG + "shared/pkg/sandboxtypes.RuntimeMetadata",
    }
    sub_names = {FW + h for h in HANDLERS} | {RECORD}
    for cu in dwarf.iter_CUs():
        for die in cu.get_top_DIE().iter_children():
            name = name_of(die)
            if die.tag == "DW_TAG_structure_type" and name in type_names and name not in types:
                types[name] = {name_of(m): (m.attributes["DW_AT_data_member_location"].value,
                                            m.get_DIE_from_attribute("DW_AT_type"))
                               for m in die.iter_children() if m.tag == "DW_TAG_member"}
            elif die.tag == "DW_TAG_subprogram" and name in sub_names:
                subprograms[name] = (cu, die)
    require(set(types) == type_names, f"DWARF 缺少类型：{sorted(type_names - set(types))}")
    require(set(subprograms) == sub_names, f"DWARF 缺少函数：{sorted(sub_names - set(subprograms))}")

    def ops(expr):
        return [(op.op_name, tuple(op.args)) for op in exprs.parse_expr(expr)]

    def variable(sub, var_name):
        for child in sub.iter_children():
            if child.tag in ("DW_TAG_formal_parameter", "DW_TAG_variable") and name_of(child) == var_name:
                return child
        raise Mismatch(f"{name_of(sub)} 中没有变量 {var_name}")

    def location_at(cu, die, pc):
        """变量在 pc 处的位置表达式（单一表达式或位置列表中覆盖 pc 的条目）。"""
        attr = die.attributes["DW_AT_location"]
        if attr.form in ("DW_FORM_exprloc", "DW_FORM_block1", "DW_FORM_block"):
            return ops(attr.value)
        base = cu.get_top_DIE().attributes.get("DW_AT_low_pc")
        base = base.value if base else 0
        for entry in locations.parse_from_attribute(attr, cu["version"], die=die):
            if isinstance(entry, BaseAddressEntry):
                base = entry.base_address
            elif isinstance(entry, LocationEntry):
                absolute = getattr(entry, "is_absolute", False)
                lo = entry.begin_offset + (0 if absolute else base)
                hi = entry.end_offset + (0 if absolute else base)
                if lo <= pc < hi:
                    return ops(entry.loc_expr)
        raise Mismatch(f"{name_of(die)} 在 {pc:#x} 处没有位置信息")

    def two_words(expr, what, op_name):
        require(len(expr) == 4 and expr[0][0] == op_name and expr[1] == ("DW_OP_piece", (8,))
                and expr[2][0] == op_name and expr[3] == ("DW_OP_piece", (8,)),
                f"{what} 的位置不是两个 8 字节 {op_name}：{expr}")
        return expr[0][1], expr[2][1]

    frame = {}
    for handler in HANDLERS:
        cu, sub = subprograms[FW + handler]
        start = syms[FW + handler][0]
        require(ops(sub.attributes["DW_AT_frame_base"].value) == [("DW_OP_call_frame_cfa", ())],
                f"{handler} 的 frame base 不是 CFA")
        conn = location_at(cu, variable(sub, "c"), start)
        require(conn == [("DW_OP_call_frame_cfa", ())], f"{handler} 的 egressConn 不在 CFA：{conn}")
        if handler == "domainHandler":
            slots = {two_words(location_at(cu, variable(sub, "hostname"), start + off),
                               f"hostname@{off:#x}", "DW_OP_fbreg") for off, _ in sites[handler]}
            require(len(slots) == 1, f"两个调用点上 hostname 的栈槽不同：{slots}")
            (ptr,), (length,) = slots.pop()
            # bp = CFA-16，DWARF fbreg 相对 CFA。
            frame["HOST_PTR_OFF"], frame["HOST_LEN_OFF"] = ptr + 16, length + 16
    frame["CONN_FRAME_OFF"] = 16

    # 探针挂在 call 指令上，此时实参已按 ABIInternal 放进寄存器，等同于被调函数入口。
    cu, record = subprograms[RECORD]
    expr = location_at(cu, variable(record, "matchType"), syms[RECORD][0])
    require(expr == [("DW_OP_reg10", ()), ("DW_OP_piece", (8,)), ("DW_OP_reg11", ()), ("DW_OP_piece", (8,))],
            f"RecordDecision 的 matchType 不在 R10/R11：{expr}")

    conn = types[FW + "egressConn"]
    sandbox = types[PKG + "orchestrator/pkg/sandbox.Sandbox"]
    metadata = types[PKG + "orchestrator/pkg/sandbox.Metadata"]
    runtime = types[PKG + "shared/pkg/sandboxtypes.RuntimeMetadata"]

    def type_name(entry):
        return name_of(entry[1])

    def size_of(entry):
        die = entry[1]
        while "DW_AT_byte_size" not in die.attributes:
            die = die.get_DIE_from_attribute("DW_AT_type")
        return die.attributes["DW_AT_byte_size"].value

    require(type_name(conn["sbx"]) == "*" + PKG + "orchestrator/pkg/sandbox.Sandbox", "egressConn.sbx 类型变了")
    require(type_name(conn["dstIP"]) == "net.IP", "egressConn.dstIP 不再是 net.IP")
    require(type_name(sandbox["Metadata"]) == "*" + PKG + "orchestrator/pkg/sandbox.Metadata", "Sandbox.Metadata 类型变了")
    require(type_name(metadata["Runtime"]) == PKG + "shared/pkg/sandboxtypes.RuntimeMetadata", "Metadata.Runtime 类型变了")
    port_size = size_of(conn["dstPort"])
    require(port_size in (2, 4, 8), f"egressConn.dstPort 大小异常：{port_size}")
    fields = {"TEMPLATE": "TemplateID", "SANDBOX": "SandboxID", "EXECUTION": "ExecutionID",
              "TEAM": "TeamID", "BUILD": "BuildID"}
    for go_name in fields.values():
        require(type_name(runtime[go_name]) == "string", f"RuntimeMetadata.{go_name} 不再是 string")
    return {
        **frame,
        "CONN_SBX_OFF": conn["sbx"][0],
        "CONN_IP_OFF": conn["dstIP"][0],
        "CONN_PORT_OFF": conn["dstPort"][0],
        "CONN_PORT_SIZE": port_size,
        "SBX_METADATA_OFF": sandbox["Metadata"][0],
        "METADATA_RUNTIME_OFF": metadata["Runtime"][0],
        **{f"RT_{key}_OFF": runtime[go_name][0] for key, go_name in fields.items()},
    }


def derive(path, version):
    data = Path(path).read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    with open(path, "rb") as stream:
        elf = ELFFile(stream)
        require(elf["e_machine"] == "EM_X86_64", "只支持 linux/amd64 二进制")
        syms = symbols(elf)
        sites = call_sites(elf, syms)
        print("调用点：" + ", ".join(f"{h}+{o:#x}={d}" for h, s in sites.items() for o, d in s), file=sys.stderr)
        print("读取 DWARF（约 1 分钟）…", file=sys.stderr)
        defines = dwarf_info(elf, syms, sites)
    return digest, {
        "version": version,
        "symbolPrefix": FW,
        "sites": [{"function": h, "offset": o, "program": f"{HANDLERS[h]}_{'allow' if d == 'allowed' else 'block'}"}
                  for h, s in sites.items() for o, d in s],
        "defines": defines,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("version", nargs="?", help="orchestrator 发布版本，例如 v0.32.0")
    parser.add_argument("--binary", help="本地 orchestrator 二进制（不下载）")
    parser.add_argument("--version", dest="label", help="与 --binary 一起使用的版本标签")
    parser.add_argument("--write", action="store_true", help=f"合并写入 {PROFILES.relative_to(REPO)}")
    args = parser.parse_args()
    version = args.version or args.label
    if not version:
        parser.error("需要版本号")
    try:
        with tempfile.TemporaryDirectory() as tmp:
            path = args.binary or download(version, tmp)
            digest, profile = derive(path, version)
    except Mismatch as error:
        print(f"推导失败：{error}\n二进制布局与探针假设不符，需要人工检查 egress-verdict.c。", file=sys.stderr)
        return 2
    entry = {digest: profile}
    print(json.dumps(entry, indent=2))
    if args.write:
        profiles = json.loads(PROFILES.read_text()) if PROFILES.exists() else {}
        profiles.update(entry)
        ordered = dict(sorted(profiles.items(), key=lambda kv: [int(x) for x in re.findall(r"\d+", kv[1]["version"])]))
        PROFILES.write_text(json.dumps(ordered, indent=2) + "\n")
        print(f"已写入 {PROFILES.relative_to(REPO)}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
