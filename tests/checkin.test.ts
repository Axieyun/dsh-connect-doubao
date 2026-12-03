/**
 * 规则：签到状态判定必须区分「端限制」和「没活动」。
 *
 * 反例（2026-12-04 实测）：外部 Chromium 打开 `https://www.doubao.com/pc/agent-explore`，
 * 服务端直接返回一个引导页：
 *
 *   title: 免费用豆包工作
 *   text:  豆包该活动仅支持在豆包电脑版参与 …去下载
 *
 * 这既不是签名问题也不是登录问题，是**产品级的端限制**。如果只把它归成
 * 「没有签到卡片」，报告就会说「该账号不在活动范围」—— 把「所有网页端都签不了」
 * 说成「你这个账号不行」，这是会让人反复重新调查的错误结论。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkinStateOf, DESKTOP_ONLY_MARKERS } from '../src/doubao-checkin.ts'

const root = join(import.meta.dirname, '..')
const read = (p: string): string => readFileSync(join(root, p), 'utf8')

/** 构造一个页面读数。 */
const readout = (patch: Record<string, unknown> = {}): Parameters<typeof checkinStateOf>[0] => ({
  hasButton: false,
  disabled: false,
  x: 0,
  y: 0,
  points: null,
  signedWords: false,
  ...patch,
} as Parameters<typeof checkinStateOf>[0])

describe('规则：端限制单独成一类', () => {
  /** 实测的页面原文。 */
  it('页面写着「仅支持在豆包电脑版参与」→ desktop_only', () => {
    expect(checkinStateOf(readout({
      text: '豆包该活动仅支持在豆包电脑版参与额度越多，可免费用豆包工作越多去下载',
    }))).toBe('desktop_only')
  })

  it('繁体写法也认', () => {
    expect(checkinStateOf(readout({ text: '豆包該活動僅支持在豆包電腦版參與' }))).toBe('desktop_only')
  })

  /** 反例：这条判定不能被别的东西抢先。 */
  it('端限制优先于「没有卡片」（否则会被报成账号没活动）', () => {
    const state = checkinStateOf(readout({ hasButton: false, signedWords: false, text: '仅支持在豆包电脑版参与' }))
    expect(state).toBe('desktop_only')
    expect(state).not.toBe('no_card')
  })

  it('标记列表非空且是本机实测的那句', () => {
    expect(DESKTOP_ONLY_MARKERS.length).toBeGreaterThan(0)
    expect(DESKTOP_ONLY_MARKERS.some(m => m.includes('电脑版'))).toBe(true)
  })
})

describe('规则：其余状态判定不被端限制污染', () => {
  it('有可点按钮 → pending', () => {
    expect(checkinStateOf(readout({ hasButton: true, text: '立即签到' }))).toBe('pending')
  })

  it('已签到痕迹 → checked_in', () => {
    expect(checkinStateOf(readout({ signedWords: true, text: '已签到 已签到 3 天' }))).toBe('checked_in')
  })

  it('未登录 → not_logged_in（且优先于端限制）', () => {
    expect(checkinStateOf(readout({ needLogin: true, text: '仅支持在豆包电脑版参与' }))).toBe('not_logged_in')
  })

  it('什么都没有 → no_card', () => {
    expect(checkinStateOf(readout({ text: '某个普通页面' }))).toBe('no_card')
  })

  it('按钮存在但禁用 → unknown（不是 pending，避免点一个点不动的按钮）', () => {
    expect(checkinStateOf(readout({ hasButton: true, disabled: true }))).toBe('unknown')
  })
})

describe('规则：HTTP 直调这条路已被实测排除（记在测试里防重复尝试）', () => {
  /**
   * 2026-12-04 实测，全部失败：
   *   POST /alice/ug/campaign/landing/get  {scene} → code:0 但 landing_cards: []
   *   POST /alice/ug/campaign/v3/detail/   各种参数 → 710010202 common invalid param
   *   scene = pc_incentive_task_mvp_v1 / v2 / v3 都返回空卡片
   *
   * 活动由 campaign_group_code 驱动，而那个值来自客户端内部（banner / skill message），
   * 不是外部能推出的；查询串还带 a_bogus。参考实现 bluechonk/doubao-auto-checkin
   * 的结论一致：走 UI，让客户端自己发请求。
   */
  it('模块注释里记录了 HTTP 直调不可行的实测结论', () => {
    const source = read('src/doubao-checkin.ts')
    expect(source).toContain('710010202')
    expect(source).toContain('campaign_group_code')
    expect(source).toMatch(/为什么不用 HTTP 直调/)
  })

  it('模块只驱动浏览器，不发签到 HTTP 请求', () => {
    const source = read('src/doubao-checkin.ts')
    // 除注释外不应出现对 checkin 接口的 fetch —— 唯一出现是 Network 监听里比对 URL
    expect(source).toContain('CHECKIN_API')
    expect(source).not.toMatch(/fetch\([^)]*landing\/checkin/)
  })
})

describe('规则：不碰用户自己的浏览器/桌面端', () => {
  const source = read('src/doubao-checkin.ts')

  it('用专用 profile，不是用户的默认浏览器配置', () => {
    expect(source).toContain('browserProfileDir(accountId)')
    expect(source).toContain('--user-data-dir=')
  })

  it('只关自己拉起的那个进程', () => {
    expect(source).toMatch(/child !== undefined && child\.exitCode === null/)
  })

  it('找浏览器复用已有的实现（不重复一套路径探测）', () => {
    expect(source).toContain("from './doubao-auth-browser.ts'")
    expect(source).toContain('findBrowser')
    expect(source).toContain('openSocket')
  })
})
