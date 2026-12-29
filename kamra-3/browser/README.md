# 同欣 101 首发 · 从完整 Kamra 前端复跑

从**住单列表**或**房态看板**点击入住，分别数浏览器请求、合成住单保存、首发占用、模拟提交、查原号和读回。浏览器加载完整构建，PMS 和读写请求仅进入隔离替身。项目方可以先在新目录核对，**不需要站点账号、bench、数据库服务、发卡器或浏览器调试端口**。

本提交保留 [780786d](https://github.com/huangyuanv/tongxin-hotel-lock-integration/tree/780786d383366f1ab0a1eef948f28fcd2d4887b2/kamra-3/flow) 的全部文件，另给出 [一个共享弹窗文件的补丁](nested.patch)。第三层不改发卡判据、服务端、权限或数据库结构。正式写卡与注销仍关闭，主动增卡不在本次首发内。**BC 新站的确认步骤、回退和厂商问题见 [STATION.md](STATION.md)**。

## 复跑入口

将本次提交里的**整个** `kamra-3` 与干净的 [Kamra 544671f](https://github.com/Kamra-PMS/kamra-pms/tree/544671fbd503d069fd08c5baf1e232f7b426cc63) 源码 `kamra-pms` 并排放置。不能只下载 browser 子目录。以下均从 `kamra-3` 执行。每一条命令确认成功再继续。所有输出都选未使用的新目录，路径尽量短。无需修改源码、系统设置或 npm 配置。

```sh
python -B browser/prepare.py ../kamra-pms --check-only
python -B browser/prepare.py ../kamra-pms ../bc-build
python -B browser/run.py ../bc-build ../bc-report --browser "/path/to/installed/chrome" --jobs 2
python -B browser/test_station.py ../bc-build ../bc-snapshot-tests
```

- **首次取依赖**　第二个命令默认使用本机 npm 离线缓存。如需从获准包源补齐，在这个命令末尾加 `--fetch`，执行 `npm ci --include=dev --include=optional --ignore-scripts --no-audit --no-fund`。若上次已创建输出，换一个新目录。不要重写锁文件或跳过完整性检查。构建仅在新目录进行。真实站点请另走 BC 的审核流程。
- **浏览器**　第三个命令将示意路径替换为已安装的本机 Chromium、Chrome 或 Edge 可执行文件。Windows 例如 `--browser "C:\Program Files\Google\Chrome\Application\chrome.exe"`，Linux 可用已获准且支持沙箱的本机 Chromium。若已有与锁定 Playwright 匹配的本地浏览器缓存，也可省略此参数。使用普通用户和可用的浏览器沙箱。无浏览器、运行库不齐或启动被拒时，记录首个启动错误。不要关沙箱，也不用开放站点。
- **先看关键步骤**　第三个命令可加 `--quick`，共 62 组。默认中文，`--lang en` 切英文。`--jobs 2` 同时跑两个独立上下文，内存紧可省略，默认串行。更换语言或重跑只需换新的报告目录，复用未改动的构建目录。若 Node 不在 PATH，可给两个脚本加 `--node` 和可执行路径。准备阶段也可用 `--npm-cli` 指定本机 npm-cli.js。
- **看结果**　构建成功看 `bc-build/build.json`。浏览器整轮成功才生成 `bc-report/summary.json` 与 `browser.json`。中途失败时看 `STOP 版本 入口-场景 步骤` 和 `progress.jsonl` 的最后通过项。预检不匹配会以 2 退出。只需回报版本、组数、首个停止点和脱敏计数，不能把生成页面或编译成功当作浏览器验证通过。无需上传整个输出目录。
- **若只需安装前核对**　第一个命令不安装依赖。原 [flow/verify.py](../flow/README.md) 可单独核对两层服务端与 110 组轨迹。已有的服务端结果仍可使用。本目录另做完整前端和浏览器验证。

### 固定输入和版本

- 本地离线 Python 3.12.10 或 3.14.6，启用断言、含 sqlite3。Git 2.55。Python 组件只用标准库。真实 Frappe 16.66.0 按其 [版本要求](https://github.com/frappe/frappe/blob/v16.66.0/pyproject.toml#L7) 使用 3.14 系列。
- Node 24.24.0，npm 11.20.0。上游 [frontend/package-lock.json](https://github.com/Kamra-PMS/kamra-pms/blob/544671fbd503d069fd08c5baf1e232f7b426cc63/frontend/package-lock.json) 的 LF 字节 SHA-256 为 `d5e1b465259455b356215d740231286477f394f3c365d53481b7286a739f74a9`。使用同一份 [package.json](https://github.com/Kamra-PMS/kamra-pms/blob/544671fbd503d069fd08c5baf1e232f7b426cc63/frontend/package.json)，不另装 Playwright 或更换原有 overrides。
- React 与 React DOM 19.2.7，scheduler 0.27.0，lucide-react 0.525.0，TypeScript 5.9.3，Vite 6.4.6，esbuild 0.25.12，Playwright 与 Playwright Core 1.61.1。**Playwright 包版本不固定系统浏览器版本**，报告单独记录浏览器引擎。Windows x64 本次装入 101 个依赖，其他平台的可选原生包数量可以不同。
- [361 个前端输入](frontend.json) 和 [原 34 个输入](../flow/checks/inputs.json) 去重共 374 个。源码预检按 Git blob 和字节数核对，文本 CRLF 单列后在副本内规范为 LF。检查 `frontend/src` 和 `frontend/public` 多余路径。只复制列出的文件，不带入站点数据、已有构建、node_modules 或 .env。不能外推为整个镜像同版。
- 准备脚本在输出根目录安装一份公共依赖，分别对第一层、两层、三层源码执行 `tsc -b` 和 `vite build`。新建独立回退副本逐层反向应用，验证每层文件集合与字节。产物里每版实测 236 个入口 HTML、JS 和 CSS。原有语言包混合导入及大块提示仍在。源码若已经应用三层，用 `python -B browser/applied.py ../kamra-pms` 核 377 个路径。具体流程见[应用与回退](STATION.md#2-应用回退与版本校验)。

## 为什么增加第三层

原联测加载了住单详情，但没有包含列表外层的 Sheet。完整前端从 `/kamra/reservations` 打开原住单，再进入入住，会同时存在两个弹窗。旧版本的两个 document 键盘监听器会响应同一次 Esc。即使入住层要求等待结果，外层仍可能被一起关闭。房态入口 `/kamra/room-board` 在进入入住向导时卸载了原抽屉，只留下一个弹窗。

[第三层补丁](nested.patch)只改 `frontend/src/components/ui/sheet.tsx`。嵌套时让子层先处理 Esc，忽略持续按键产生的重复事件，最后一层关闭时再恢复页面滚动。该组件由多个页面共用，若 BC 另有自定义弹窗或快捷键，应补测其关闭行为。核对包含外层单独关闭、入住前取消、保存已处理而响应尚未返回时按 Esc、已完成、待核、回执丢失及正常返回按钮。

| 对照 | 住单详情 | 房态看板 |
| --- | --- | --- |
| 780786d，保存完成但尚未收到响应时按 Esc | 两个弹窗都消失 | 保留入住层 |
| 三层合用，同一时点 | 保留两层，等待返回 | 保留入住层 |
| 780786d，在回执丢失、提交待核、已核对三个状态按 Esc | 3 组都丢失原详情 | 3 组都回到房间详情 |
| 三层合用，同一动作 | 3 组都回到原住单 | 3 组都回到房间详情 |

旧版退出弹窗不证明业务被取消。应核对原状态，避免再点一次入住。

## 本地结果与读法

[脱敏计数](observed.json)按版本和入口分列。下表与报告里的 `prior` 为第一层，`baseline` 为前两层，`flow` 和 `restart` 为三层。完整轮 154 组，含第一层 6 组、未加第三层的对照 18 组、三层完整界面 110 组及独立重启 20 组。快速轮选取 18 组三层界面，其他三类保留。对照和重跑不累加成业务笔数。

| 本地 Windows x64 | 语言与命令选项 | 结果 |
| --- | --- | --- |
| Python 3.12.10、Chrome 159.0.8154.113 | 中文 `--jobs 2` | 154 组符合预期，含旧版故障对照 |
| Python 3.14.6、Edge 159.0.4402.78 | 英文 `--jobs 2 --lang en --quick` | 62 组与上述同名同版本记录逐项一致 |

两份独立构建逐版核对 HTML、JS、CSS 的文件名和摘要，相同版本均一致。`test_station.py` 在两个 Python 版本各通过 24 项只读检查，覆盖缺少提交后事件、原状态变化、权限不足和账本不可读。

| 场景 | 每入口一次确认后的浏览器入住请求 / 合成保存 |
| --- | --- |
| 第一层 3f708d6，先保存再丢响应 | 2 / 1 |
| 780786d、三层合用，先保存再丢响应 | 均为 1 / 1 |
| 第一层，请求均未进入入住处理 | 2 / 0 |
| 780786d、三层合用，请求未进入入住处理 | 均为 1 / 0 |

**如何读计数** 浏览器的 request 事件与拦截器收到的动作顺序分别计数，入住请求看 `arrivalPosts`，前台模拟提交请求看 `browserSubmit`。合成 Reservation 的保存次数是 `documentSaves`。特例 `same_name_reentry` 含测试端另做的撤销和重住，共 3 次保存。单次占用、替身调用和读回另看 `claim`、`simulatedSubmit`、`readback`、`matched`。同一浏览器提交尝试可以在进入服务前中断，或在写前被拒。只读的刷新请求与提交分开。三层 110 组里有 86 次浏览器提交请求，其中 66 次到达替身，单组最多 1 次。52 次模拟读回中 36 次相符。其余包含正常拒绝、待核及手工模式对照。实体调用均为 0。

**怎样测重启** 两入口各 10 组。先关闭测试页面，结束处理请求的 Python 进程，再启动独立进程。仅合成 PMS 记录从测试快照恢复，复用原 SQLite 文件，不重新预置。合成时钟前移 15 分钟，重开另一入口。服务端核对原在住事件、操作和请求引用，浏览器保留同一隔离上下文的存储。原号可查到写入的，按一次查询和一次模拟读回核实。仅受理或未知的保持 pending。另测已确认写入但浏览器丢回执、完成读回后丢回执、未送达、写前过期、登录变化和私有卷不可见。没有二次提交。强制中断边界仍见 [flow 服务端测试](../flow/README.md#本地结果与对照)。

**实际覆盖范围** Playwright 使用完整 Vite 构建，打开普通页面、点击列表行或房间按钮，再使用用户可见控件与键盘。没有替换浏览器的 fetch。路由在浏览器本地被拦截，测试程序通过标准输入输出把关键业务请求交给合成处理器。壳层的身份、菜单、列表、通知等均为测试数据，PMS 使用选取的上游函数和合成依赖。屏蔽服务工作线程、实时推送与通知声音。没有真实 HTTP 服务、Frappe 认证和数据库事务、真实站点重启、设备或厂商通信。丢回执用拦截器在合成保存前或后中断响应，不代表站点链路已验证。

**下一步**　由 BC 在新站核对两入口、提交后事件、原存储和授权会话，发卡团队核实回执全丢后的原号查询与实写证据。请参考 [BC 核对单](STATION.md)。本包不能作现场验收依据。
