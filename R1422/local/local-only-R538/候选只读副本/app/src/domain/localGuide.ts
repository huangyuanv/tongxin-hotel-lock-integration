/**
 * 就地 AI 知识条目（总单第 16 项）。
 *
 * 目标不是「再开一个 AI」，而是把已经验证过的步骤沉淀成**有出处的条目**：
 * 服务员在房间 / 表单 / 设备旁点 AI，看到的是与当前这一步相关的规则指引，
 * 每条都写清「怎么确认做成了」和「什么时候别自己弄了，交给人」。
 *
 * 三条刻意写死的口径：
 *  1) **这不是模型诊断。** 没有调用模型，没有读本机、发卡器、门锁或数据库，
 *     也不会自动维修。界面上必须原话写出来（`GUIDE_NOTICE.certainty`），
 *     因为「AI 说的」最容易被当成「系统查出来的」。
 *  2) **验证级别是记录，不是形容词。** 一条条目只在它真正拿到证据的那个层级上标注；
 *     拿不到就标 `advisory`（仅建议待核实）。宁可低估，也不能把「界面上点得通」
 *     写成「对应品牌实卡现场通过」。
 *  3) **未验证的猜测不能写成确定维修方案。** 因此 `advisory` 条目必须带 `levelNote`
 *     说明哪一部分没有证据，并且必须有 `never`（不能做的事）与 `handover`（交给谁）。
 *     这三项由单测强制，不靠人记。
 *
 * 与「AI 使用次数」的关系：**不参与考核。** 每次读条目都会落审计 `guide.read`（谁、什么时候），
 * 这是操作留痕，不是使用统计；条目里不提供「谁点了几次」这种数，也不允许拿访问次数做员工考核
 * （`GUIDE_NOTICE.noScoring`）。
 *
 * 为什么放在服务端而不是前端写死：
 *  - 「这条已通过独立测试数据库」是服务端掌握的事实，让浏览器自述自己通过了什么，
 *    等于没有证据；
 *  - 界面上原来有 5 处平行的写死排障文案，口径已经开始漂移（详见第十六批报告），
 *    单一来源才能保证「同一现象在哪里点都得到同一句话」；
 *  - 读条目与业务操作用同一个登录会话，权限边界不因为「这是帮助」被放宽。
 * 代价是帮助依赖新构建：旧服务端没有这条路由时，界面明说「服务端还是旧构建」，
 * **不回退到写死文案** —— 否则两套口径会同时存在，谁也说不清哪句算数。
 */

/** 七类页面 + 系统设置，与界面导航码一一对应（前端 `menus` 用的是同一组码）。 */
export const GUIDE_PAGES = [
  { code: 'rooms', label: '房态图' },
  { code: 'room-settings', label: '客房管理' },
  { code: 'suites', label: '套房配置' },
  { code: 'devices', label: '设备管理' },
  { code: 'cards', label: '卡片管理' },
  { code: 'staff', label: '员工管理' },
  { code: 'reports', label: '查询与报表' },
  { code: 'lock-settings', label: '系统设置' },
] as const;

export type GuidePageCode = (typeof GUIDE_PAGES)[number]['code'];

const PAGE_CODES: ReadonlySet<string> = new Set(GUIDE_PAGES.map((p) => p.code));

export function isGuidePage(value: unknown): value is GuidePageCode {
  return typeof value === 'string' && PAGE_CODES.has(value);
}

/**
 * 验证级别四档（取自《就地AI行为知识库规范_20261103.md》）。
 *
 * 顺序即强弱：`demo` < `test_db` < `field_card`。`advisory` 不在强弱链上，
 * 它是「这一条没拿到对应证据」的显式状态 —— 不能和 `demo` 互相当同义词：
 * 演示过不等于在独立库里跑过，更不等于真实卡能开。
 */
export const GUIDE_LEVELS = [
  {
    code: 'demo',
    label: '已通过软件演示',
    meaning: '只在样稿 / 演示流程里走过，不写真实卡、不连真实门锁。',
  },
  {
    code: 'test_db',
    label: '已通过独立测试数据库',
    meaning: '在随机隔离库上跑过接口与界面并留了证据；仍不代表实体卡与开门。',
  },
  {
    code: 'field_card',
    label: '已通过对应品牌实卡现场',
    meaning: '用对应品牌实卡与真实门锁现场读回、试门通过。本项目目前没有任何条目达到这一档。',
  },
  {
    code: 'advisory',
    label: '仅建议待核实',
    meaning: '只有整理出来的规则，没有对应证据；不能当成确定维修方案。',
  },
] as const;

export type GuideLevelCode = (typeof GUIDE_LEVELS)[number]['code'];

const LEVEL_CODES: ReadonlySet<string> = new Set(GUIDE_LEVELS.map((l) => l.code));

export function guideLevel(code: string) {
  const hit = GUIDE_LEVELS.find((l) => l.code === code);
  return hit ?? null;
}

/**
 * 每条条目的共同抬头。单独成块，是为了让界面不必逐条重复这四句话，
 * 也为了让「不是模型诊断」这句只有一份来源。
 */
export const GUIDE_NOTICE = {
  /** 恒定 false。写成字段而不是文案，单测可以断言，界面也可以据此决定是否显示横幅。 */
  isModelDiagnosis: false,
  headline: '这是已整理的规则指引，不是模型诊断',
  certainty: '没有调用模型，没有自动读取本机、发卡器、门锁或数据库，也不会替你维修。',
  /**
   * 旧的写法是「这里不记录谁点过、点了几次」—— 那是**错的**：读条目会落 `guide.read` 审计，
   * 里面有操作者与时间。把「有审计」说成「没记录」，等于对操作员撒谎，也会让人以为查不了。
   * 现在分开讲：审计有，考核不许用。
   */
  noScoring: '访问帮助会保留操作审计（谁在什么时候读过）；访问次数不得用于员工考核或评分。',
  noPrivilege: '指导不改动你的权限。条目里写的是「该由哪个岗位处理」，需要时按流程申请，不在这里提权。',
} as const;

