# 同欣 #3　六次合成确认与公开入口对照

**结论**　公开 R1422 有业务路由、员工与房间授权检查、设备映射校验以及部分待审端口。没有找到把这些能力接成获准发卡服务的公开启动入口，也没有找到能证明本次整卡授权完整的正式来源。项目方现场版本未知。六次 HTTP 200 都表示隔离环境的房锁与单房策略确认返回成功，实际预约落账、写入和同卡核验均未发生。

核对范围是指定基线 `3fdd91b`、本单审查版 `a73fa4e` 及 12 月 28 日核对时项目仓库的两个公开分支。相对基线，`main` 的 `d08f86c` 只改根目录说明，`review-r1422` 的 `7b40514` 只加结果和离线测试。未把另一隔离版本或现场视为同版。本目录仅含说明和[独立核对脚本](check.mjs)，不改 R1422、启动配置或 PR。

## 六次 200 到底做了什么

[页面驱动](../R1422/review-3/route-ui.html) 21–78 使用合成身份进入 `enterProduct`，由浏览器执行两个入口的事件。前台和登录脚本取自审查版，页面容器、时间、请求转送及员工登录态为测试环境。下面是 [39 组入口对照](../R1422/review-3/route-ui.mjs) 中全部六个 `evidence-confirm=200` 的场景，按每份副本计。每组仅确认一次，六次均调用合成准备来源、消费一次预览、调用策略确认及替身宿主准备各一次。

| 页面 / 场景 | 保存 | 预览 | 证据确认 | 替身读卡 | 第一个停止位置 |
|---|---|---|---|---|---|
| 入住 / allowed | 1 | 1 | 1 | 0 | 等待本人另行确认读卡，测试在此结束 |
| 房态 / allowed | 0 | 1 | 1 | 0 | 同上 |
| 入住 / read-veto | 1 | 1 | 1 | 0 | 确认返回后切为仅查询，页面未发读卡请求 |
| 房态 / read-veto | 0 | 1 | 1 | 0 | 同上 |
| 入住 / write-veto | 1 | 1 | 1 | 1 | 显式模拟读卡后切为仅查询，页面未发写卡请求 |
| 房态 / write-veto | 0 | 1 | 1 | 1 | 同上 |

这六组准备来源 / 消费 / 策略 / 替身宿主准备 / 显式读卡 / 执行 / 读回合计为 **6/6/6/6/2/0/0**。六次都未调用原组合的 `reserveOperation`。39 组中的另两次页面确认因单独撤回本操作证据而返回 403，见 `lost-proof`。晨间旧预览对照另计。

## 从哪一步开始不同

产品文件以下相对 `R1422/local/local-only-R538/`。表中行号未另标时以 `a73fa4e` 为准。`app/` 和 `web/` 均在 `候选只读副本/` 下。

