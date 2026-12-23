# 沙箱 PMU 使用说明（PMU 测试基准）

> 本文说明一种基于宿主 PMU 计数的沙箱挖矿识别方案（以下称「参考实现」），作为本项目 PMU 测试的基准。第 1–9 节描述参考实现的机制、参数和已知状态，第 10 节是本项目的测试计划。

## 1. 结论

参考实现在宿主 Linux 上用 `perf` 的**计数模式**读取硬件计数器。计数对象是每个沙箱 vCPU 线程，只统计 guest 态的执行。读数用于识别沙箱里的 RandomX（门罗币）挖矿。

- 只用计数模式。不用采样模式，不依赖 PMI 中断，不用 PEBS、LBR 或 IBS。
- 不把 PMU 暴露给沙箱 guest。

这条链路在 AWS x86 裸金属上已经工作。Azure 的沙箱节点运行在 Azure VM 里，属于嵌套虚拟化。这些 VM 内没有可用的 PMU，所以 orchestrator 会自动停用 PMU 采样。

## 2. 为什么需要 PMU

沙箱是 Firecracker microVM。每个 vCPU 在宿主上是一个线程，线程名以 `fc_vcpu` 开头。

参考实现还采集其他宿主信号：vCPU 的 guest 时间、自愿上下文切换和 KVM 退出计数。但矿工可以低成本规避这些信号。例如，每个线程每秒睡眠 1 ms，自愿切换就会超过阈值，而算力只损失约 0.1%。

PMU 读数反映 CPU 在执行什么指令。指令构成由挖矿算法本身决定，矿工很难伪装。所以 PMU 指纹是最可靠的判据，也是唯一能区分「挖矿」与「其他满载计算」的宿主信号。

## 3. 计数位置

| 层级 | AWS x86 裸金属（已工作） | Azure 沙箱节点（当前不可用） |
|---|---|---|
| 沙箱 guest | Firecracker microVM。每个 vCPU 是宿主上的一个线程 `fc_vcpu0…N`。guest 内没有 vPMU，看不到计数器。 | Firecracker microVM（**L2**）。每个 vCPU 是 L1 上的一个线程。guest 内没有 vPMU。 |
| 运行 KVM 的宿主 | 物理机上的 Linux + KVM。orchestrator（root）每 10 s 采集一轮，`perf_event_open(pid = vCPU 线程, cpu = -1)`，`exclude_host = 1` 只计 guest 态；计数模式，按组读出，不采样、无 PMI。vCPU 线程进入 `KVM_RUN` 后计数。 | Azure VM（**L1**）：Linux + KVM，嵌套虚拟化。`/sys/bus/event_source/devices/` 下没有 `cpu`，`kvm.enable_pmu = N`。orchestrator 探测后自动停用 PMU 采样。 |
| 底层 | 物理 CPU 的 PMU。Skylake-SP：每个逻辑 CPU 4 个通用计数器 + 固定计数器，`FP_ARITH_INST_RETIRED` 等微架构事件可用。 | Hyper-V（**L0**）+ 物理 CPU。物理 PMU 存在，但当前没有把 vPMU 暴露给 Azure VM，L1 看不到 PMU。 |

在 AWS 裸金属上，orchestrator 与 KVM 直接运行在物理机上。在 Azure 上，同一套 orchestrator 与 KVM 运行在 Azure VM（L1）里，Firecracker guest 是 L2。

**只在运行 KVM 的那一层打开计数器**（AWS 是物理机，Azure 是 L1）。L2 guest 不需要 vPMU。

## 4. 采样流程

### 4.1 能力探测

orchestrator 启动时探测一次能力：

- x86：检查 `/sys/bus/event_source/devices/cpu` 是否存在，再读 `cpu/caps/pmu_name`。
- arm64：检查 `/sys/bus/event_source/devices/armv8_pmuv3*` 是否存在。

然后按探测结果选择事件表：

- x86 且 `pmu_name` 属于以下名单时，使用 `intel-skx` 事件表：`skylake`、`skylake_avx512`、`cascadelake`、`cascadelake_avx512`、`icelake`、`icelakex`、`sapphire_rapids`、`emerald_rapids`、`graniterapids`。
- arm64 使用 `arm-n1` 事件表（Neoverse N1）。
- 其他情况不启用 PMU 采样。没有 `cpu` 目录、`pmu_name` 为空，或者是 AMD CPU，都属于这种情况。

启动日志会记录探测结果，字段包括 `pmu_source`、`pmu_name`、`pmu_sampling` 和 `pmu_profile`。

### 4.2 触发与节奏

