/**
 * 自动签到：由插件自己按天跑，而不是等用户点按钮。
 *
 * 参考：dsh-connect-workbuddy 的 `auto-checkin.ts` —— 它的三条设计直接沿用：
 *
 *  1. **纯决策，不持有 timer。** 每个判断（「该跑了没」「跑谁」「报什么」）
 *     都是导出函数，输入是普通数据。timer 与磁盘归 `index.ts`。
 *     这样规则可以在没有 Host、没有网络、没有假时钟的情况下测。
 *  2. **幂等。** 走的是和手动按钮同一条 `doubaoCheckinViaDesktop`，它先读状态、
 *     已签就直接返回。重启、重试、重复触发都不可能签两次 —— 因为没有第二条路径。
 *  3. **有界重试。** 失败按逐步拉长的退避重试，之后进入慢轮询直到当天翻页；
 *     既不猛打上游，也不当天就彻底放弃。
 *
 * ## 与 workbuddy 的两处本质差异（豆包的硬约束）
 *
 *  1. **只有一个目标，不是一池账号。** 豆包的签到只能通过它自己的桌面端完成，
 *     而桌面端同一时刻只登录一个账号。所以「今天签了没」只有一个键
 *     {@link DOUBAO_AUTO_CHECKIN_TARGET}，不存在按账号并发。
 *  2. **默认不打断用户。** 签到要重启桌面端。所以默认行为是
 *     **只在豆包没在跑的时候才签**（见 {@link autoCheckinWindowOpen}）；
 *     想让它杀掉正在运行的豆包，必须单独打开 `allowRestart`。
 *     workbuddy 走纯 HTTP，没有这个代价，所以它不需要这条。
 *
 * @module dsh-connect-doubao/pro-auto-checkin
 */

/**
 * 唯一的签到目标。
 *
 * 桌面端登录谁，签到的就是谁 —— 插件没法替它决定登录哪个账号。
 * 用固定键而不是账号 id，是因为「今天签了没」这件事与账号无关，
 * 只与「桌面端这台设备今天签了没」有关。
 */
export const DOUBAO_AUTO_CHECKIN_TARGET = 'desktop'

/** 失败后的重试退避（毫秒）。形状比数值重要：先快后慢。 */
export const AUTO_CHECKIN_BACKOFF_MS: readonly number[] = [
  30_000,
  60_000,
  2 * 60_000,
  5 * 60_000,
  15 * 60_000,
]

/** 退避用完之后进入的慢轮询间隔。 */
export const AUTO_CHECKIN_TAIL_MS = 30 * 60_000

/**
 * 当天全部完成后的心跳间隔。
 *
 * 不是重试：这是「都干完了，明天见」的间隔。它存在的目的是让 timer 保持心跳
 * 而不是停死 —— 停死的 timer 不会发现当地日期翻页，而「一次性定时器跑完就没了」
 * 正是一个后台功能第一天之后悄悄失效的典型原因。
 */
export const AUTO_CHECKIN_IDLE_MS = 30 * 60_000