| 环节 | 原模块与检查 | 六次 200 的替代项或差异 |
|---|---|---|
| 服务组装 | [startup.mjs](../R1422/local/local-only-R538/startup.mjs) 77–85 使用 `createOriginalSoftwareCardComposition`、`createTongxinProductApp`、`createOriginalProductServer`，以 `previewOnly` 包住 `scopedHandler` 和检查入口 | **最早的组装差异**在 `review-3/route-ui.mjs` 133–151 的 `snapshot`、`endpoint`。使用产品 HTTP 服务，传入的是隔离业务处理器与测试状态，未走默认仅预览外层。六组没有走原厂家登录。原 `scopedHandler` 专门为厂家登录管理请求上下文，不授予发卡权限 |
| 页面与状态 | `web/product-login.js` 的 `enterProduct`、`web/software-connection.js` 的 `同欣入口判定`、`复核同欣入口` 和 `同欣单房证据确认` 检查入口、预览及本人勾选。外层限制只能收紧界面 | 浏览器最早可见的差异是 `/api/product/readiness`。六组的 `business` 状态来自脚本 18–20 行。它只能让页面继续核对，不是独立授权。基线没有新增的入口字段 |
| 保存和确认 | `preview-only.mjs` 的 `previewOnly` 只额外转交预览。保存和确认交给 `query-only.mjs` 的 `queryOnly`，**首先在外层 403**，错误为 `query_only_route_disabled` | 六组进入原 `createHotelScopedApp`、`createApp` 及其路由，见 [api/server.ts](../R1422/local/local-only-R538/候选只读副本/app/src/api/server.ts) 497–510、647–666。仅入住组实际调用原入住服务。厂商检查入口由原工厂配非活动合成依赖构造 |
| 身份、住单与角色 | 原会话解析、员工租约观察、房间授权 `authorizeRoomCard`、`issue_card`、住单版本与时限检查都在应用内 | [frontdesk-flow.test.mjs](../R1422/frontdesk-flow.test.mjs) 的 `fixture` 39–81 提供内存数据库、角色、时钟和审计替身。没有真员工登录、SQL 事务或真实审计写入。原宿主的 `currentEmployee` 复核不能从这六组推定 |
| 房态准备 | [tongxinCardDesk.ts](../R1422/local/local-only-R538/候选只读副本/app/src/application/tongxinCardDesk.ts) 的 `issueEvidencePreview` 调用 `previewBlock('prepare', roomId)`。默认在这里 **403**，错误为 `tongxin_preview_disabled`，未调用选机与准备来源。仅准备模式仍须核实映射和当前厂家会话 | `fixture` 89–103 提供合成准备判定、固定选机、准备句柄、空的 `assertCurrent`、物理证据和策略回调。没有走正式映射或登录取证 |
| 确认许可 | 基线 `tongxinCardDesk.ts` 97 行固定返回 `executionEnabled:false`。本单审查版 138–140、172–206 经 `canOfferConfirmation`、`requireReady` 校验原操作与单次许可。`createTongxinProduct.ts` 29–36 按服务端依赖装配 | `fixture` 82–88 直接返回合成 `issueReadinessFor`，没有调用 `review-3/scoped-readiness.ts` 的适配草案。104–108 用内存预览账本代替 `preview-journal.mjs`。拒绝旧预览和单次消费逻辑仍由应用执行 |
| 宿主与读回 | `issueEvidenceConfirm` 校验房间、选机和证据，原应用在 `tongxinCardDesk.ts` 263 行调用宿主准备 | `fixture` 109–132 的 `issueHost.prepare` 只核对操作和住单，返回待读卡上下文。`readGuestCard` 仅模拟回执。执行与读回替身在这六组均未调用，不能认定已提交预约 |

## 用原组合定位首个拒绝

以下是 **独立 HTTP 探针**，不从被禁用的页面点击，不与六次成功合并。保留产品服务、默认路由包装、原员工与房间检查、原选机和映射复核、原预览日志方法及运行组合。合成数据库、员工、设备映射、时钟和审计写入。设备、厂家登录、外部请求、真实事务入口如被调用就让测试失败。除明确标出的最后一行外，不替换原准备方法。

| 场景 | 对外结果和首个原因 | 映射读取 / 准备来源 / 消费 / 策略 / 宿主 |
|---|---|---|
| 默认入住保存、仅查询的房态预览、独立确认，分别测试 | 各 403，外层 `queryOnly` | 各 0/0/0/0/0 |
| 默认房态预览，角色和住单有效 | 403，原 `previewBlock` 拒绝准备 | 0/0/0/0/0 |
| 隔离仅准备，缺发卡角色 | 403，`op_not_permitted` | 0/0/0/0/0 |
| 隔离仅准备，第二次映射版本变化 | 403，`R1117/plan.mjs` 的 `pinMapping` 拒绝，`mapping-changed` | 2/0/0/0/0 |
| 同上但映射一致，缺厂家会话 | 403，原组合 `pinPreparationLease` 拒绝，`local-manufacturer-login-required` | 2/1/0/0/0 |
| 仅将上行准备结果换为合成预览 | 预览 200，许可为否。用本次引用独立请求确认，外层仍 403。原日志保持 reviewed | 2/1/0/0/0 |

映射变化和缺登录对外同为 `evidence_preparation_unavailable`。内因由隔离调用观察得出。不能根据普通 403 推断厂家登录失效。