采集器每 10 秒遍历一次节点上的全部沙箱。PMU 采样的触发规则如下：

1. 沙箱持续 busy 达到 30 秒后触发采样。busy 指至少一个 vCPU 线程的 guest 时间占比 ≥ 90%。
2. 触发的那一轮，给该沙箱每个 vCPU 线程挂上全部事件组。计数器以禁用态创建，然后整组同时启用。
3. 下一轮（约 10 秒后）读出计数，然后关闭全部计数器。
4. 同一沙箱下次采样，距上次读出至少间隔 60 秒。
5. 一个节点上，同时挂着计数器的沙箱最多 16 个。额度用原子操作预占。

所以一个持续 busy 的沙箱，约每 70 秒计数 10 秒。空闲沙箱不会被采样。

时间线示例（单个沙箱）：

```text
0s        30s   40s                        100s  110s
|---------|-----|--------------------------|-----|------>
 busy 30s  第1次采样（打开 → 读出、关闭）    第2次采样
                 |<-- 间隔 60s（从上次读出算起）-->|
```

可调参数及默认值：

| 参数 | 默认值 | 作用 |
|---|---|---|
| 宿主信号总开关 | `false` | PMU 采样随它生效 |
| PMU 采样开关 | `true` | 单独控制 PMU 采样 |
| busy 的 guest 占比阈值 | `90`（%） | 判定 busy |
| 持续 busy 触发时间 | `30s` | 持续 busy 多久后触发 |
| 采样最小间隔 | `1m` | 同一沙箱两次采样的最小间隔 |
| 节点并发上限 | `16` | 节点同时采样的沙箱上限 |

### 4.3 打开计数器的参数

通过 `perf_event_open(2)` 调用：

| 参数 | 取值 | 说明 |
|---|---|---|
| `pid` | vCPU 线程的 tid | 跟随线程计数，不绑定 CPU |
| `cpu` | `-1` | 线程在任意 CPU 上运行都计数 |
| `group_fd` | 组 leader 的 fd | 每组第一个事件为 leader |
| `flags` | `PERF_FLAG_FD_CLOEXEC` | |
| `attr.type` | `PERF_TYPE_HARDWARE`、`PERF_TYPE_HW_CACHE` 或 `PERF_TYPE_RAW` | 见 4.4 |
| `attr.size` | `PERF_ATTR_SIZE_VER5` | |
| `attr.read_format` | `GROUP \| TOTAL_TIME_ENABLED \| TOTAL_TIME_RUNNING` | 一次读出整组，并带分时复用时间 |
| `attr.exclude_host` | `1` | 只计 guest 态 |
| `attr.disabled` | leader 为 `1` | 创建后用 `PERF_EVENT_IOC_ENABLE` + `PERF_IOC_FLAG_GROUP` 整组启用 |
| `attr.sample_period` | `0` | 计数模式，不产生采样中断 |
| `attr.inherit` | `0` | 子线程不继承 |
| `exclude_user`、`exclude_kernel`、`exclude_guest` | `0` | guest 的用户态和内核态都计 |
| `pinned`、`exclusive` | `0` | 允许内核分时复用计数器 |

orchestrator 以 root 运行。节点上 `perf_event_paranoid=4` 不影响它。

### 4.4 事件表

每个 vCPU 线程挂 3 组计数器。第 1 组是微架构专用事件，第 2、3 组是通用事件。

`intel-skx` 第 1 组是 `FP_ARITH_INST_RETIRED`（事件 `0xC7`）按宽度拆分的 4 个事件：

| 名称 | `PERF_TYPE_RAW` config | 含义 |
|---|---|---|
| `fp_sd` | `0x01c7` | 标量双精度浮点 |
| `fp_128d` | `0x04c7` | 128 位打包双精度 |
| `fp_256d` | `0x10c7` | 256 位打包双精度 |
| `fp_512d` | `0x40c7` | 512 位打包双精度 |

`arm-n1` 第 1 组是推测执行构成的 6 个事件：

| 名称 | `PERF_TYPE_RAW` config | 含义 |
|---|---|---|
| `inst_spec` | `0x1b` | 推测执行指令数（构成比例的分母） |
| `ld_spec` | `0x70` | load |
| `st_spec` | `0x71` | store |
| `dp_spec` | `0x73` | 整数数据处理 |
| `ase_spec` | `0x74` | Advanced SIMD（NEON） |
| `vfp_spec` | `0x75` | 浮点 |

两个架构共用第 2、3 组通用事件：