/** 条目结构：字段与规范里的九项一一对应，映射见下方 `GUIDE_FIELDS`。 */
export type GuideEntry = {
  id: string;
  title: string;
  /** 入口：七类页面里点得到它的地方（`pages` 可多值：同一现象在两个页面都能点开）。 */
  entry: { pages: GuidePageCode[]; where: string; step: string };
  /** 触发现象：操作者**看得见**的提示或症状。禁止只写「不能用」。 */
  symptoms: string[];
  /** 适用条件：软件版本 / 品牌型号 / 操作系统 / 数据来源；不知道的必须明说不知道。 */
  applies: { layer: string; scope: string; unknown: string };
  /**
   * 检查顺序：结构化，第一条的 `checkKind` 必须是 `'read'`。
   *
   * 原来是纯字符串数组 + 关键词正则筛第一条，Codex 审核指出两个问题都成立：
   *  ① 正则漏词 —— 裸「发卡」「提交」「格式化」「清空」都不在 `重(新)?…` 的框里；
   *  ② 正则会把「不要删除」这种**劝止**句误判成写操作。
   * 关键词只能筛字面，不能证明语义只读；所以改为由作者显式标注 `checkKind`，
   * 目录自检只认 `checkKind !== 'read'` 就拒，渲染器读 `.text`。
   * 这就是「结构化字段 + 人写正文」，不宣称自动证明语义只读。
   */
  checks: { checkKind: 'read' | 'write'; text: string }[];
  /** 处理步骤：前置条件 / 操作与影响 / 取消 / 失败 / 结果不明，五种分别写。 */
  steps: {
    precondition: string;
    action: string;
    ifCancel: string;
    ifFail: string;
    ifUncertain: string;
  };
  /** 完成依据：靠什么读回或记录确认，不能凭「点了按钮」推定成功。 */
  doneEvidence: string;
  /** 验证证据：对应的批次 / 测试编号 / 报告。没有证据就写「无」。 */
  evidence: string[];
  level: GuideLevelCode;
  /** 标 `advisory` 时必须说明「哪一部分没有证据」，避免整条被读成已通过。 */
  levelNote?: string;
  /** 需要人工接手：什么时候停手、交给谁、带什么非敏感信息。 */
  handover: { when: string; to: string; carry: string };
  /** 明确不能做的事。至少一项：这一栏是「不把猜测写成方案」的最后一道闸。 */
  never: string[];
  /** 已知阻塞：这条能力本身在本项目里就是不可用的，写明原因码。 */
  blocked?: string;
};

/**
 * 九项必要字段与结构字段的对应关系（单测按这张表逐条核，不靠人眼对文档）。
 * 左列是《就地AI行为知识库规范_20261103.md》的字段名。
 */
export const GUIDE_FIELDS = [
  ['任务与入口', 'entry'],
  ['触发现象', 'symptoms'],
  ['适用条件', 'applies'],
  ['检查顺序', 'checks'],
  ['处理步骤', 'steps'],
  ['完成依据', 'doneEvidence'],
  ['验证证据', 'evidence'],
  ['验证级别', 'level'],
  ['需要人工接手', 'handover'],
] as const;