/** 当地日期键，形如 `2026-12-04`。跨天即重置全部状态。 */
export function localDayKey(nowMs: number): string {
  const date = new Date(nowMs)
  const year = date.getFullYear()
  const month = `${date.getMonth() + 1}`.padStart(2, '0')
  const day = `${date.getDate()}`.padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** 一次尝试里，单个目标的结果。 */
export interface AutoCheckinRow {
  accountId: string
  /** `claimed` 本次签到成功；`already` 今天早签过；`failed` 失败；`skipped` 不适用。 */
  status: 'claimed' | 'already' | 'failed' | 'skipped'
  /** 失败原因，给卡片看。 */
  message?: string
}

/** 一个地区一天里记住的东西（持久化，重启后接着走）。 */
export interface AutoCheckinState {
  /** 这份状态描述的是哪个当地日期。换天即全部重置。 */
  day: string
  /**
   * 今天已确认完成的目标。
   *
   * `failed` 的行**不**记入，这样下一个 tick 只重试它，已经成功的那些不重复动。
   */
  doneAccountIds: readonly string[]
  /** 上一次尝试时在范围内的目标数（「N / M」里的 M）。 */
  scopeSize: number
  /**
   * 今天连续失败了几次，用来选退避档位。
   *
   * 一次尝试里只要有目标完成了就重置为 0 —— 有进展说明上游可达，
   * 下一次失败该从短退避重新开始，而不是直接用最长档。
   */
  failures: number
  /** 上一次尝试结束的时刻（epoch ms）。 */
  lastAttemptAtMs?: number
  /** 上一次失败的原因，给卡片看。干净的一轮之后没有这个字段。 */
  lastError?: string
}

/** 一天什么都没做时的状态。 */
export function emptyAutoCheckinState(day: string): AutoCheckinState {
  return { day, doneAccountIds: [], scopeSize: 0, failures: 0 }
}

/**
 * 把一次尝试的结果折进当天状态。
 *
 * `doneAccountIds` 在**当天跨多次尝试累加**：一批可能中途失败，已经成功的
 * 就保持成功，下一次只需要重试剩下的。只用本次结果重算会让 runner 把已经
 * 成功的目标又签一遍。
 */
export function foldAttempt(
  previous: AutoCheckinState,
  rows: readonly AutoCheckinRow[],
  nowMs: number,
  scopeSize: number = previous.scopeSize,
): AutoCheckinState {
  const done = new Set(previous.doneAccountIds)
  let progressed = false
  const failures: string[] = []
  for (const row of rows) {
    if (row.status === 'claimed' || row.status === 'already') {
      if (!done.has(row.accountId)) {
        done.add(row.accountId)
        progressed = true
      }
      continue
    }
    // `skipped` 不算失败：不适用就是永远不可能成功，不该拖累退避。
    if (row.status === 'failed') {
      failures.push(row.message ?? '签到失败')
    }
  }
  return {
    day: previous.day,
    doneAccountIds: [...done],
    scopeSize,
    // 有进展就重置连续失败计数（见 AutoCheckinState.failures）
    failures: progressed ? 0 : previous.failures + (failures.length > 0 ? 1 : 0),
    lastAttemptAtMs: nowMs,
    ...failures.length > 0 ? { lastError: failures.slice(0, 2).join('；') } : {},
  }
}

/** 下一次重试该等多久；`undefined` 表示没有待办。 */
export function nextDelayMs(state: AutoCheckinState, pending: number): number | undefined {
  if (pending === 0) return undefined
  const step = AUTO_CHECKIN_BACKOFF_MS[Math.min(state.failures, AUTO_CHECKIN_BACKOFF_MS.length - 1)]
  return state.failures >= AUTO_CHECKIN_BACKOFF_MS.length ? AUTO_CHECKIN_TAIL_MS : step
}

/**
 * 现在该不该跑一次。
 *
 * `pending === 0` 是「没事可做」，**不是**「到期」：给空集合排重试会让 timer
 * 每档退避都空转一次去发现同一个事实。
 */
export function isDue(state: AutoCheckinState, pending: number, nowMs: number): boolean {
  if (pending === 0) return false
  if (state.lastAttemptAtMs === undefined) return true
  const delay = nextDelayMs(state, pending)
  if (delay === undefined) return false
  return nowMs - state.lastAttemptAtMs >= delay
}

/** 卡片上的当天摘要。 */
export interface AutoCheckinSummary {
  /** 当地日期键。 */
  day: string
  /** 已完成的数量。 */
  done: number
  /** 当天的目标总数。 */
  scope: number
  /** 还有几个要做。 */
  pending: number
  /** 最后一次失败的原因。 */
  lastError?: string
  /** 连续失败次数（0 = 正常）。 */
  failures: number
}

/** 把当天状态折成摘要。 */
export function summarizeAutoCheckin(state: AutoCheckinState): AutoCheckinSummary {
  const done = state.doneAccountIds.length
  const scope = Math.max(state.scopeSize, done)
  return {
    day: state.day,
    done,
    scope,
    pending: Math.max(0, scope - done),
    failures: state.failures,
    ...state.lastError === undefined ? {} : { lastError: state.lastError },
  }
}

/**
 * 当天摘要，跨天时返回 `undefined`（新的一天还没有任何记录）。
 */
export function todaySummary(state: AutoCheckinState, nowMs: number): AutoCheckinSummary | undefined {
  return state.day === localDayKey(nowMs) ? summarizeAutoCheckin(state) : undefined
}

/**
 * 现在能不能动手 —— 这是豆包独有的那道门。
 *
 * 签到必须重启桌面端。所以：
 *   - `allowRestart === true`  → 任何时候都能签（用户明确允许打断）
 *   - `allowRestart === false` → **只在豆包没在运行时**才签
 *     （启动它、签完、再关掉，全程不碰用户正在用的窗口）
 *
 * 返回 `false` 不是错误，只是「这一轮先不动」；下一个 tick 会重新判断。
 */
export function autoCheckinWindowOpen(options: {
  doubaoRunning: boolean
  allowRestart: boolean
}): boolean {
  return options.allowRestart || !options.doubaoRunning
}

/**
 * 今天还需要尝试的目标。
 *
 * 目前只有一个目标（桌面端），但这层抽象留着：状态里存的是 id 列表，
 * 将来若豆包开放了 HTTP 签到、能按账号并发，这里只改实现不改调用方。
 */
export function pendingTargets(state: AutoCheckinState): string[] {
  const done = new Set(state.doneAccountIds)
  return done.has(DOUBAO_AUTO_CHECKIN_TARGET) ? [] : [DOUBAO_AUTO_CHECKIN_TARGET]
}
