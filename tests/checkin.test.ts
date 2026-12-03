/**
 * 规则：签到照搬已验证的开源实现，不自己猜选择器。
 *
 * 用户原话：「你就不能抄 github 上别人的项目吗？」
 *
 * 选择器与状态机来自 bluechonk/doubao-auto-checkin（MIT），它在同款 Windows
 * 客户端上跑通过。关键那条是它的注释：**优先用语义化 data-* 属性，避免依赖
 * 构建后带哈希的 class 名**。我之前靠文本「签到」匹配，命中的是「最近」对话
 * 列表里一条同名历史对话 —— 整条路都错了。
 *
 * 本机实测（2026-12-04）落盘的签到卡片：
 *   <div data-reward-code="daily_signin" data-reward-source="task_panel">
 *     <div class="title-…">每日签到</div>
 *     <span class="reward-…">+200 额度</span>
 *     <div class="rewarded-nPpEuG"><svg class="rewardedIcon-…">
 *   </div>
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  CHECKIN_ANCHORS,
  CHECKIN_ENTRY_TEXTS,
  classifyCheckinState,
  checkinPopupDumpPath,
} from '../src/doubao-checkin.ts'

const root = join(import.meta.dirname, '..')
const read = (p: string): string => readFileSync(join(root, p), 'utf8')
const source = (): string => read('src/doubao-checkin.ts')

/** 构造一个页面读数。 */
const state = (patch: Record<string, unknown> = {}) => ({
  hasCard: true,
  loginWords: false,
  hasButton: false,
  buttonText: null as string | null,
  buttonDisabled: null as boolean | null,
  hasRewardedMark: false,
  signedWords: false,
  ...patch,
}) as Parameters<typeof classifyCheckinState>[0]

describe('规则：用语义化 data-* 锚点，不用带哈希的 class', () => {
  /** 这是整件事的关键，上游注释里写明了理由。 */
  it('签到卡片锚点是 data-reward-code="daily_signin"', () => {
    expect(CHECKIN_ANCHORS.signinCard).toBe('[data-reward-code="daily_signin"]')
  })

  it('已签到用 rewarded- 前缀类名（本机落盘 DOM 里是 rewarded-nPpEuG）', () => {
    expect(CHECKIN_ANCHORS.rewardedMark).toBe('[class*="rewarded-"]')
  })

  it('签到页靠 pc/agent-explore 识别', () => {
    expect(CHECKIN_ANCHORS.pageUrl).toBe('pc/agent-explore')
  })

  it('锚点里没有写死的哈希类名（形如 card-BH6tCr）', () => {
    for (const value of Object.values(CHECKIN_ANCHORS)) {
      // 纯 class 选择器 + 带哈希后缀才是要防的形态；
      // `[class*="rewarded-"]` 这种前缀匹配是安全的，不算哈希类名。
      expect(value).not.toMatch(/^\.[a-z][a-z0-9]*-[A-Za-z0-9]{5,}$/)
      expect(value).not.toContain('card-BH6tCr')
    }
  })
})

describe('规则：入口文案做候选，不写死一个', () => {
  /** 上游写死「免费领额度」，本机菜单里是「免费用豆包工作」。 */
  it('候选里同时有「免费领额度」和「免费用豆包工作」', () => {
    expect(CHECKIN_ENTRY_TEXTS).toContain('免费领额度')
    expect(CHECKIN_ENTRY_TEXTS).toContain('免费用豆包工作')
  })

  it('定位脚本按候选依次尝试', () => {
    expect(source()).toMatch(/for \(const wanted of entries\)/)
  })
})