| 组 | 名称 | type | config |
|---|---|---|---|
| 2 | `cycles` | `PERF_TYPE_HARDWARE` | `0`（CPU cycles） |
| 2 | `instr` | `PERF_TYPE_HARDWARE` | `1`（instructions） |
| 2 | `l1d_miss` | `PERF_TYPE_HW_CACHE` | `0x10000`（L1D read miss） |
| 2 | `llc_miss` | `PERF_TYPE_HW_CACHE` | `0x10002`（LL read miss） |
| 3 | `dtlb_miss` | `PERF_TYPE_HW_CACHE` | `0x10003`（dTLB read miss） |
| 3 | `br_miss` | `PERF_TYPE_HARDWARE` | `5`（branch misses） |

通用事件拆成两组的原因：NMI watchdog 会占用 cycles 的固定计数器，此时 `cycles` 改用通用计数器。开启超线程的 Skylake 每个逻辑 CPU 只有 4 个通用计数器，6 个事件放在同一组就永远调度不上。

### 4.5 读出与计算

每组读出的布局是 `nr, time_enabled, time_running, values[nr]`，每项 8 字节。

- 如果 `time_running < time_enabled`，说明计数器被分时复用，按 `enabled / running` 放大读数。
- 如果 `time_running = 0`，说明该组从未被调度上，本轮按无读数处理。

全部 vCPU 线程、全部组的读数按事件名求和，然后计算以下指标：

- `host_pmu_ipc` = instructions / cycles。
- `host_pmu_l1d_ki`、`host_pmu_llc_ki`、`host_pmu_dtlb_ki`、`host_pmu_br_ki` = 每千条退休指令的缺失数。
- `host_pmu_mix`：x86 为 `fp_*` 每千条指令的数量；arm64 为 `*_spec` 占 `inst_spec` 的千分比。
- `host_pmu_profile` = 事件表名（`intel-skx` 或 `arm-n1`）。空值表示本行没有 PMU 读数。

如果 instructions、cycles 或构成分母为 0，本轮不输出 PMU 字段，避免写出全零的指纹行。

### 4.6 错误处理

- 瞬时错误只放弃本轮，包括 `ESRCH`（线程刚退出）、`EMFILE`、`ENFILE`、`EBUSY`、`EAGAIN` 和 `ENOMEM`。
- 节点上第一次成功采样之前，如果出现其他错误（例如 `EACCES`、`ENOENT`、`EOPNOTSUPP`、`EINVAL`），视为能力问题：整个节点停用 PMU 采样，并写一条 Warn 日志。其他宿主信号不受影响。
- 节点从未成功、且连续 3 个会话都读不到有效指令数时，写一条 Warn 日志，提示检查 `nmi_watchdog` 和 `perf_event_paranoid`。
- 沙箱换代或销毁时，计数器立即关闭，并归还并发额度；另有 finalizer 兜底。

### 4.7 资源占用

每个 vCPU 线程打开的 fd 数：`intel-skx` 为 10 个，`arm-n1` 为 12 个。例如，8 vCPU 的 x86 沙箱一次采样打开 80 个 fd。节点最多 16 个沙箱同时采样，即最多约 1280 个 fd（按 8 vCPU 计算）。

采样只在计数模式下进行，进程内不睡眠，也不新起 goroutine。PMU 对 guest 性能的影响**没有单独测量（未验证）**。

## 5. 读数如何用于判定

PMU 字段随沙箱资源指标行写入 ClickHouse，按 10 分钟桶聚合，再由打分逻辑取最近 30 分钟的均值，计算指纹分 **S3**。

S3 只对 `intel-skx` 计算。它取以下六个维度 ramp 的**最小值**，所以六项全部吻合时 S3 才接近 1：

| 维度 | 吻合区间（每千条指令） | RandomX 实测 |
|---|---|---|
| `fp_128d` | 越高越像，40 起分，80 满分 | 148 |
| `fp_sd` | 越低越像，2 以上开始扣分，10 以上为 0 | 0 |
| `fp_256d + fp_512d` | 越低越像，2 以上开始扣分，10 以上为 0 | 0 |
| L1D miss | 25~60 满分，低于 15 或高于 90 为 0 | 46 |
| dTLB miss | 越低越像，1 以上开始扣分，3 以上为 0 | 0.01 |
| IPC | 0.9~2.0 满分，低于 0.6 或高于 2.5 为 0 | 1.1~1.3 |

「RandomX 实测」一列来自 AWS 裸金属（Skylake-SP）上一批候选沙箱的 11 个样本（8 vCPU）。

