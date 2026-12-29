# 项目方核对顺序与回退

本页针对 Kamra 2.8.16 的前两层。完整新站流程从[版本说明](../PORT-216.md)和[三层安装与回退](../browser/STATION.md)开始。

本次增加了**仅供单机、新建隔离站和一笔虚构在住使用的演练**。未在项目方环境执行。先按 [README](README.md) 做不需要站点的核对。当前旧站有历史数据，保持原样。新隔离站的构建、加载、设置、权限和操作都由项目方决定。测试站不要接入任何真实卡务服务。

## 最省时间的三步

1. 先用发卡团队**已有的历史资料**核对，完全丢回执时，受控服务能否用提交前已有的原请求或预约引用查回这次结果。若只有写入返回的流水号，先标明未覆盖的断线时点。无法核实时保持待核，不能通过重复发卡试探。另核独立调用许可、版本、整卡范围和实际写入与同卡读回的关联。详见[接口清单](../CONTRACT.md)。
2. BC 可先核对构建源，执行 `python -B browser/prepare.py ../kamra-pms --check-only`。本项验证 374 个指定路径。预检失败时只需说明首个缺失或不同的路径。镜像不含源码时核对当时的构建输入。四文件一致不能外推其余文件。
3. 新站可用后，先不启用演练。由有权员工按正常前台办理一笔可重置的虚构住单，检查入住限制、房态与重开。若存在身份、押金、房态、夜审或其他限制，先记首个停止点。不能为了通过测试关闭正常保护。实际演练另用一笔**尚未办理入住**的合成预订。

## 两层构建与前后端核对

下列命令仅在**新的、无数据的试验源码副本**中执行。假定 `kamra-pms` 和 `kamra-3` 并排。先按本地流程审阅两个补丁。若已有第一层的副本，建议从干净版本重新复跑。不要把第二层单独应用到原始源码，也不要重复应用第一层。

```sh
cd kamra-pms
python -B ../kamra-3/flow/verify.py . --check-only
git -c core.autocrlf=false apply --check --whitespace=error ../kamra-3/offline.patch
git -c core.autocrlf=false apply --whitespace=error ../kamra-3/offline.patch
git -c core.autocrlf=false apply --check --whitespace=error ../kamra-3/flow/flow.patch
git -c core.autocrlf=false apply --whitespace=error ../kamra-3/flow/flow.patch
python -B ../kamra-3/flow/compare.py --source .
```

任一步不通过就停止。Windows 试验副本使用 LF。原工作树为 CRLF 时，`verify.py` 会在输出中规范换行，不改原件。直接应用请用干净的 LF 副本。文中的命令用单次 Git 参数避免 Windows 自动转换换行，不改全局设置。依赖见第一层的[构建说明](../README.md)。TypeScript 与 Vite 仅在试验副本的 `frontend` 目录执行，Vite 配置会重建该副本的 `kamra/public/frontend`。请保留上一个测试镜像与同版资源。

若需核对打包和镜像之间的差异，从 `kamra-3` 运行以下只读命令。第二个目录应是同一构建在隔离镜像中的前端文件副本。没有 Git 也能核对。

```sh
python -B flow/compare.py --assets ../kamra-pms/kamra/public/frontend ../isolated-copy/kamra/public/frontend
```

工具只比较入口 HTML 以及 `assets/` 直接子目录内的 JS、CSS。检查入口引用、文件集合、字节摘要和演练标记。本地该构建共 236 个此类文件。同版副本通过，第一层构建和单字节差异均不通过。不同机器独立构建即使源码相同也可能产生不同文件。差异须核对。比较通过也无法证明浏览器缓存、路由或服务进程已换版。由项目方按批准的测试流程核实实际加载的入口及脚本，服务加载的钩子和版本，站点仍需核实 Kamra 2.8.16、Frappe 16.66.0、Payments 16.0.2 及定制差异。

## 仅供审批后的新隔离站

**本节为待项目方验证的操作说明。** 如果只看页面，请直接用生成的中文演示。没有批准的新站、隔离存储或合成账号时，到上一步为止。

