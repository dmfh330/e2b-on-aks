# Azure Linux 4：把沙箱节点切换为 4K 内存页

**如果运行沙箱的节点是 Azure Linux 4（arm64），需要先用本目录的脚本把机器切换为 4K 内存页，再运行沙箱。** 它的默认内核使用的内存页不是 4K。

内存页大小在编译内核时就已确定，不能通过 sysctl 修改，只能换内核。RPM 不随仓库发布，请从你的 Azure Linux 4 软件源或内核提供方获取下表中的四个文件并放入本目录。`enable-4k.sh` 会安装这些 4K 内核包（编译配置为 `CONFIG_ARM64_4K_PAGES=y`，并已启用 KVM 和 nbd 模块），然后重启。

## 是否需要执行

在沙箱节点上运行：

```bash
uname -m
getconf PAGESIZE
```

| 结果 | 处理 |
|---|---|
| `aarch64`，页大小不是 `4096` | 需要执行 |
| 页大小已是 `4096` | 不需要执行 |
| `x86_64` | 不适用：x86_64 的基础页就是 4K，这里的 RPM 也只支持 aarch64 |

## 使用方法

> **脚本最后会直接重启机器，不会再次确认。** 执行前先排空节点，确认上面没有正在运行的沙箱。

1. 把整个目录复制到沙箱节点。脚本用相对路径查找 RPM，必须在本目录内执行：

   ```bash
   cd AZL4-4k
   bash enable-4k.sh
   ```

2. `dnf` 询问时，核对安装列表后输入 `y`。

3. 脚本会打印默认内核，随后立即重启。它不会检查这个值是否正确，所以重连后必须验证：

   ```bash
   uname -r            # 应为 6.18.57-2.4.azl4.aarch64
   getconf PAGESIZE    # 应为 4096
   ```

如果重启后仍是原来的内核，手动指定默认内核再重启：

```bash
sudo grubby --set-default /boot/vmlinuz-6.18.57-2.4.azl4.aarch64
sudo reboot
```

## 注意事项

- **每个沙箱节点都要执行。** 改动只在当前机器的系统盘上，AKS 节点扩容、重装镜像或升级节点镜像后，新系统会回到默认内核，需要重新执行。
- **切换后重新检查大页预留。** 大页的默认大小随基础页大小变化。本项目按 2 MiB 大页预留沙箱内存，可用 `grep Huge /proc/meminfo` 确认 `Hugepagesize` 为 `2048 kB`。
- 本目录是参考资料，没有接入本项目的 Terraform 或 chart，部署时不会自动执行。

## 文件

| 文件 | 说明 |
|---|---|
| `enable-4k.sh` | 显示当前内核和页大小，安装 RPM，打印默认内核，重启 |
| `kernel-6.18.57-2.4.azl4.aarch64.rpm` | 内核元包 |
| `kernel-core-6.18.57-2.4.azl4.aarch64.rpm` | 内核本体 |
| `kernel-modules-core-6.18.57-2.4.azl4.aarch64.rpm` | 核心模块 |
| `kernel-modules-6.18.57-2.4.azl4.aarch64.rpm` | 其他模块 |