const ENTRIES: GuideEntry[] = [
  /* ---------------- 业务登记与卡的分界：本批覆盖面最广的一条 ---------------- */
  {
    id: 'business-ok-card-pending',
    title: '业务登记成功了，卡还没办',
    entry: {
      pages: ['rooms', 'reports'],
      where: '房态图 · 房间右上角「AI」；入住 / 续住 / 退房窗口；查询与报表',
      step: '刚点完入住、续住或退房，看到的是业务结果',
    },
    symptoms: [
      '入住登记已保存，但没有任何卡片结果',
      '续住登记已保存，卡内有效期没有变',
      '退房登记已保存，卡拿回来还能开门',
      '界面只提示「业务登记已保存」',
    ],
    applies: {
      layer: '前台业务登记（入住 / 续住 / 退房 / 清洁）与卡片是两件事',
      scope: '本地测试版 + 独立测试数据库；界面为当前构建',
      unknown: '本机卡链未接入，卡内数据一条都没有验证过；真实发卡器型号与驱动未知',
    },
    checks: [
      { checkKind: 'read', text: '先只读刷新房态，确认这间房的房态和离店时间已按你的操作变了。（这一步不写卡）' },
      /* 「没记录 ≠ 没办过」：本系统没查到，只能说明**本系统**没查到，不能反推实体卡没被写过。 */
      { checkKind: 'read', text: '再看房态图右侧「持卡快捷操作」里这张卡最近一次结果：本系统没查到这张卡的记录，不能据此判断实体卡是否曾被处理。' },
      { checkKind: 'read', text: '若这次是续住，进续住弹窗逐张看是「已续」还是「待续」——同一房间的卡要一张一张确认。' },
    ],
    steps: {
      precondition: '业务登记已经保存成功（房态已变），并且你手上有这张实体卡。',
      action:
        '把两件事分开办：业务登记已经完成，不用再提交一次。卡按单张补——在住房点「发卡」补办；续卡在续住弹窗里逐张办理；查卡 / 退卡在右侧「持卡快捷操作」按当前卡办理。',
      ifCancel: '关掉卡片窗口不影响已经保存的业务登记，房态不会回滚。',
      ifFail:
        '卡片报错就按单张卡处理，不要把业务登记再提交一遍——重复提交会改掉别人刚改过的离店时间或房态。',
      ifUncertain: '先读卡核对这张卡的实际内容，核不清就留待核实，不要重复写卡。',
    },
    doneEvidence:
      '房态重新读回显示目标状态，并且这张卡有独立的读回结果；两者都拿到才算完成。只看到业务提示不算卡已经好了。',
    evidence: [
      '第八批 续卡绑定在住记录（B8：续卡目标来自库内当前入住，逐张确认）',
      '第十一批 前台流程与换房（B11：业务状态与卡片结果分开提示）',
      '第十四批 套房内登记照常（B14：套房内入住 / 续住 / 退房业务登记可用，套房卡禁用）',
    ],
    level: 'advisory',
    /* Codex 审第二处：这条原来标 test_db，但它的处理步骤含补办卡 / 续卡 / 查卡 / 退卡，
       完成依据还要求「这张卡有独立的读回结果」—— 含未验证的卡片步骤，就该按较低档标，
       与自己给无卡退房、换房定的规则保持一致。 */
    levelNote:
      '「业务登记与卡是两件事」这条业务边界、以及业务状态与卡片结果分开提示，已在独立测试库验证；'
      + '但本条的完成依据要求卡片有独立读回结果，而卡链未接入、读写均未验证，因此整条按较低档标注。',
    handover: {
      when: '业务登记已成功，但同一张卡反复写不进去，或卡内容读不出来。',
      to: '运维 / 厂商实施（门店负责人知情）',
      carry: '房号、业务办理时间、卡片末四位、界面上的准确提示原文。不要带密码或数据库连接信息。',
    },
    never: [
      '不要因为业务登记成功，就说「卡已经好了 / 已经能开门了」。',
      '不要在卡的结果不明时，把入住 / 续住 / 退房再提交一次。',
    ],
  },

  /* ---------------- 清洁确认：只改房态，不碰卡 ---------------- */
  {
    id: 'clean-confirm-boundary',
    title: '清洁确认只改房态',
    entry: {
      pages: ['rooms'],
      where: '房态图 · 待清洁 / 待核对房间上的「清洁确认」',
      step: '房间刚退出来，或状态显示待清洁',
    },
    symptoms: [
      '房间是待清洁，系统不让入住',
      '点「清洁确认」后不知道卡会不会被处理',
      '清洁完成后房间还是不能卖',
    ],
    applies: {
      layer: '客房清洁状态（房态）',
      scope: '本地测试版 + 独立测试数据库',
      unknown: '现场是否真的打扫干净，系统无从知道，只能由人确认',
    },
    checks: [
      { checkKind: 'read', text: '先看房间当前状态是不是待清洁 / 待核对。（只读，不改任何数据）' },
      { checkKind: 'read', text: '再确认现场确实已经打扫完成——这一步系统替不了你。' },
      /* 第三条是这条条目里唯一的写操作，显式标 write：结构上看得出来「先查后写」。 */
      { checkKind: 'write', text: '确认后再点「清洁确认」并勾选同意，状态转可售。' },
    ],
    steps: {
      precondition: '现场清洁已完成，且这间房没有在住记录。',
      action: '点「清洁确认」只保存房态为可售。不制卡、不使任何卡失效、不写门锁。',
      ifCancel: '不勾选就不会提交，房态保持待清洁。',
      ifFail: '失败时按界面给出的原因码处理；没拿到原因就如实记「原因未知」，不要自己猜成「房态被别人改过」。不要连点。',
      ifUncertain: '结果不明先只读刷新房态核对，不要重复提交。',
    },
    doneEvidence: '刷新房态后该房间显示为可售；只看一次提示不算。',
    evidence: ['第十一批 前台流程与换房（B11：清洁确认只转房态）'],
    level: 'test_db',
    handover: {
      when: '确认多次仍是待清洁，或房态显示与现场不一致。',
      to: '本店管理员 / 运维',
      carry: '房号、操作时间、界面提示原文。',
    },
    never: [
      '不要把「清洁完成」当成「卡已经处理过」——清洁不碰卡。',
      '不要用清洁确认绕过在住房间的退房流程。',
    ],
  },

  /* ---------------- 发卡机无响应 ---------------- */
  {
    id: 'encoder-cannot-read-card',
    title: '放卡后读不到卡',
    entry: {
      pages: ['rooms', 'devices'],
      where: '入住成功后的发卡窗口 / 在住房「发卡」窗口；设备管理 · 发卡机',
      step: '已把卡放到感应区，等待读取',
    },
    symptoms: [
      '放卡后界面没有任何反应',
      '一直提示「请放卡」',
      '提示读卡失败或超时',
    ],
    applies: {
      layer: '发卡器的供电、USB 连接与本机驱动',
      scope: '本机发卡器 + 对应品牌驱动；当前构建未接入卡链，本类条目全部为规则指引',
      unknown: '发卡器品牌 / 型号、驱动版本、DLL 位数均未取得，不推测',
    },
    checks: [
      { checkKind: 'read', text: '先只观察：发卡器指示灯是否亮、USB 线是否插紧、卡是否放在感应区中间。（不点发卡）' },
      { checkKind: 'read', text: '再看系统设备列表里有没有这台发卡器——系统不认，界面怎么点都读不到。' },
      { checkKind: 'read', text: '再看是不是同时开了两个客户端占着同一台发卡器。' },
    ],
    steps: {
      precondition: '手上这张是要办的那张卡，不是上一间房的旧卡。',
      /* Codex 审第一处：原来写成「灯不亮 → 换线 / 换 USB 口」「没有设备 → 装驱动」，
         这是把观察直接映射成维修方案。本项目没有一条这样的验证，改成「可能方向 + 由谁确认」。 */
      action:
        '把观察记下来再交人：灯不亮、系统里看不到设备、或同时有两个客户端，都是可能的方向，'
        + '但驱动、线材、USB 口、发卡器本体哪一个有问题，由运维按厂商文档确认。本条目不提供已验证的修复步骤。',
      ifCancel: '可以直接取消。取消只是停止后续操作；如果此前已经提交过写入，那张卡的结果仍须按「写卡结果不明」核对。',
      ifFail: '记录准确提示与时间后停止重试，不要反复点发卡。',
      /* Codex 审第一处：原来写「读不到卡就是一次都没写进去」—— 没有依据，且与结果不明保护冲突。 */
      ifUncertain: '读不到卡不能据此判断是否发生过写入；若此前已提交过写入，按「写卡结果不明」处理，先读回核对。',
    },
    doneEvidence: '界面显示出卡号，才算读到了卡。只看到「已放卡」不算。',
    evidence: [
      '第十三批 管理卡能力表（B13：卡链未接入，issue 恒 503 且一次不写）',
      '第十五批 设备台账只读（B15：设备五字段 / 蓝牙 unknown 原样显示）',
    ],
    level: 'advisory',
    levelNote:
      '本机没有接入卡链，也没有真实发卡器：「灯亮不亮 / 系统认不认」这些步骤在本项目里一项都未验证，因此整条按「仅建议待核实」标注。',
    handover: {
      when: '换线换口、只留一个客户端之后仍然读不到卡。',
      to: '运维 / 厂商实施',
      carry: '发卡器型号、驱动版本、指示灯状态、界面提示原文与发生时间。',
    },
    never: [
      '不要反复点发卡试运气。',
      '不要因为读不到卡就断定卡坏了或数据库坏了——这两件事都还没有证据。',
    ],
  },

  /* ---------------- 能读卡但写卡失败 ---------------- */
  {
    id: 'card-write-failed',
    title: '能读卡，但写卡失败',
    entry: {
      pages: ['rooms'],
      where: '发卡窗口 / 补卡窗口 / 续卡窗口',
      step: '卡已经读到，点确认后报错',
    },
    symptoms: [
      '读卡正常，点确认后提示写卡失败',
      '提示卡型不支持或卡片不可写',
      '提示发卡器连接中断',
    ],
    applies: {
      layer: '写卡通道与卡型参数',
      scope: '本机发卡器 + 对应品牌写卡接口；当前构建未接入',
      unknown: '各卡型实际可写参数与指令未知，不按通用协议推测',
    },
    checks: [
      { checkKind: 'read', text: '先把屏幕上的准确提示记下来，不要连续点确认。（只读）' },
      { checkKind: 'read', text: '再核对这次要办的卡型、房间、离店时间，是否和这张卡的用途一致。' },
      { checkKind: 'read', text: '再看发卡程序与厂家连接状态是不是中途断开。' },
    ],
    steps: {
      precondition: '这张卡是空白卡或允许重写的卡，不是客人在用的卡。',
      /* Codex 审第一处：「改参数后重来」在写入状态未知时等于直接重写，改成分两种情况。 */
      action:
        '先分清两种情况：提示明确是「卡型 / 参数不支持」且还没有提交写入时，可按界面支持范围换卡型后重试；'
        + '如果已经提交过写入、或提示含义不确定，先确认厂商错误语义与这张卡的实际状态，'
        + '确认不了就转「写卡结果不明」，停止重写。',
      ifCancel: '提交写入之前取消：不会写入，卡不变。提交写入之后取消：不能承诺卡还是原样，按「写卡结果不明」核对。',
      ifFail: '同一张卡连续两次写失败就停手，交运维核对通道，不要换卡硬试。',
      ifUncertain: '看下面「写卡结果不明」这一条——那是另一种情况，处理方式不同。',
    },
    doneEvidence: '写卡后重新读回，卡内房间与有效期与本次操作一致。',
    evidence: [
      '第十三批 管理卡能力表（B13：卡型—参数—范围能力表，未证实的一律列阻塞）',
    ],
    level: 'advisory',
    levelNote: '写卡通道未接入：本条目没有任何一次真实写入或读回，写卡是否可行尚未验证。',
    handover: {
      when: '两次写卡失败，或提示指向通道 / 驱动问题。',
      to: '运维 / 厂商实施',
      carry: '卡型、卡片末四位、界面提示原文、发生时间、发卡器型号。',
    },
    never: [
      '不要把「能读卡」当成「能写卡」——这是两条通道。',
      '不要靠卸载重装或删文件来「试一下」。',
    ],
  },

  /* ---------------- 写卡结果不明：最危险的一种 ---------------- */
  {
    id: 'card-result-uncertain',
    title: '写卡结果不明',
    entry: {
      pages: ['rooms', 'cards'],
      where: '发卡 / 补卡 / 续卡 / 退卡窗口；卡片管理 · 写卡预览',
      step: '点了确认，但没看到明确成功或失败',
    },
    symptoms: [
      '提示失败，但不知道有没有写进去',
      '点了确认后界面没反应，窗口自己关了',
      '断网 / 断电 / 程序闪退，正好发生在写卡时',
    ],
    applies: {
      layer: '写卡结果确认与待核实台账',
      scope: '本地测试版 + 独立测试数据库（待核实台账部分）；写卡本身未接入',
      unknown: '写卡中断时卡内实际状态未知，只能靠读回确认',
    },
    checks: [
      { checkKind: 'read', text: '先停手：保留这张卡和当前提示，不要再点一次发卡。（不做任何写入）' },
      { checkKind: 'read', text: '再只读卡，核对卡号、房间、有效期是否是本次操作的目标。' },
      { checkKind: 'read', text: '再看本次操作记录 / 待核实台账里这张卡的状态。' },
    ],
    steps: {
      precondition: '这张卡还在你手上，没有交给客人。',
      action:
        '把这张卡单独标成待核实：读回与目标一致才算办成；读不出或读回不一致，就保持待核实，等人工核实后再定。同一房间的其他卡各自按自己的结果算，不受这张影响。',
      ifCancel: '已经发生的写入不会因为关窗口消失，仍然按「结果不明」处理。',
      ifFail: '读回失败就停在待核实，不要靠再写一次来「覆盖」。',
      ifUncertain: '待核实状态可以跨刷新、跨重登、换一台机器看，仍然提示待核实——它不是浏览器里的一句话。',
    },
    doneEvidence:
      '读回结果显示这张卡的内容与本次操作一致；读不出就保持待核实，不能显示成功。',
    evidence: [
      '第九批 待核实卡跨刷新保护（B9：服务端持久记录，刷新 / 重登 / 另一标签页仍提示待核实）',
      '第十三批 能力表（B13：card_result_uncertain 定义为禁止自动重试）',
    ],
    level: 'advisory',
    levelNote:
      '待核实台账本身已在独立测试库验证；「写卡中断」这一现象没有真实卡证据、读写均未验证，因此整条按较低档标注。',
    handover: {
      when: '读回结果与操作目标不一致，或这张卡读不出来。',
      to: '门店负责人 + 运维；必要时由厂商核对卡片',
      carry: '房号、卡片末四位、操作时间、待核实记录编号、读回结果。',
    },
    never: [
      '不要自动重发卡、不要连续重写。',
      '不要把同房间另一张卡连带标成成功。',
    ],
  },

  /* ---------------- 无卡 / 换房 ---------------- */
  {
    id: 'card-not-returned-checkout',
    title: '退房时卡没收回（无卡退房）',
    entry: {
      pages: ['rooms'],
      where: '房态图 · 在住房「退房」窗口',
      step: '客人退房但卡片丢失或带走了',
    },
    symptoms: [
      '退房时找不到卡 / 客人说卡丢了',
      '界面问「有卡」还是「无卡」',
      '卡还在客人手上，人已经走了',
    ],
    applies: {
      layer: '退房业务登记与卡片回收 / 挂失',
      scope: '本地测试版 + 独立测试数据库（业务状态部分）',
      unknown: '各厂商「让实体卡失效」的实际生效机制未取得证据，当前一律不承诺',
    },
    checks: [
      { checkKind: 'read', text: '先只读查这间房到底有几张有效卡、哪几张在手——不要凭印象选「有卡」。' },
      { checkKind: 'read', text: '再看清楚窗口里「有卡 / 无卡」两条路各自会发生什么，选一条走；这一步只是看清楚，先不提交。' },
    ],
    steps: {
      precondition: '这间房的退房业务确实要办，客人在场或已授权。',
      action:
        '无卡退房只做业务登记：房态转待清洁。实体卡失效需要厂商侧能力，本项目没有这项证据，界面上也不承诺。卡的事单独记为待核实。',
      ifCancel: '取消不会改房态，也不会改任何卡。',
      ifFail: '业务登记失败就按界面给出的原因码处理；没拿到原因就记「原因未知」，不要重复提交。',
      ifUncertain: '业务登记结果不明先只读刷新房态核对，再决定是否重办。',
    },
    doneEvidence:
      '业务退房已从库内读回，并且每张卡的回收 / 挂失结果分别确认；部分成功不能报成全部成功。',
    evidence: [
      '第十一批 前台流程与换房（B11：有卡 / 无卡两条流程，部分失败不显示全部成功）',
    ],
    level: 'advisory',
    levelNote:
      '退房业务状态流转已在独立测试库验证；「让实体卡失效」这一能力未取得任何厂商证据、未验证，是本条目的主要待核实部分。',
    handover: {
      when: '需要让仍在客人手上的实体卡失效，或卡内数据需要核对。',
      to: '厂商实施 / 门店负责人',
      carry: '房号、离店时间、涉及的卡片末四位、客人离店确认方式。',
    },
    never: [
      '不要说「已远程把实体卡清掉了」——本项目没有这个能力证据。',
      '不要把部分收回当成全部收回，也不要把全部没收回当成全部已挂失。',
    ],
  },
  {
    id: 'room-change-cards',
    title: '换房：收旧卡、发新房卡',
    entry: {
      pages: ['rooms'],
      where: '房态图 · 在住房「换房」窗口',
      step: '已选好目标房间，准备收旧卡发新卡',
    },
    symptoms: [
      '换房后新房卡刷不开新房间',
      '旧卡还能开旧房间',
      '两间房房态对不上',
    ],
    applies: {
      layer: '换房的业务状态流转与两轮卡片操作',
      scope: '本地测试版 + 独立测试数据库（业务状态部分）',
      unknown: '旧卡失效与新卡写入的真实生效方式未取得证据',
    },
    checks: [
      { checkKind: 'read', text: '先只读查原房间全部卡是否收回——同房多卡要一起算，不能只收一张。' },
      { checkKind: 'read', text: '再确认目标房间是可售、干净、且已绑定门锁。' },
      { checkKind: 'write', text: '最后才动手：先办原房退卡，再办新房发卡。' },
    ],
    steps: {
      precondition: '原房卡已经实际收回（或在遗失流程里单独处理）。',
      action:
        '业务状态：原房转待清洁、新房转在住、离店时间保留。卡片：逐张退、逐张发，每张各自确认结果。',
      ifCancel: '取消不改房态；已经退掉的卡不会自己恢复。',
      ifFail: '卡失败不要自动回滚已经保存的房态——分开提示、分别留痕，由人决定下一步。',
      ifUncertain: '卡的结果不明按「写卡结果不明」处理，不要用再发一张来掩盖。',
    },
    doneEvidence: '两间房房态都从库内读回，且旧卡已退、新卡已读回；缺一项都不算换房完成。',
    evidence: [
      '第十一批 前台流程与换房（B11：换房业务状态一致，卡失败分开提示、不自动回滚）',
    ],
    level: 'advisory',
    levelNote:
      '换房的业务状态流转已在独立测试库验证；「旧卡失效 / 新卡能开新房」没有真实卡证据、未验证。',
    handover: {
      when: '新卡写不进、旧卡退不掉，或客人已经在门口等着进门。',
      to: '门店负责人 + 运维（必要时厂商）',
      carry: '原房号与目标房号、离店时间、卡片末四位、每张卡的结果。',
    },
    never: [
      '不要因为换房成功就说新卡能开门。',
      '不要自动回滚已保存的房态来「补」一次失败的发卡。',
    ],
  },

  /* ---------------- 权限不符 ---------------- */
  {
    id: 'permission-denied',
    title: '提示没有权限',
    entry: {
      pages: ['rooms', 'room-settings', 'suites', 'devices', 'cards', 'staff', 'reports', 'lock-settings'],
      where: '任意页面的操作按钮；房态图右侧持卡操作',
      step: '点了一个操作，被拒绝',
    },
    symptoms: [
      '提示「当前账号无此操作权限，未改变数据」',
      '提示 op_not_permitted',
      '看不到某些房间，或读卡务 / 套房提示无权限',
      '同一排班的人能做，我做不了',
    ],
    applies: {
      layer: '软件操作权限（岗位模板 + 房间范围），与实体卡能开哪些门无关',
      scope: '本地测试版 + 独立测试数据库',
      unknown: '各门店实际岗位配置未知，只能看本店员工管理里的当前设置',
    },
    checks: [
      { checkKind: 'read', text: '先看清提示里的原因：是「没有权限」，还是「没找到这个接口」——两者处理方向完全相反。（只读）' },
      { checkKind: 'read', text: '再看员工管理里自己的岗位与本店岗位模板允许的操作。' },
    ],
    steps: {
      precondition: '你已经登录成功，且不是「待改密」状态。',
      action:
        '按岗位申请对应操作；岗位由本店管理员在员工管理里配置。这个帮助不替你提升权限，也不会用别人的账号代办。',
      ifCancel: '被拒绝的操作没有改变任何数据，不需要「撤销」。',
      ifFail: '如果换到有权限的账号仍然失败，那才可能是功能或服务端问题，按「数据库 / 程序连接异常」排查。',
      ifUncertain: '不要在没看清原因码时反复点同一个按钮。',
    },
    doneEvidence: '换到有对应权限的账号后，同一操作拿到正常结果；不是靠刷新页面「出现」的。',
    evidence: [
      '第十五批 设备报表与设置（B15：E10b 前台读卡务 / 套房得 403 op_not_permitted，界面写「没有这项权限，未核对」而不是「未接入」）',
      '第十二批 员工与岗位配置（B12：岗位模板决定软件操作范围，权限收回后下一次敏感操作重新校验）',
    ],
    level: 'test_db',
    handover: {
      when: '管理员确认岗位配置正确，但操作仍被拒绝。',
      to: '本店管理员 → 运维',
      carry: '工号、操作时间、被拒绝的操作、界面提示原文与原因码。不要带密码。',
    },
    never: [
      '不要用别人的账号代办——审计记的是实际操作人。',
      '不要把「无权限」当成「这个功能不存在」。',
      '不要把软件权限当成实体卡能开哪些门。',
    ],
  },

  /* ---------------- 数据库 / 程序连接异常 ---------------- */
  {
    id: 'db-or-build-abnormal',
    title: '数据库或程序连接异常',
    entry: {
      pages: ['rooms', 'room-settings', 'suites', 'devices', 'cards', 'staff', 'reports', 'lock-settings'],
      where: '登录页；任意页面的「刷新」按钮',
      step: '登录失败，或刷新后整页报错',
    },
    symptoms: [
      '登录提示失败',
      '提示「请求未完成，请先刷新核对实际状态」',
      '提示「当前运行的服务端还是旧构建」',
      '整页显示「读取失败」',
    ],
    applies: {
      layer: '服务与数据库连接、路由版本',
      scope: '本地测试版 + 独立测试数据库；正式部署的连接目标未知',
      unknown: '数据库是本机还是另一台机器、最近一次成功时间，界面读不到，只能由运维核对',
    },
    checks: [
      { checkKind: 'read', text: '先把准确提示和发生时间记下来——不要改任何路径或配置。（只读）' },
      /* Codex 审第一处：「登录就失败」不能证明是连接失败，也可能是账号、凭据、待改密。 */
      {
        checkKind: 'read',
        text: '再按准确提示与原因码分类：连不上服务、账号或凭据被拒、没有这个接口、能读不能存——四类的处理方向不同；'
          + '界面没给原因码时，如实记「原因未知」，不要自行认定是数据库连不上。',
      },
    ],
    steps: {
      precondition: '你只是操作员，不改数据库、不新建空库、不恢复数据。',
      /* Codex：单纯重启旧程序不会升级，必须换成「装/启到含该接口的版本」。
         其余三类也按原因码走，不再把「连不上」当成唯一解释。 */
      action:
        '按原因分类办：连不上服务 → 交运维看服务与连接目标；账号或凭据被拒 → 找管理员核对账号状态（不要在界面里填密码或密钥）；'
        + '提示没有这个接口 / 版本不符 → 请管理员确认并启动包含该接口的新版本（只重启旧程序不会升级）；'
        + '能读不能存 → 只读刷新核对实际状态，确认到底存没存进去。',
      ifCancel: '什么都没改，取消即可。',
      ifFail: '同一提示出现两次以上就停手，交运维，不要反复重试登录。',
      ifUncertain: '保存结果不明就必须只读核对，不能假设「应该存上了」。',
    },
    doneEvidence: '重新登录后能读到刚才的数据，或房态刷新回正常列表。看到一次成功页面不算。',
    evidence: [
      '第十五批（B15：503 / 旧构建 404 / 失败提示与「本次没读到」三态分开）',
      '第五批～第七批 前台接口失败口径（500 {error,requestId}，不回传 err.message）',
    ],
    level: 'test_db',
    handover: {
      when: '重试后仍连不上，或提示指向数据库 / 服务端配置。',
      to: '运维（涉及厂商库时由厂商实施）',
      carry: '提示原文、发生时间、涉及页面、是否影响所有账号。不要带密码、令牌或连接字符串。',
    },
    never: [
      '不要新建空库覆盖、不要删除或恢复数据库。',
      '不要在界面上索取或填写密码 / 连接密钥。',
      '不要把「连不上数据库」直接说成「数据坏了」。',
    ],
  },

  /* ---------------- 套房一卡多门：显式不可发行 ---------------- */
  {
    id: 'suite-multi-door-card',
    title: '套房：一卡多门',
    entry: {
      pages: ['suites'],
      where: '套房配置 · 组建套房；房态图 · 套房内房间',
      step: '已组建「公共大门 + 子房」，想发一张能开多扇门的卡',
    },
    symptoms: [
      '想让子房的卡能开公共门和自己那间',
      '想问能不能发一张卡开整个套房',
      '套房组建好了，卡还是只能开一扇门',
    ],
    applies: {
      layer: '套房授权集合（软件侧）与一卡多门写卡（硬件侧）',
      scope: '本地测试版 + 独立测试数据库（授权集合部分）',
      unknown: '一卡多门拟评估 CE_GenerateSectorData_V2（多扇区）这条接口；是否支持一卡多门、以及怎么支持，尚未核实',
    },
    checks: [
      { checkKind: 'read', text: '先只读查这间房该开哪几扇门：套房配置页的授权预览会列出「能开的门」和「同套但开不了的门」。' },
      { checkKind: 'read', text: '再确认公共大门本身是一条房间记录并绑定了门锁——只有门名字符串是写不出卡的。' },
    ],
    steps: {
      precondition: '套房结构已经组建成功（公共大门 + 子房）。',
      /* Codex 审第一处：「按单房分别发卡」在本构建里做不到 —— 卡链未接入，写卡恒 503。
         改成如实说明「当前构建无法完成多门发卡」，交厂商与负责人评估替代流程。 */
      action:
        '套房内的入住 / 续住 / 退房业务登记照常办理；一卡多门（套房卡）与套房续卡本系统明确不做，'
        + '当前构建也完成不了一卡多门的发卡需求（卡链未接入）。需要多门权限时，交厂商与门店负责人评估替代流程，本条目不提供可执行的发卡步骤。',
      ifCancel: '不组建套房不影响单房业务。',
      ifFail: '组建被拒绝时看原因码：不在住、已属其它套房、公共门被选成子房，各有对应提示。',
      ifUncertain: '不要用「先发一张试试看」的方式验证多门能力。',
    },
    doneEvidence: '授权预览列出了应有的门集合；这只证明软件侧算对了，不证明卡能开。',
    evidence: [
      '第十四批 客房配置与套房（B14：authorizedDoorRooms 纯函数 + 四道组建闸；SUITE_CARD_SUPPORT.multiDoorSuiteCard=false）',
      '第十三批 能力表（B13：多门卡列为阻塞，未证实不发行）',
    ],
    level: 'advisory',
    levelNote:
      '授权集合已在独立测试库验证；一卡多门写卡没有任何证据、厂商侧未验证，因此本条目的硬件部分只到「明确不做」。',
    blocked:
      'suite_multi_door_card_not_supported：多扇区写卡语义未实测，套房卡与套房续卡在服务端明确拒绝（409），一次都不写。',
    handover: {
      when: '业务确实需要一卡开多门（例如整层管理卡）。',
      to: '厂商实施（确认多扇区写卡能力后再评估）',
      carry: '需要的门清单、卡型、现场门锁型号；不要先自行发行再补证据。',
    },
    never: [
      '不要用普通单房卡冒充套房卡。',
      '不要把「授权预览算出了三扇门」说成「这张卡能开三扇门」。',
    ],
  },
];

