# BC 新隔离站与厂商核对单

仅核对同欣 101 **首发**。主动增卡、换卡、注销保持关闭。项目方审核安装、执行和回退。现有带历史数据的站点保持原样。本包没有实体驱动，不能切换为真实写卡工具。这里的新站步骤待 BC 执行。

## 1. 先把两类环境分开

- 本包的离线工作目录用 Python 3.12 或 3.14，Git、Node、npm 和浏览器。无需 bench。
- 新站为 Kamra 2.8.16，请另核实 Frappe、Payments 是否仍为 16.66.0 和 16.0.2，确认定制差异。公开 [Frappe 16.66.0 的项目声明](https://github.com/frappe/frappe/blob/v16.66.0/pyproject.toml#L7) 要求 Python 3.14 系列。不要为了运行本包而调整已有站点的环境。
- 仅新建无历史记录的隔离站。先核对 [原站点检查单](../flow/SITE.md) 的三步。只用一台测试主机、本地持久文件系统、隔离站独立的 private 目录和合成数据。禁止连生产、外部通知、真实接口或设备。确认没有同名适配器或其他自动发卡订阅。
- 在同一构建源上按顺序应用三层差异，清单见下节。检查站点进程加载到对应代码，核对 `Reservation.on_update` 与 `on_trash` 的观察函数、门锁设置注册项、前端入口及实际加载脚本。新浏览器配置下核对，避免带入旧资源或待处理记录。浏览器联测禁用了服务工作线程，无法代表站点离线缓存行为。

## 2. 应用、回退与版本校验

仅在一次性、完整、LF 换行的 `8e16956` 源码副本中执行。目录与 `kamra-3` 并排。每条成功再做下一条。若已按[本版清单](../PORT-216.md)应用 2.8.16 的前两层，先用 `python -B ../kamra-3/flow/compare.py --source .` 核对，并核对其余定制，再仅应用第三层。若此前已经改过 2.8.15，另取一份干净的 2.8.16 副本重新开始。不得用测试输出目录代替整套 Kamra 源码。

```sh
cd kamra-pms
python -B ../kamra-3/browser/prepare.py . --check-only
git -c core.autocrlf=false apply --check --whitespace=error ../kamra-3/offline.patch
git -c core.autocrlf=false apply --whitespace=error ../kamra-3/offline.patch
git -c core.autocrlf=false apply --check --whitespace=error ../kamra-3/flow/flow.patch
git -c core.autocrlf=false apply --whitespace=error ../kamra-3/flow/flow.patch
python -B ../kamra-3/flow/compare.py --source .
git -c core.autocrlf=false apply --check --whitespace=error ../kamra-3/browser/nested.patch
git -c core.autocrlf=false apply --whitespace=error ../kamra-3/browser/nested.patch
python -B ../kamra-3/browser/applied.py .
```

通过表示 377 个指定路径匹配。根目录外的配置、其余后端、环境变量和运行镜像仍由 BC 核对。按获准流程构建前端，空白构建副本可在 `frontend` 下执行 `npm ci --include=dev --include=optional --ignore-scripts --no-audit --no-fund` 及 `npm run build`。Vite 会重建该副本的 `kamra/public/frontend`。例如在源码根目录执行 `python -B ../kamra-3/flow/compare.py --assets kamra/public/frontend ../image-copy/kamra/public/frontend`，将后一个参数替换为 BC 提取的**同次构建**镜像副本目录。这个命令同时检查第二层的三个前端标记，不能用它单独判断 `nested.patch` 已生效。两份第一层产物即使字节相同，也会因未包含第二层而返回 `match: false`。共享弹窗变动会改变其他依赖该模块的包名，请整体切换配套资源，不能只替换入口 HTML。旧版 `flow/compare.py --source` 仅用于前两层，它会把第三层的 `sheet.tsx` 报为差异。

只回退第三层时，保留测试记录，在无后续修改的同一副本执行下列命令。之后按项目方流程恢复同版资源并核实。全部回退则先停用演练、恢复原测试配置，再按[前两层回退步骤](../flow/SITE.md#回退)继续。遇到冲突应停下核对之前留存的测试镜像，不强制覆盖。源码回退不会撤销住单、账本、会话或外部动作。

```sh
git -c core.autocrlf=false apply -R --check ../kamra-3/browser/nested.patch
git -c core.autocrlf=false apply -R --whitespace=error ../kamra-3/browser/nested.patch
python -B ../kamra-3/flow/compare.py --source .
```

## 3. 正常前台与重启

1. **先核对业务入口。** 新站有权测试员工使用普通前台，酒店与站点时区均为 Asia/Shanghai。先确认可在无卡务动作下办理一笔测试入住，从住单列表与房态重开同一笔在住。若有押金、身份、夜审或房态阻断，保留首个停止点。不关保护。
2. **每个独立试验另用一笔尚未入住的虚构预订。** 101 空闲、已分房、当日到店次日离店、非日租，显式设置退房时间。选择仅供测试的同欣项。按 [SITE 第 2–4 步](../flow/SITE.md#仅供审批后的新隔离站) 由测试管理员配置一个 `kamra_tongxin_drill` 并一次性预置。预置只在入住前做。不要复用、删除待核账本或通过更改情形重试。
3. **员工办理。** 限原酒店与住单权限，并有 `Reservation` 的 `check_in_out` 和 `guided_check_in`。从 `/kamra/reservations` 点原住单，或从 `/kamra/room-board` 点 101，均用正常入住按钮。两入口独立测保存时，要分开使用可重置样例。重开对照则始终只查原住单。房态页和客房设置 `/kamra/rooms` 是不同路由。
4. **分别核对。** 浏览器只记 `kamra.api.check_in` 和 `kamra.tongxin_review.act` 的请求次数与动作名。站点按 BC 获准的测试计数分别记入住保存和已提交状态变化。房态应为 Occupied，在住应为 Checked In，账本有且仅有一次 arrival。不得从一条页面成功提示、单次请求、最终在住状态或一条 arrival 反推保存调用数。没有保存计数就写“未测”。丢包只在离线测试里模拟。
5. **待核后重开。** 优先用 `timeout_then_written` 和 `accepted` 各一笔。核对原记录，预览、勾选预约、显式模拟读卡、勾选一次模拟提交。进入 pending 后停止动作。BC 在员工停止操作时取得下文快照，按既定流程重启新站服务。站点身份、配置、合成 PMS 数据和私有持久卷应保留。未点任何操作前先复核同一快照，再用同一有效员工会话从另一入口重开核对。第一组只查原号，得到本次模拟写入证据后显式读回。第二组即便查询仍只受理，保持待核，无新提交。
6. **停止条件。** 账本缺失、配置不符、新会话、撤权、换绑和时段冲突均应停，不能靠重新预置、切换员工或重发恢复。若本站重启使原会话失效，记录为“持久数据核对情况 + 原会话已失效”，不能据此宣称员工恢复查询已通过。正式跨会话对账需要项目方定义独立复核权限、原操作关联和审计，不能直接继承旧写入权限。

### 可选的只读核对

[station.py](station.py) 是供 BC 审阅后在上述隔离站管理员本地控制台使用的独立辅助文件，无公开接口、注册或部署步骤。使用独立新控制台，不与业务写请求共用事务，操作暂停后再观察。只从已配置的测试住单、房间和原测试账本读取，不调用 act 或 provision。若独立站不允许执行该脚本，可按上面的状态与次数手工对照。

```py
# 新站重启前。将路径替换为已审阅的本地文件路径。
import runpy, frappe
from kamra import tongxin_review
observe = runpy.run_path("/LOCAL/REVIEW/kamra-3/browser/station.py")["snapshot"]
summary, local_mark = observe(frappe, tongxin_review)
print(summary)
```

只在 `check=SNAPSHOT_ONLY` 且已停在本次待核步骤时，保留本地的 `local_mark`，不要回传。重启后在新控制台重新执行上面前三行导入和加载代码，再在本地比较。

```py
from getpass import getpass
summary, _ = observe(frappe, tongxin_review, before=getpass("Local comparison only: "))
print(summary)
```

`sameSnapshot=True` 表示配置范围、本次在住事件、原操作与请求、阶段标记、事件顺序及模拟记录关联相符。它不证明员工仍有权限、真实厂商可查或实体写入。检查仅用于无并发操作的单机演练。任一不一致均先停。仅可回报状态和数字，不发本地比对值、路径、账号、配置、浏览器记录、标识、数据库或原始日志。

| 观察 | BC 下一步 |
| --- | --- |
| NO_ARRIVAL_YET | 仅预置，尚无已提交的入住事件 |
| NO_COMMITTED_ARRIVAL_IN_LEDGER | 保留已入住，检查对应服务是否加载挂钩、私有目录是否可用、提交后回调是否失败。不要重新入住 |
| MISSING_LEDGER 或 STOP_CHECK_TEST_SITE_AND_LEDGER | 停止，核对新站身份、合成配置、私有卷与账本可读性 |
| STAY_CHANGED 或 STATE_CHANGED | 暂停核对原操作和状态变化，不重写 |
| SNAPSHOT_ONLY | 仅取得观测值，继续由原授权员工从正常前台复核 |

[Frappe 16.66.0 的提交实现](https://github.com/frappe/frappe/blob/v16.66.0/frappe/database/database.py#L1225-L1259)在数据库提交后才执行回调，回调异常会被记录。由此可见，入住已保存仍有可能缺少账本事件。在本包中丢弃合成回调的对照只有 PMS 保存，未产生可继续的演练授权。没有在真实站点注入故障。

## 4. 厂商先澄清的最少问题

只需历史资料中可分享的接口版本、脱敏字段与合成状态。请优先答前两项，缺项或待核可直接注明。具体字段例见 [CONTRACT](../CONTRACT.md) 和 [sample.json](../sample.json)。

1. 允许独立于原软件调用的接口版本和运行环境是什么？能否在提交前持久保留厂商认可的预约号或请求号？由谁保证范围内唯一、保存多久、重启后能否查？
2. 回执全丢，凭该号可查哪些状态？“查无记录”是否可能来自延迟、排队、过期或未登记？宿主、网关、队列、设备端有无自动重试，同号重投是拒绝还是返回原结果？若没有提交前的引用，有无能唯一关联原操作的其他权威对账方式？
3. 由何处核验员工与厂家会话、发卡器及房锁归属、显式读卡、写前整卡授权、到期和撤权？能否明确区分未发、受理、实际设备写入、未知？实际写入证据如何关联本次操作及同卡授权读回，时间精度、时区与起止边界如何约定？

**正式对接仍缺**获准接口与独立调用许可、权威入住事件、持久唯一首发与审计、设备归属及授权判据、单次提交和查原号、受控实写与同卡读回。受理、通用成功标签、读到相同旧授权都不能证明本次写入。未知时只核对原操作，不重发、不交卡。现场由项目方审核并操作，最终要核对 101、本次操作、同一张测试卡和有效期起止。