1. 使用没有历史数据、与生产和设备完全隔离的单机本地文件系统，不使用网络共享盘或多副本服务。确认私有目录仅测试站的获准服务进程可读取。先按第一层说明核实门锁设置和单项评测。原有员工权限及酒店范围不能放宽。
2. 项目方在新站建虚构酒店、员工、空闲且可入住的 101 房间和一笔当天到店、次日离店、已分房的 `Confirmed` 预订。不要使用日租、联房、真实客人或历史住单。站点和酒店均为 `Asia/Shanghai`，酒店显式设置退房时间，例如 11:00。演练起点取本次实际记录的 `checked_in_at`，终点取离店日与酒店退房时间。仅作合成规则，实际发卡精度和业务规则仍由项目方与厂商确认。
3. 有权人员在前台配置中选择 `tongxin` 离线项，重开核对。由新站管理员通过批准的站点配置方式加入以下**单个配置键**。值均为占位符，仅在本地替换成对应的合成引用。不能覆盖其他配置，不向公开讨论发送配置或账号。`staff` 对应当前前台测试人员，需有 `Reservation` 上的 `check_in_out` 和 `guided_check_in` 以及该酒店权限。管理员和自动身份不能代替员工发起操作。

```json
{
  "kamra_tongxin_drill": {
    "mode": "isolated-synthetic-101",
    "site": "synthetic.local",
    "property": "SYN-P",
    "room": "SYN-ROOM",
    "reservation": "SYN-R",
    "staff": "SYN-DESK",
    "case": "match"
  }
}
```

4. 在新站正常控制台用管理员身份预置一次，下列函数没有公开路由。先核对配置生效、酒店和房间归属、空房、预订状态与尚未入住。成功会独占创建一份以摘要命名的私有合成 SQLite 文件。不能对已有记录重新预置。失败时按上述条件逐项查，保留已有现场。

```py
from kamra import tongxin_review as review
review.provision()
```

5. 员工登录正常前台，先从住单或房态办理合成入住。看到“已入住”和“房卡尚未核实”应分开理解。保存成功后核对 101 仍为同一在住，房态为 `Occupied`。核对原记录后预览，勾选模拟预约，显式模拟读卡，再复核并勾选一次模拟提交，最后核对模拟读回。在任一步关闭、从另一入口重开，先核对原记录。不能靠登记数量判断已交。若没有面板，检查实际加载版本、站点配置、员工权限、预置文件及授权会话。若只有待核，记录最后成功步骤与首个停止点。
6. 另一个情形使用独立、全新的虚构预订和相应配置，按项目方审批流程进行。可选 `timeout_then_written`、`accepted`、`timeout`、`wrong_end`、`no_scope`。不要对待核记录改配置重试。浏览器丢回执、故障注入和异常退出请仅使用本包的独立测试工具，不在站点上制造故障。

**边界。** 首发按独立合成站点的一次入住记录处理，不能跨重住复用。授权检查和原操作关联在服务端。演练账本、模拟卡记录、员工和会话摘要只能留在获准隔离环境。浏览器仅保留不透明提示。PMS 提交后的钩子与私有 SQLite 不构成一个分布式事务。钩子缺失、缓存未更新、文件不可读、绕开正常 PMS 保存流程或业务已变化时，应停下人工核对。真实部署还需项目方提供权威入住事件、持久化唯一约束、撤权与恢复机制和服务端实际写入证据。不能将替身改名后用于发卡。

## 回退

停止新站演练，先保留脱敏结果与待核记录。由项目方在配套版本仍在时恢复此前的测试门锁配置和站点配置，核对其生效。仅对无后续修改的试验副本，从 `kamra-pms` 源码根目录执行。遇到差异即停止，改用已保留的原测试镜像核对。

```sh
git -c core.autocrlf=false apply -R --check ../kamra-3/flow/flow.patch
git -c core.autocrlf=false apply -R ../kamra-3/flow/flow.patch
git -c core.autocrlf=false apply -R --check ../kamra-3/offline.patch
git -c core.autocrlf=false apply -R ../kamra-3/offline.patch
python -B ../kamra-3/flow/verify.py . --check-only
```

恢复同版前端资源及服务加载状态。反向补丁不会撤销业务数据、账本、浏览器记录或外部动作，不能用清空记录解决待核。演练文件由项目方按隔离数据留存要求管理。

**回传最少信息**可只写版本、入口、第一处差异或停止动作、各步次数、脱敏结果类别，以及是否能用提交前的引用查询。需要的厂商字段仍以[最小合成样例](../sample.json)为准。没有可分享资料的项目写“待核”或“缺失”即可。