/** 冻结一份，避免调用方就地改条目（改了就与单测认定的内容不一致）。
 *
 * Codex 审第七处：原来只 `Object.freeze` 每个条目，外层数组本身还是可变的 ——
 * `listGuides().pop()` / `.splice()` 能把这个目录改掉。现在外层数组也冻结，检查项逐个冻结。
 * 单测断言：`pop()` 抛 TypeError，且条目数量与 id 集合保持不变。
 */
const FROZEN: readonly GuideEntry[] = Object.freeze(ENTRIES.map((e) => Object.freeze({
  ...e,
  entry: Object.freeze({ ...e.entry, pages: Object.freeze([...e.entry.pages]) as unknown as GuidePageCode[] }),
  symptoms: Object.freeze([...e.symptoms]) as unknown as string[],
  applies: Object.freeze({ ...e.applies }),
  checks: Object.freeze(e.checks.map((c) => Object.freeze({ ...c }))) as unknown as GuideEntry['checks'],
  steps: Object.freeze({ ...e.steps }),
  evidence: Object.freeze([...e.evidence]) as unknown as string[],
  handover: Object.freeze({ ...e.handover }),
  never: Object.freeze([...e.never]) as unknown as string[],
})));

export function listGuides(): readonly GuideEntry[] {
  return FROZEN;
}