另查通用 API。`app/src/api/server.ts` 2130–2140、2187–2200 的 `startApi` 进程入口没有装配 `frontDesk` 和 `cardDesk`。单独用默认 `createApp` 和有效合成会话，房态、保存、预览、确认、入口状态五个路径均返回 404。此测试没有启动通用服务进程，也不表示另行注入依赖的版本一定返回 404。

## 授权来源和最少材料

- 已有的 `currentIssueEmployee.ts`、`employeeLeaseObserver.ts` 和原选机检查可核对员工、会话、角色、房间与绑定。进程内租约只作失效观察。原组合 `runtimeReadiness()` 的登录是跨上下文汇总，不能代替当前操作认证，硬件未核实，预约与写前范围固定拒绝。
- [原运行组合](../R1422/local/local-only-R538/原软件实际发卡运行组合_待审核_20261218.mjs) 106–110 的 `getAuthenticatedHost` 默认先拒绝实体执行，`runtimeReadyForReservation()` 也固定为否。未到 `tracking.remember`、`trackReservation.run` 和 `提交后单房SQL来源_待审核_20261218.mjs` 的 `reserveOperation`。即使有 `同op预约创建端口_待审核_20261218.mjs` 的预约事务代码，仍需本次持久提交回执。独立宿主拒绝可用原 `repro.mjs` 另测。
- [延迟准备读卡发卡桥](../R1422/local/local-only-R538/延迟准备读卡发卡桥_隔离草案_20261217.mjs) 的 `execute` 在创建写入器前调用 [写前范围门禁](../R1422/local/local-only-R538/写前授权范围待证_隔离草案_20261218/写前范围待证门禁_未接线.mjs) 的 `holdPreparedUntilScopeContractConfirmed`。这个路径始终拒绝，授权列表缺失、为空或非空都不能独自证明整卡范围。旧 SQL 来源 153 行把业务受理映射为 `succeeded`，不足以证明本次写入。
- **先给一份脱敏版本差异即可继续对接。** 标明正常前台、实际服务和宿主对应版本、组装位置、外层限制及本次操作许可来源。若有等价接口，附就绪与拒绝各一份合成例，标明原员工与厂家会话、设备归属、时效和撤销条件。缺失处可直接注明。无需凭据、真实标识或原始日志。
- 最终仍需项目方确认获准的持久预约、显式读卡后整卡范围、实际写入和同卡同操作的 101 房间及起止读回判据。我方可独立维护离线对照、界面限制、逐步授权、防重和未知待核，收到接口后做应用适配和回归。审核、部署和实体操作由项目方负责。未知结果不重发。

## 离线复跑与撤回

Node.js 24.24.0，无需安装包。只用干净导出，保留原字节和换行，禁止运行 `startup.mjs` 或接入现场。

1. 在本提交根目录运行 `node --experimental-transform-types entry-3/check.mjs`。脚本先核对 16 个相关文件摘要，使用随机本机回环端口，在临时目录写两条合成预览标记。检查 5 个通用 API 路径和 8 个独立对照。输出九列依次为进入内层的 POST、选机、映射读取、准备来源、预览登记、标记已审、消费、策略确认、宿主准备。
2. 对照基线时，在单独导出的 `3fdd91b` 根目录仅添加本提交的 `entry-3` 目录，运行同一命令。每版两份副本各 13/13，除版本行外输出相同。此脚本不在其他版本上推断结论。
3. 复核六次 200 时，仅在 `a73fa4e` 或本提交的 `R1422` 目录运行 `node --experimental-transform-types frontdesk-flow.test.mjs --route-ui`，在 120 秒内用本地 Chromium 内核浏览器打开终端给出的一次性地址。先跑应用 81 项，再看浏览器 39 行中 `confirm=200` 的六行。详细说明见[入口补丁](../R1422/review-3/README.md)。
4. 本次仅增加测试和说明，撤回可直接切回 `a73fa4e`。没有新增业务代码、授权标志或部署步骤。工程入口原有的 163 条类型诊断仍待正式构建环境核实。