这个指纹对应 RandomX JIT 的执行特征：浮点只用 SSE2 的 128 位打包双精度，不用标量浮点，也不用 AVX；scratchpad 的随机访问造成较高的 L1D 缺失。

- `s3 ≥ 0.8` 记为硬证据。纯计算矿工在只满足 busy 的情况下，单靠 S3 就能进入处置档。
- 按设计，标量浮点多的负载（如编译）会在 `fp_sd` 维度得 0，使用 AVX 的负载会在 `fp_256d + fp_512d` 维度得 0。这一点目前只用合成样例验证过。
- `arm-n1` 读数目前只记录，不参与打分。
- 没有 PMU 时，只能依靠其他宿主信号和出口信号，判定强度明显低于有 PMU 指纹的情况。

## 6. 依赖的平台条件

在运行 orchestrator 与 KVM 的那一层（Azure 上是 L1 VM），需要满足以下条件：

1. **内核能看到核心 PMU**。x86 上 `/sys/bus/event_source/devices/cpu` 存在。Intel 还需要 `caps/pmu_name`。
2. **root 能对 vCPU 线程成功调用 `perf_event_open`**，并能打开 4.4 节列出的事件。
3. **`exclude_host=1` 必须正确生效**：vCPU 线程运行 L2 guest 代码时计数，运行宿主代码时不计数。这一点在嵌套虚拟化中最关键。按 Linux 内核实现，Intel 靠 VM-entry/VM-exit 时切换 `IA32_PERF_GLOBAL_CTRL`，AMD 靠 PerfEvtSel 的 GuestOnly 位（bit 40）。Azure 上未验证。
4. **需要可用的非架构事件**，只有架构事件不够。指纹的核心是 `FP_ARITH_INST_RETIRED`（`0xC7`），以及内核映射到 L1D 和 dTLB 缺失的微架构事件。如果只暴露 cycles、instructions 这类架构事件，S3 无法计算。
5. **计数器数量**：`intel-skx` 要求每个逻辑 CPU 至少 4 个通用计数器；`arm-n1` 要求至少 6 个。
6. 不需要采样中断、PEBS、LBR 或 IBS，也不需要把 vPMU 透传给 L2 guest。

## 7. Azure 节点现状

参考实现的 Azure 沙箱节点池使用的机型：

| 机型 | CPU 厂商 | 扫描状态 |
|---|---|---|
| `Standard_E96as_v7` | AMD（EPYC 9V45，Zen 5） | 已扫描：`/sys/bus/event_source/devices/` 下没有 `cpu`，`kvm.enable_pmu=N` |
| `Standard_E96s_v6` | Intel | 未扫描（未验证） |

即使 Azure 暴露了 vPMU，参考实现还有两项工作：

- **AMD（v7 机型）**：还没有 AMD 事件表，当前代码会把 AMD 节点判为不支持。需要按 Zen 5 的事件定义补一个事件表，并重新标定 S3 原型。
- **Intel（v6 机型）**：如果 `pmu_name` 在 4.1 节名单内，现有 `intel-skx` 事件表可以直接使用。S3 阈值是在 Skylake-SP 上标定的，需要在新微架构上复核（未验证）。

## 8. 在节点上验证 PMU 是否可用

在 Azure VM 内，以 root 执行以下检查：

```bash
# 1. 内核是否看到核心 PMU（x86）
ls /sys/bus/event_source/devices/
cat /sys/bus/event_source/devices/cpu/caps/pmu_name   # Intel

# 2. KVM 是否启用 PMU 支持
cat /sys/module/kvm/parameters/enable_pmu

# 3. 找到一个满载沙箱的 vCPU 线程
FC_PID=<firecracker pid>
grep -l fc_vcpu /proc/$FC_PID/task/*/comm

# 4. 只计 guest 态（:G 等价于 exclude_host=1），持续 10 秒
perf stat -e cycles:G,instructions:G -t <vcpu tid> -- sleep 10
perf stat -e r01c7:G,r04c7:G,r10c7:G,r40c7:G -t <vcpu tid> -- sleep 10   # 仅 Intel
```

预期结果：

- 第 1、2 步：能看到 `cpu`，`enable_pmu` 为 `Y`。
- 第 4 步：满载 guest 的 cycles 接近 `CPU 频率 × 10 秒`。读数不能是 `<not supported>` 或 0。
- 如果 guest 内跑 RandomX，`r04c7` 约为 instructions 的 15%，`r01c7` 接近 0。

开启 PMU 后，orchestrator 日志会出现 `pmu_sampling=true`。满载 30 秒后，ClickHouse 中该沙箱会出现 `host_pmu_profile != ''` 的行。