/** 某个页面能点开的条目。未知页面返回空数组（路由层已先按 `isGuidePage` 拒绝）。 */
export function guidesFor(page: string): readonly GuideEntry[] {
  return FROZEN.filter((e) => (e.entry.pages as readonly string[]).includes(page));
}

export function guideById(id: string): GuideEntry | null {
  return FROZEN.find((e) => e.id === id) ?? null;
}

/**
 * 目录自检：把「规范里的硬要求」变成可执行的检查。
 *
 * 只接受一个条目列表，**不读 FROZEN** —— 这样单测能塞一个「第一条是写操作」的坏夹具进来，
 * 证明自检真的会拒，而不是只在好数据上返回空数组（Codex 审第四处的反例要求）。
 * 只在单测里跑，不在路由里跑：一条文案写错就让帮助接口 500，代价比「测试挂了」大得多。
 * 返回空数组表示全部通过。
 */
export function auditGuideEntries(条目表: readonly GuideEntry[]): string[] {
  const 问题: string[] = [];
  const 见过 = new Set<string>();

  for (const e of 条目表) {
    const 名 = e.id || '(无 id)';
    if (!/^[a-z0-9-]+$/.test(e.id)) 问题.push(`${名}: id 只能用 a-z0-9-`);
    if (见过.has(e.id)) 问题.push(`${名}: id 重复`);
    见过.add(e.id);
    if (e.title.trim() === '') 问题.push(`${名}: 缺标题`);

    /* 九项必要字段逐项核（对着规范那张表，不靠人眼） */
    if (!e.entry.pages.length) 问题.push(`${名}: 缺入口页面`);
    for (const p of e.entry.pages) if (!isGuidePage(p)) 问题.push(`${名}: 入口页面 ${String(p)} 不在七类页面 + 设置里`);
    if (e.entry.where.trim() === '' || e.entry.step.trim() === '') 问题.push(`${名}: 入口缺位置或步骤`);
    if (!e.symptoms.length || e.symptoms.some((s) => s.trim() === '')) 问题.push(`${名}: 触发现象为空`);
    if (e.applies.layer.trim() === '' || e.applies.scope.trim() === '' || e.applies.unknown.trim() === '')
      问题.push(`${名}: 适用条件三项（层 / 范围 / 未知）都要写，未知项必须明说未知`);
    if (!e.checks.length) 问题.push(`${名}: 检查顺序为空`);
    /* 第一条检查必须是只读动作 —— 现在靠结构化字段，不靠关键词正则：
       正则漏「发卡」「提交」「格式化」「清空」，又会把「不要删除」这种劝止句误判成写操作。
       `checkKind` 由作者显式标注；自检只认 `checks[0].checkKind !== 'read'`。 */
    for (const [i, c] of e.checks.entries()) {
      if (c.checkKind !== 'read' && c.checkKind !== 'write')
        问题.push(`${名}: 第 ${i + 1} 条检查的 checkKind 必须是 read 或 write`);
      if (typeof c.text !== 'string' || c.text.trim() === '')
        问题.push(`${名}: 第 ${i + 1} 条检查缺正文`);
    }
    if (e.checks.length && e.checks[0]?.checkKind !== 'read')
      问题.push(`${名}: 第一条检查必须是只读动作`);
    for (const k of ['precondition', 'action', 'ifCancel', 'ifFail', 'ifUncertain'] as const)
      if (e.steps[k].trim() === '') 问题.push(`${名}: 处理步骤缺 ${k}`);
    if (e.doneEvidence.trim() === '') 问题.push(`${名}: 缺完成依据`);
    if (!e.evidence.length || e.evidence.some((s) => s.trim() === '')) 问题.push(`${名}: 缺验证证据`);
    if (!LEVEL_CODES.has(e.level)) 问题.push(`${名}: 验证级别 ${String(e.level)} 不合法`);
    if (e.handover.when.trim() === '' || e.handover.to.trim() === '' || e.handover.carry.trim() === '')
      问题.push(`${名}: 需要人工接手要写清「何时 / 给谁 / 带什么」`);
    if (!e.never.length) 问题.push(`${名}: 缺少「不能做的事」——这一栏是不把猜测写成方案的最后一道闸`);

    /* 待核实条目必须自曝短板，并且给出「交给人」的条件 */
    if (e.level === 'advisory') {
      if (!e.levelNote || e.levelNote.trim() === '') 问题.push(`${名}: advisory 条目必须写 levelNote 说明哪部分没有证据`);
      else if (!/(未验证|未核实|待核实|没有证据|无证据)/.test(e.levelNote))
        问题.push(`${名}: levelNote 必须点明证据缺口`);
    }

    /* 敏感信息进不来：知识库是全店可见的，写进去就等于公开 */
    const 全文 = [e.title, e.entry.where, e.entry.step, ...e.symptoms, e.applies.layer, e.applies.scope,
      e.applies.unknown, ...e.checks.map((c) => c.text), ...Object.values(e.steps), e.doneEvidence, ...e.evidence,
      e.levelNote ?? '', e.handover.when, e.handover.to, e.handover.carry, ...e.never, e.blocked ?? ''].join('\n');
    if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(全文)) 问题.push(`${名}: 疑似含邮箱`);
    if (/(?<!\d)1[3-9]\d{9}(?!\d)/.test(全文)) 问题.push(`${名}: 疑似含手机号`);
    if (/(password|passwd|token|secret|api[-_]?key)\s*[:=]/i.test(全文)) 问题.push(`${名}: 疑似含凭据`);
    if (/sk-[A-Za-z0-9]{16,}/.test(全文)) 问题.push(`${名}: 疑似含密钥`);
    /* 主卡号不做脱敏就进知识库，等于把卡片台账公开 */
    if (/(?<!\d)\d{16,19}(?!\d)/.test(全文)) 问题.push(`${名}: 疑似含完整卡号（只允许末四位）`);
  }
  return 问题;
}

/** 对冻结后的真实目录跑自检（单测入口）。 */
export function auditGuideCatalog(): string[] {
  return auditGuideEntries(FROZEN);
}
