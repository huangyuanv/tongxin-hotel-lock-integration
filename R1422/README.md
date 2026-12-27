# Issue #1 同欣101离线复现基线 R1422

在本目录运行 Node.js 24.24.0，无需安装依赖。使用两份独立干净目录，分别执行

    node --experimental-transform-types repro.mjs
    node history.mjs

仅用合成数据及回环 HTTP，使用临时文件日志。禁止运行 startup.mjs 或接入现场设备。公开版本用 fixture.invalid、FixtureLab 和合成数据库 GUID 替换环境标识，保留源码判断。SHA256SUMS 以此目录为根。测试固定 Date.now 和脚本生成的 UUID，模块内部随机标识不参与输出比较。

## 验收

- 入住和房态场景从共用准备处理器开始，分别构造对应页面状态。使用真实 HTTP 路由、模拟员工、住单、设备映射、SQL 和账号来源。检查前台绘制的 HTML，预览请求各1，确认按钮禁用，宿主调用0。源码 local/local-only-R538/候选只读副本/web/software-connection.js 1349、1387。此基线未模拟完整浏览器事件或入住提交，请承接方补齐两入口真实事件路径。
- 独立测试原宿主 prepare，每组调用1。只读配置拒绝 physical-card-execution-disabled。仅在隔离替身中切换配置，原宿主拒绝 prewrite-scope-contract-unverified-no-send。见 local/local-only-R538/原软件实际发卡运行组合_待审核_20261218.mjs 106–107。外部依赖调用0。此测试与前台分开，禁止将两段写成同一次请求。
- 对照回执离店时间差1毫秒应拒绝。history.mjs 验证同住单历史判重，9项断言通过。每组真实设备、厂家请求、真实数据库及写卡调用均为0。
- 交付命令、基线提交号、配置、每组唯一变量、预期和实际、首个停止点、文件行号及各依赖调用次数。两份干净目录的脱敏结果须一致。保留权限、授权及防重规则。预期禁用保留，若发现缺陷先给失败回归再附修复。验收仅覆盖离线定位。