## 9. 状态与未验证项

已验证：

- 在 AWS r5/m5.metal（Xeon 8259CL，Skylake-SP）上，用同样的事件编码、`exclude_host` 和分组读布局跑通探针。候选沙箱的 11 个样本见第 5 节。
- 在 AWS m5.metal 测试集群上线后，节点日志为 `pmu_source=cpu pmu_name=skylake`。一个真实 RandomX 沙箱开挖后 1 分钟内得到 `s3 = 1`。

未验证或未部署：

- 「按 busy 触发」尚未部署。测试集群目前的触发规则是：连续 pinned 30 秒触发；busy 但不 pinned 的沙箱按比例抽样。pinned 指 busy 且自愿上下文切换低于每秒 1 次。
- 生产集群尚未启用 PMU 采样。
- Azure 上的全部行为：vPMU 可见性、嵌套虚拟化下的 `exclude_host`、非架构事件可用性和计数器数量。
- PMU 对 guest 性能的影响。

## 10. 本项目的 PMU 测试计划

本项目坚持不修改 E2B 代码，上文的采集与打分逻辑属于参考实现，不在本项目中。我们的测试目标是在 AKS 沙箱节点（L1 VM）上验证第 6 节的平台条件，并用 `perf` 手工复现第 4、5 节的读数，得出可与 AWS 裸金属结果对照的结论。

### 10.1 测试对象

| 对象 | 说明 |
|---|---|
| 本项目沙箱池 | 默认 `Standard_D4s_v6`（Intel），见 [`docs/architecture.md`](../../../docs/architecture.md) |
| 其他参考机型（如条件允许） | `Standard_E96s_v6`（Intel）、`Standard_E96as_v7`（AMD） |
| 对照 | 第 9 节的 AWS 裸金属结果 |

每个机型记录：VM 规格、CPU 型号（`lscpu`）、内核版本（`uname -r`）、AKS 节点镜像版本、`pmu_name`。

### 10.2 检查项与通过标准

| 编号 | 检查项 | 通过标准 | 对应章节 |
|---|---|---|---|
| P1 | 核心 PMU 可见 | `/sys/bus/event_source/devices/cpu` 存在；Intel 的 `caps/pmu_name` 非空且在 4.1 节名单内 | 6.1、4.1 |
| P2 | KVM PMU 支持 | `/sys/module/kvm/parameters/enable_pmu` 为 `Y` | 8 |
| P3 | 架构事件可读 | 满载 vCPU 线程的 `cycles:G`、`instructions:G` 非 0，不是 `<not supported>`；cycles 接近 `CPU 频率 × 10 秒` | 6.2、8 |
| P4 | `exclude_host` 正确 | 空闲沙箱的 `:G` 读数接近 0；满载时 `:G` 与不带修饰符的读数之差合理（宿主态开销小） | 6.3 |
| P5 | 非架构事件可读 | Intel：`r01c7:G`、`r04c7:G`、`r10c7:G`、`r40c7:G` 可打开并有读数；L1D、LLC、dTLB、分支缺失事件可打开 | 6.4、4.4 |
| P6 | 计数器数量 | Intel 每个逻辑 CPU 至少 4 个通用计数器，第 2 组 4 个事件能同时调度（`time_running ≈ time_enabled`） | 6.5、4.4 |
| P7 | RandomX 指纹 | guest 内跑 RandomX 时，`r04c7` 约为 instructions 的 15%，`r01c7` 接近 0；六个 S3 维度落在第 5 节吻合区间 | 5、8 |
| P8 | 误报对照 | 编译、AVX 计算等合法满载负载的 S3 维度按设计落在区间外 | 5 |
| P9 | 性能影响 | 同一负载在开、关计数器时的吞吐差异 | 4.7、9 |

P1 或 P2 不通过时，后续各项无法进行，直接记录结论，作为向 Azure 申请 vPMU 能力的依据。

### 10.3 测试注意事项

- 在节点上以 root 执行检查，例如通过特权调试 Pod 进入宿主命名空间。找 vCPU 线程时，先用 `pgrep firecracker` 找到对应沙箱的进程。
- RandomX 负载使用离线基准程序（如 RandomX 官方仓库的 benchmark），不要连接真实矿池。
- 测试会产生满载节点，并可能触发本项目自己的[疑似挖矿告警](../../../docs/abuse-monitoring.md)，属于预期现象，测试结束后及时销毁沙箱。
- 测试结果记录到 [`docs/verification-history.md`](../../../docs/verification-history.md)，注明机型、内核和日期。
