/**
 * Bilingual copy for the Doubao plugin card.
 *
 * Same key/value system the reference connector uses: one flat key map per
 * language, and a `t` bound at registration time. Keys are the contract —
 * `Translate` is typed against `zh`'s keys, so adding a key to `en` and not to
 * `zh` (or vice versa) is a type error rather than a runtime `undefined`.
 *
 * @module dsh-connect-doubao/client-locales
 */

/** Chinese copy. The key set that defines the contract. */
export const zh = {
  'card.title': '豆包 Pro（账户池）',
  'card.subtitle': '多账号账户池 + 额度不足自动换号。浏览器扫码登录，数据存 $DSH_HOME。',

  'card.navLabel': '豆包 Pro',
  'quota.plan': '套餐',
  'quota.package': '套餐积分',
  'quota.available': '可用额度',
  'quota.fiveHour': '5 小时限额',
  'quota.weekly': '周额度',
  'quota.used': '已用 {percent}%',
  'quota.resetsIn': '{time} 后重置',
  'quota.refresh': '刷新额度',
  'quota.refreshing': '刷新中…',
  'quota.autoNote': '每 5 分钟自动刷新',
  'quota.updatedAt': '更新于 {time}',
  'quota.windowMissing': '本套餐不含此额度',
  'quota.resetUnknown': '重置时间未知',
  'quota.startsOnUse': '开始使用后计时',
  'quota.expiresIn': '{time} 后到期',
  'quota.incentive': '赠送额度',
  'quota.usedAmounts': '已用 {used} / {total}',
  'quota.remainingAmount': '剩 {remaining} / {total}',
  'quota.remainingPercent': '剩 {percent}%',
  'quota.fetchFailed': '额度获取失败：{reason}',

  'account.title': '账号状态',
  'account.loading': '正在读取豆包额度…',
  'account.ok': '已登录',
  'account.signed_out': '未登录：请点下面的「重新登录」扫码一次',
  'account.unreadable': '登录信息读不出来：本机保存的会话无法解密，请重新登录一次',
  'account.session_dead': '登录态已失效：请点「重新登录」重新扫码',
  'account.risk_challenge': '触发了风控验证：请在弹出的登录窗口里手动完成滑块验证',
  'account.exhausted': '额度已用尽：等待窗口重置，或在豆包客户端查看「订阅与额度管理」',
  'account.network': '连接豆包失败：请检查网络后重试',
  'account.unknown': '状态未知',
  'account.profile': '豆包客户端安装目录（只读探测，非本插件数据）',

  'models.title': '模型',
  'models.enabledCount': '已启用 {count} ↑',
  'models.routingNote': '清单、倍率、思考档位都直接读自豆包客户端菜单，豆包上新或调价会自动出现，不需要等插件更新。带「工作任务」徽章的条目走任务模式与会员付费额度，插件会自动完成本地指令应答。缓存的档位是蓝图，实线=已在真实请求中验证，虚线=仅菜单声明',
  'models.refresh': '刷新',
  'models.refreshing': '刷新中…',
  'models.save': '保存',
  'models.saving': '保存中…',
  'models.discard': '放弃更改',
  'models.selectAll': '全选',
  'models.selectNone': '全不选',
  'models.dirty': '有未保存的更改',
  'models.saved': '已保存',
  'models.saveFailed': '保存失败：{reason}',
  'models.tier': '档位',
  'models.tierFast': '快速',
  'models.tierThink': '思考',
  'models.tierExpert': '专家',
  'models.readOnly': '当前宿主未提供设置写入通道，勾选不会生效',
  'models.loadFailed': '模型目录读取失败',
  'models.empty': '没有可用的模型条目',
  'models.levelVerified': '已在真实请求中验证',
  'models.levelUnverified': '客户端菜单声明，尚未在真实请求中验证',
  'models.rateNote': '倍率来自豆包客户端菜单，仅作展示；本插件不参与计费，也无法核对实际扣费',

  'tools.title': '工作区工具调用',
  'tools.toggle': '让豆包驱动本地工具（读写文件、执行命令）',
  'tools.note': '豆包接口忽略 OpenAI tools；插件把本次 DSH 工具列表写进提示词，只接受列表内且参数符合常用 schema 的调用。实际读写仍由 DSH 在当前工作区按会话权限执行。默认开启。「工作任务」模型的本地通道暂不支持此方式，请用「对话」模式模型做文件操作。',
  'tools.warning': '开启后，当前 DSH 请求已声明且会话获准的工具可由豆包调用。先核对 DSH 当前工作区和工具权限；本插件不会绕过宿主授权。',
  'tools.enabled': '已开启',
  'tools.disabled': '已关闭',

  'imageTool.title': '豆包生图（doubao_draw_image）',
  'autoCheckin.title': '自动签到',
  'autoCheckin.toggle': '每天自动签到（豆包桌面端）',
  'autoCheckin.allowRestart': '允许为签到结束正在运行的豆包',
  'autoCheckin.note': '签到只能通过豆包桌面端完成。关掉下面那个开关时，它只在「豆包没在运行」时才动手：启动它、签到、再关掉，全程不碰你正在用的窗口。失败会按退避重试（30 秒 → 1 分钟 → 2/5/15 分钟），之后慢轮询直到当天签上；跨天自动重置。',
  'autoCheckin.noInterrupt': '当前设置：不会打断你正在用的豆包。如果你整天都开着豆包，这一天的自动签到可能不会发生。',
  'autoCheckin.warning': '一次签到会申领当天的额度奖励，这是对你账号的真实写入。',
  'imageTool.toggle': '允许模型调用豆包 Seedream 生图',
  'imageTool.note': '开启后模型可以调用 doubao_draw_image，用你自己的豆包账号出图。走的是和「豆包 生图」模型完全相同的路径（Seedream），所以账号池换号、风控熔断、登录态刷新都一并复用。只支持文生图：没有参考图输入，也不能指定尺寸。',
  'imageTool.warning': '一次生图会消耗你账号的额度。默认关闭就是这个原因 —— 装插件不等于授权模型替你消耗额度。',

  'auth.title': '登录方式',
  'auth.signedIn': '已登录',
  'auth.signedOut': '未登录',
  'auth.expires': '{days} 天后到期',
  'auth.expiryUnknown': '到期时间未知',
  'auth.relogin': '重新登录',
  'auth.relogining': '等待扫码…',
  'auth.loginFailed': '登录失败：{reason}',

  'picker.controlLabel': '倍率 {rate}',
  'picker.controlUnknown': '倍率 --',
  'picker.controlAria': '查看豆包模型倍率（当前 {rate}）',
  'picker.popoverTitle': '豆包模型倍率',
  'picker.refresh': '刷新',
  'picker.refreshing': '刷新中…',
  'picker.currentBadge': '当前',
  'picker.rateTooltip': '豆包客户端菜单标示的计费倍率（仅供参考）',
  'picker.empty': '暂无模型倍率信息',
  'picker.rateUnavailable': '--',

  'stats.title': '会话统计与 Token 用量',
  'stats.sessionsActive': '活跃会话 {count}',
  'stats.empty': '本次会话启动后暂无已完成的对话轮次',
  'stats.loadFailed': '未能读取会话统计信息',
  'stats.requestsLabel': '请求与会话',
  'stats.requestsValue': '{succeeded} 次成功 · {continuations} 次续接 · {failed} 次失败',
  'stats.totalTokensLabel': '累计 Token',
  'stats.totalTokensValue': '{total}（输入 {input} / 输出 {output}）',
  'stats.tokenBreakdown': '未缓存输入 {uncached} · 上下文缓存 {cached} · 思考 {reasoning}',
  'stats.latencyLabel': '响应与生成速度',
  'stats.latencyValue': '首字 TTFT {ttft} · 速率 {tps} tok/s',
  'stats.cacheHitRate': '缓存命中率 {rate}',
  'stats.upstreamWindowLabel': '最近一轮上游窗口',
  'stats.upstreamWindowValue': '{used} / {window}（系统 {system} · 消息 {messages} · 工具 {tools}）',
  'stats.refresh': '刷新统计',
  'stats.refreshing': '刷新中…',
  'stats.reset': '清零统计',
  'stats.note': '实时累计本进程通过 Doubao 转发的所有请求与 DSH 原生 token 用量；上游服务端窗口仅工作任务轮次上报',
} as const

