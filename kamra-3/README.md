# Kamra 2.8.16 · 101 住单与同欣房卡离线审查

**[BC 从这里开始核对 2.8.16](PORT-216.md)**　完整两入口演练请按[浏览器说明](browser/README.md)和[新站步骤](browser/STATION.md)依次应用三层。下文单独说明第一层及其历史问题对照，不要把第一层作为完整联测版。

本包只在新建的隔离副本中使用。**不会发卡、注销、连接厂家或证明现场写入。** 先核实入住，再核实房卡。选择 `tongxin` 后，登记数量、成功入住和业务受理都不能让前台显示已交卡。

- [应用补丁](offline.patch) 改动 14 个上游文件。只含源码差异，不附构建产物。基于 [Kamra 8e16956](https://github.com/Kamra-PMS/kamra-pms/tree/8e16956b0d68dd4e601c1610a58102aed7033656)，保留 [上游 Apache 2.0 许可](KAMRA-LICENSE.txt)。变更路径及摘要见 [manifest.json](manifest.json)。
- [合成证据](summary.json) 列出请求次数、显示结果、每组状态和关键文件摘要。对照项目方运行镜像时，先用 [preflight.py](preflight.py) 核对 [30 个输入](probe/pins.json)。只知道四个文件相同仍需核其他文件、定制和实际加载的前端。
- [对接清单](CONTRACT.md) 和 [101 合成样例](sample.json) 说明最小输入、超时处置与读回标准。[防重模型](simulation.py) 是独立的 SQLite 演示，**没有接入 Kamra**，不要部署或导入站点。

## 一、先跑不需要站点的检查

只使用干净的公开源码副本。以下命令假定本目录名为 `kamra-3`，旁边是固定提交的源码根 `kamra-pms`。从本目录执行，输出选未使用的新路径。本地用 Python 3.12 或 3.14（实测 3.12.10、3.14.6，含 sqlite3）和 Git（实测 2.55）。无需 pip、站点、凭据或设备。保持 Python 断言开启。

```sh
python -B preflight.py ../kamra-pms
python -B review.py ../kamra-pms ../run-216
```

预检只读固定路径。`compatible=true` 仅表示所列输入匹配。`line_endings` 另记只有换行的差别。若退出码为 2，先看 `different`、`missing`、`unreadable`。镜像没有 Git 元数据也能核。缺源码时由项目方在对应构建源核对，不向旧站补文件。不要把真实站点目录或数据放进测试包。

`review.py` 复制并核对输入，在输出目录应用补丁、检查 Python 语法和改后摘要、反向应用并逐字节比对 30 个规范化文件。它从源码中选取函数体，以合成对象代替 Frappe、权限上下文、数据库和发卡器。不会加载目标应用或执行 RPC 装饰器。`server-report.json` 记录结果，`old/backend.json` 与 `new/backend.json` 记录各组次数。没有 Node 时，到这一步就可以核对服务端和防重。

```sh
python -B test_simulation.py ../sim-216
```

此单独命令可选，`review.py` 已执行同一测试。用新的本机临时目录，避免网络共享盘的锁语义。检查 `result.json`，应有 64 个隔离场景、11 个附加证据判断和 0 次实体操作。每个场景最多一次 `claim`。子进程提交后退出、新进程重开原号、8 个竞争请求均有对照。这些结果不验证 Frappe 重启或厂家的防重能力。

## 二、重放原版和修改版页面

需要 Node.js（实测 24.24.0）、npm 和可运行 ES2022 的本地浏览器（实测 Windows 桌面版 Chrome）。依赖按上游 `frontend/package-lock.json` 固定。本次用 React 19.2.7、esbuild 0.25.12、TypeScript 5.9.3 和 Vite 6.4.6。已有同锁依赖可跳过安装。只在新建的源码副本安装，首次取包可能需要访问包源。准备好源码和依赖后回放可离线运行。

```sh
cd ../kamra-pms/frontend
npm ci --ignore-scripts --no-audit --no-fund
cd ../../kamra-3
python -B review.py ../kamra-pms ../ui-216 --modules ../kamra-pms/frontend/node_modules
```

从 `../ui-216` 依次打开下列子目录的 `index.html`，保持页面在前台直到显示 PASS 或 FAIL。不需要起服务。可用 `--node` 指定 Node 可执行文件，`--css` 指定同版构建产生的本地样式表。默认只加最少样式。生成 HTML 不等于执行了页面检查。

| 目录 | 行数 | 预期观察 |
| --- | ---: | --- |
| `old` | 13 | 原组件重现已知问题。9 组有登记数、取得入住响应且无写入实证的同欣样例均显示已交。超时还同时提示去制卡机。 |
| `same` | 13 | 新前端回放上组完全相同的响应，9 组误报降为 0。仅更换前端无法拦截旧后端的回调。 |
| `new` | 13 | 配套补丁下登记、重复入住和自动发卡受阻。首次入住各保存一次，同欣重开提示待核，手工对照保持。 |
| `room-old`、`room-new` | 5 + 5 | 从房态进入，重开仅查房态、房间详情和原住单。补丁下无同欣发卡回调。 |
| `settings-old`、`settings-new` | 2 + 3 | 原设置仅手工。补丁允许获准角色在原酒店范围选择离线同欣。只读角色不保存，注册失效时保存失败。 |

54 行含重复输入、手工及只读对照。PASS 表示符合每组预期。页面使用实际入住弹窗、住单、房态和设置组件，替换了 HTTP、路由及无关子组件。预登记及再次登记为函数层输入，不能由此推断现场按钮可用。`old` 与 `same` 的 `fixtures.json` 应逐字节相同。

**单独观察。** 原版预登记调用 0 次，有登记数的同欣入住调用一次，单纯重开只读。明确被拒后，另测补办页再次确认和在住后再次登记，各增加一次调用，请求起点由 15:00 变到 15:05。未对未知结果重发。入住回执丢失时原版还可再点，修改版只允许返回核对。12 项后端对照另含其他适配器、缺失注册、不允许入住的状态及旧卡字段。门锁配置存储异常时中止，不能按手工处理。

## 三、项目方在新隔离环境复核

按公开 Kamra 2.8.16 复跑。请核实新站是否仍使用 Frappe 16.66.0、Payments 16.0.2 和 Asia/Shanghai。尚未在该站运行。请使用可弃置的新副本、虚构 101 住单、无设备和外发能力的环境。先确认没有现成的同名 `tongxin` 定制或独立的入住事件发卡订阅。若有冲突或此站要求钥匙为入住硬条件，先记录停止点，不改变原权限或放松必填规则。

从本目录进入**另一份**未改动的完整源码 `../kamra-build`。下列构建会重建该副本的 `kamra/public/frontend`。不要在现有站点或存有定制产物的目录运行。

```sh
python -B preflight.py ../kamra-build
cd ../kamra-build
git apply --check --whitespace=error ../kamra-3/offline.patch
git apply --whitespace=error ../kamra-3/offline.patch
cd frontend
npm ci --ignore-scripts --no-audit --no-fund
npm run build
```

本地已分别对原版和修改版执行 `tsc -b` 与 `vite build`。两版均完成，均有语言模块混合导入和大文件提示。构建不代表 Frappe 已加载配套脚本。站点的安装、资产更新、缓存及重启由项目方按批准流程处理。没有数据库迁移或新生产端点。

1. 项目方在**新隔离站**先核对实际加载的前端和后端。可在已授权的测试控制台只调用下列单项检查。原框架的装饰器会建保存点并记录结果，失败时看返回元组第二项。不要在已有数据站运行整套评测。
   ```py
   from kamra.scripts import eval_harness as h
   h.t_tongxin_review()
   print(h.RESULTS[-1])
   assert h.RESULTS[-1][1] is True
   ```
2. 在设置的前台门锁项核对默认 `manual`。有权人员选择仅供离线核对的 `tongxin` 并重开查看。若只见手工，记录配置项、钩子和已加载资源是否同版。不要直接改库。
3. 用前台角色正常办理一次虚构住单。核对同一酒店、住单、房间 101、`Checked In` 和 `Occupied`。房态及住单各重开一次。只应提示未核实，无已交、重发或制卡指令。失联时只查原住单。钥匙步骤为必填或其他业务条件不满足时记下首个阻碍。
4. `tongxin_pending` 根据当前配置和在住状态生成。它只提示待核，不能说明已受理、拥有可查操作号或跨服务持久。测试适配器拒绝发卡和注销，不接真实设备。仅回传版本、差异路径、动作顺序、次数和脱敏状态。

## 四、回退

先停止隔离测试，保留合成结果。若在新站选过测试项，在原补丁仍加载时按授权恢复先前的配置并复核。只对没有后续改动的测试副本，从其源码根执行以下命令。有冲突就停止，使用原干净副本核对。

```sh
git apply -R --check ../kamra-3/offline.patch
git apply -R ../kamra-3/offline.patch
python -B ../kamra-3/preflight.py .
```

前端需从原源码重新构建或恢复配套的原测试镜像。项目方核对旧资源、默认项和业务状态。反向补丁不会撤销站点数据、后台任务或任何外部操作。现场仍须由获准人员从正常前台完成一次 101 实际写入和同卡授权读回，核对房间、起止及本次关联。