describe('规则：状态判定分支与上游一致', () => {
  it('没有卡片且未登录 → not_logged_in', () => {
    expect(classifyCheckinState(state({ hasCard: false, loginWords: true }))).toBe('not_logged_in')
  })

  it('没有卡片且已登录 → no_card', () => {
    expect(classifyCheckinState(state({ hasCard: false }))).toBe('no_card')
  })

  it('有可点的「立即签到」→ pending', () => {
    expect(classifyCheckinState(state({ hasButton: true, buttonText: '立即签到', buttonDisabled: false }))).toBe('pending')
  })

  it('有 rewarded 标记 → checked_in', () => {
    expect(classifyCheckinState(state({ hasRewardedMark: true }))).toBe('checked_in')
  })

  it('无按钮但页面写着已签到 → checked_in', () => {
    expect(classifyCheckinState(state({ hasButton: false, signedWords: true }))).toBe('checked_in')
  })

  it('按钮禁用 → 不是 pending（避免点一个点不动的按钮）', () => {
    expect(classifyCheckinState(state({ hasButton: true, buttonText: '立即签到', buttonDisabled: true }))).not.toBe('pending')
  })
})

describe('规则：不再有「在会话里发消息」这条路', () => {
  /** 反例（我犯过的错）：往对话输入框插入「签到」再回车。 */
  it('代码里没有向输入框插入文字的路径', () => {
    expect(source()).not.toContain('Input.insertText')
    expect(source()).not.toContain('FIND_INPUT_SCRIPT')
  })

  it('模块注释里记录了这次抄错入口的经过', () => {
    expect(source()).toMatch(/历史对话|同名/)
  })
})

describe('规则：签到页必须由账号菜单打开（不是会话）', () => {
  it('走「左下角账号按钮 → 菜单入口」', () => {
    const text = source()
    expect(text).toContain('LOCATE_ACCOUNT_SCRIPT')
    expect(text).toContain('button[aria-haspopup="menu"]')
    expect(text).toContain('locateEntryScript')
  })

  it('先复用已开的签到页，没有再走菜单', () => {
    const text = source()
    const idx = text.indexOf('let pageTarget')
    expect(idx).toBeGreaterThan(-1)
    expect(text.slice(idx, idx + 300)).toContain('CHECKIN_ANCHORS.pageUrl')
  })
})

describe('规则：收敛判据与诚实报告', () => {
  /** 反例：点完就算成功。 */
  it('以状态收敛为成功判据，接口 200 只作为旁证', () => {
    const text = source()
    expect(text).toMatch(/终态|finalState !== 'pending'/)
    expect(text).toMatch(/签到接口返回成功，但页面状态未刷新/)
  })

  it('点了但没收敛时不谎报成功', () => {
    expect(source()).toMatch(/点击后签到状态未变为已签到/)
  })

  it('接口未捕获时如实说明', () => {
    expect(source()).toMatch(/未捕获到签到接口请求/)
  })

  /** 首次成功读到卡片时落盘 DOM，以后能核对选择器是否还成立。 */
  it('读到卡片时把 DOM 落盘', () => {
    expect(checkinPopupDumpPath()).toContain('doubao-checkin-card.html')
    expect(source()).toMatch(/writeFileSync\(\s*checkinPopupDumpPath\(\)/)
  })
})

describe('规则：桌面端流程的硬约束', () => {
  it('默认恢复成不带调试端口的普通实例', () => {
    const text = source()
    expect(text).toContain('const restore = options.restore !== false')
    expect(text).toMatch(/if \(launched && restore\)/)
  })

  it('只在显式 claim 时才点按钮', () => {
    expect(source()).toMatch(/if \(options\.claim !== true\)/)
  })

  it('点之前重新取一次按钮坐标（状态可能刚变）', () => {
    expect(source()).toMatch(/按钮已消失，可能状态刚刚变化/)
  })
})

describe('规则：网页版被端限制挡住（实测结论，防重复调查）', () => {
  it('记录了 HTTP 直调拿不到活动', () => {
    const text = source()
    expect(text).toContain('710010202')
    expect(text).toContain('campaign_group_code')
  })

  it('记录了「仅支持在豆包电脑版参与」这条端限制', () => {
    expect(source()).toMatch(/仅支持在豆包电脑版参与/)
  })
})