/** Every key the card can ask for. */
export type DoubaoCardKey = keyof typeof zh

/** English copy, typed to the Chinese key set. */
export const en: Record<DoubaoCardKey, string> = {
  'card.navLabel': 'Doubao Pro',
  'card.title': 'Doubao Pro (Account pool)',
  'card.subtitle': 'Multi-account pool with failover on exhausted quota. Browser QR sign-in; data under $DSH_HOME.',

  'quota.plan': 'Plan',
  'quota.package': 'Package credits',
  'quota.available': 'Available',
  'quota.fiveHour': '5-hour limit',
  'quota.weekly': 'Weekly quota',
  'quota.used': '{percent}% used',
  'quota.resetsIn': 'resets in {time}',
  'quota.refresh': 'Refresh quota',
  'quota.refreshing': 'Refreshing…',
  'quota.autoNote': 'Refreshes automatically every 5 minutes',
  'quota.updatedAt': 'updated {time}',
  'quota.windowMissing': 'not part of this plan',
  'quota.resetUnknown': 'reset time unknown',
  'quota.startsOnUse': 'starts counting on first use',
  'quota.expiresIn': 'expires in {time}',
  'quota.incentive': 'Bonus quota',
  'quota.usedAmounts': '{used} / {total} used',
  'quota.remainingAmount': '{remaining} of {total} left',
  'quota.remainingPercent': '{percent}% left',
  'quota.fetchFailed': 'Could not fetch quota: {reason}',

  'account.title': 'Account status',
  'account.loading': 'Checking Doubao quota…',
  'account.ok': 'Signed in',
  'account.signed_out': 'Not signed in: press “Sign in again” and scan the QR code',
  'account.unreadable': 'Sign-in could not be read: the sealed session failed to decrypt. Sign in again',
  'account.session_dead': 'Session expired: sign in again and scan the QR code',
  'account.risk_challenge': 'Risk-control challenge hit: complete the slider in the sign-in window that just opened',
  'account.exhausted': 'Quota exhausted: wait for the window to reset, or check subscription management in the Doubao app',
  'account.network': 'Could not reach Doubao: check the network and retry',
  'account.unknown': 'Status unknown',
  'account.profile': 'Doubao client install dir (read-only probe; not this plugin’s data)',

  'models.title': 'Models',
  'models.enabledCount': '{count} enabled ↑',
  'models.routingNote': 'The list, the multipliers and the thinking levels all come from the Doubao client menu, so new models or prices appear without a plugin update. Entries badged 「工作任务」 run in task mode against the paid membership quota; the plugin answers the local workspace commands for you. Solid chip = verified on a real request, dotted = declared by the menu only',
  'models.refresh': 'Refresh',
  'models.refreshing': 'Refreshing…',
  'models.save': 'Save',
  'models.saving': 'Saving…',
  'models.discard': 'Discard changes',
  'models.selectAll': 'Select all',
  'models.selectNone': 'Select none',
  'models.dirty': 'unsaved changes',
  'models.saved': 'Saved',
  'models.saveFailed': 'Save failed: {reason}',
  'models.tier': 'Tier',
  'models.tierFast': 'Fast',
  'models.tierThink': 'Thinking',
  'models.tierExpert': 'Expert',
  'models.readOnly': 'This host provides no settings write path; ticking has no effect',
  'models.loadFailed': 'Could not read the model catalog',
  'models.empty': 'No model entries available',
  'models.levelVerified': 'Verified on a real request',
  'models.levelUnverified': 'Declared by the client menu, not yet verified on a request',
  'models.rateNote': 'Multipliers come from the Doubao client menu and are display-only; this plugin does not bill and cannot verify the actual charge',

  'tools.title': 'Workspace tool calling',
  'tools.toggle': 'Let Doubao drive local tools (read/write files, run commands)',
  'tools.note': 'Doubao ignores the OpenAI tools field. This plugin places only the current DSH request tool list in the prompt, then accepts calls only for listed names with matching common argument-schema constraints. DSH still performs the operation in the current workspace under its session permissions; this plugin does not edit files itself. Enabled by default. Doubao work-task models cannot use this DSH tool loop; choose a chat-mode model for file work.',
  'tools.warning': 'When on, Doubao can call tools declared for this DSH request. Check the current workspace and session permissions first; this plugin does not bypass Harness authorization.',
  'tools.enabled': 'On',
  'tools.disabled': 'Off',

  'imageTool.title': 'Doubao image generation (doubao_draw_image)',
  'autoCheckin.title': 'Automatic daily check-in',
  'autoCheckin.toggle': 'Check in automatically every day (Doubao desktop)',
  'autoCheckin.allowRestart': 'Allow restarting a running Doubao to check in',
  'autoCheckin.note': 'Check-in only works through the Doubao desktop app. With the switch below off, it only acts while Doubao is NOT running: it launches the app, checks in, and closes it again — never touching a window you are using. Failures retry on a widening backoff (30s → 1m → 2/5/15m), then poll slowly until the day is done; everything resets when the local day rolls over.',
  'autoCheckin.noInterrupt': 'Current setting: your running Doubao will not be interrupted. If you keep Doubao open all day, that day may not get checked in automatically.',
  'autoCheckin.warning': 'A check-in claims the daily quota reward, which is a real write on your account.',
  'imageTool.toggle': 'Let the model call Doubao Seedream to draw images',
  'imageTool.note': 'When on, the model can call doubao_draw_image and generate images with your own Doubao account. It uses exactly the same path as the 「豆包 生图」 model (Seedream), so account-pool failover, the risk circuit and sign-in refresh all apply. Text-to-image only: no reference image input, and the size cannot be specified.',
  'imageTool.warning': 'Each generation spends your account quota. That is why it is off by default — installing a plugin is not consent to spend your quota.',

  'auth.title': 'Sign-in',
  'auth.signedIn': 'Signed in',
  'auth.signedOut': 'Not signed in',
  'auth.expires': 'expires in {days} days',
  'auth.expiryUnknown': 'expiry unknown',
  'auth.relogin': 'Sign in again',
  'auth.relogining': 'Waiting for the scan…',
  'auth.loginFailed': 'Sign-in failed: {reason}',

  'picker.controlLabel': 'Rate {rate}',
  'picker.controlUnknown': 'Rate --',
  'picker.controlAria': 'View Doubao model multipliers (current {rate})',
  'picker.popoverTitle': 'Doubao model multipliers',
  'picker.refresh': 'Refresh',
  'picker.refreshing': 'Refreshing…',
  'picker.currentBadge': 'Current',
  'picker.rateTooltip': 'Billing multiplier shown in the Doubao client menu (display-only)',
  'picker.empty': 'No model multiplier data',
  'picker.rateUnavailable': '--',

  'stats.title': 'Session stats & token usage',
  'stats.sessionsActive': '{count} active sessions',
  'stats.empty': 'No completed turns recorded since this session started',
  'stats.loadFailed': 'Could not read session statistics',
  'stats.requestsLabel': 'Requests & turns',
  'stats.requestsValue': '{succeeded} succeeded · {continuations} continuations · {failed} failed',
  'stats.totalTokensLabel': 'Total tokens',
  'stats.totalTokensValue': '{total} ({input} in / {output} out)',
  'stats.tokenBreakdown': 'Uncached in {uncached} · Cached in {cached} · Reasoning {reasoning}',
  'stats.latencyLabel': 'Latency & speed',
  'stats.latencyValue': 'TTFT {ttft} · {tps} tok/s',
  'stats.cacheHitRate': 'Cache hit {rate}',
  'stats.upstreamWindowLabel': 'Last upstream window',
  'stats.upstreamWindowValue': '{used} / {window} (sys {system} · msgs {messages} · tools {tools})',
  'stats.refresh': 'Refresh stats',
  'stats.refreshing': 'Refreshing…',
  'stats.reset': 'Reset stats',
  'stats.note': 'Aggregates runtime Doubao traffic alongside DSH native token & session metrics; upstream window is reported by task turns',
}

/** Locale namespace registered by the browser-plugin entry. */
export const NAMESPACE = 'settings.doubao-pro'

/**
 * `t` as the card receives it from `ctx.locale.bind(namespace)`.
 *
 * Placeholders are replaced here rather than at each call site so the card
 * never assembles sentences — which is what keeps the two languages' word order
 * free.
 */
export type Translate = (key: DoubaoCardKey, vars?: Record<string, string | number>) => string

/** Bind a language table into the `t` the card uses. */
export function translator(table: Record<DoubaoCardKey, string>): Translate {
  return (key, vars) => {
    const template = table[key] ?? key
    if (vars === undefined) return template
    return template.replace(/\{(\w+)\}/g, (match, name: string) => {
      const value = vars[name]
      return value === undefined ? match : String(value)
    })
  }
}