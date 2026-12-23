#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = ["e2b==2.68.0"]
# ///
"""构建池唤醒后，从 base 构建临时模板并验证内容；需要 SDK 环境变量。"""

import argparse
import tempfile
from pathlib import Path
from time import monotonic
from uuid import uuid4

from e2b import Sandbox, Template


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--sleep", type=int, default=0, help="构建步骤内额外等待的秒数，用于验证构建中不停池")
    parser.add_argument("--copy", action="store_true", help="用 COPY 上传本地文件（客户端直写 Blob），验证私有终结点")
    args = parser.parse_args()
    marker = uuid4().hex
    name = f"verify-window-{marker[:10]}"
    path = "/home/user/verified-build"
    print(f"临时模板：{name}", flush=True)
    context = tempfile.TemporaryDirectory()
    if args.copy:
        # 内容随机，文件哈希不会命中缓存，必须由客户端真正上传到 Blob。
        Path(context.name, "marker.txt").write_text(f"{marker}\n")
        definition = (Template(file_context_path=context.name).from_template("base")
                      .copy("marker.txt", path, force_upload=True).run_cmd(f"sleep {args.sleep}"))
    else:
        definition = Template().from_template("base").run_cmd(f"sleep {args.sleep}; echo {marker} > {path}")
    start = monotonic()
    Template.build(definition, name, cpu_count=1, memory_mb=512, request_timeout=120)
    try:
        print(f"构建耗时：{monotonic() - start:.1f} 秒")
        sandbox = Sandbox.create(name, timeout=120)
        try:
            if sandbox.files.read(path).strip() != marker:
                raise RuntimeError("沙箱内的标记文件与构建内容不匹配")
            print("临时模板可启动，构建内容验证通过")
        finally:
            sandbox.kill()
    finally:
        if not Template.delete(name):
            raise RuntimeError(f"请检查临时模板 {name} 是否已删除")


if __name__ == "__main__":
    main()
