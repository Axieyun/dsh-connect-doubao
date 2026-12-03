/**
 * 规则：输入框读数必须是 workbuddy 那个形态，不能被简化成一个小标签。
 *
 * 用户原始要求：「会话右下角的 ui 没和 workbuddy 一样」。之前那版只有倍率
 * 小标签，读不出「我还有多少额度」「有几个号」。这里把形态钉住。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const read = (p: string): string => readFileSync(join(root, p), 'utf8')

describe('规则：读数是「裸读数目 + 点击弹面板」，不是按钮', () => {
  it('存在 ComposerCredits 与 Gate 两个模块', () => {
    expect(existsSync(join(root, 'src/client/ComposerCredits.tsx'))).toBe(true)
    expect(existsSync(join(root, 'src/client/ComposerCreditsGate.tsx'))).toBe(true)
  })

  /** workbuddy 的原话：行本身是裸的可点读数，没有刷新控件。 */
  it('读数上没有刷新控件（刷新在面板里）', () => {
    const credits = read('src/client/ComposerCredits.tsx')
    const readoutStart = credits.indexOf('dbq-credits-readout')
    const readoutEnd = credits.indexOf('</button>', readoutStart)
    const readoutBlock = credits.slice(readoutStart, readoutEnd)
    expect(readoutBlock).not.toContain('刷新')
    // 面板里必须有刷新
    expect(credits).toContain('dbq-credits-refresh')
  })

  /** 读数形态是 `<provider 名> · <余额>`。 */
  it('读数文案是「豆包 Pro · 余额」形态', () => {
    const credits = read('src/client/ComposerCredits.tsx')
    expect(credits).toMatch(/豆包 Pro ·/)
  })

  /**
   * 反例：读不到余额时显示 0 → 那是在编造一个关于账号的错误结论。
   * workbuddy 的原话：那一行会显示 `—`，绝不是 `0`。
   */
  it('读不到余额显示 —，不显示 0', () => {
    const credits = read('src/client/ComposerCredits.tsx')
    expect(credits).toMatch(/if \(value === null\) return '—'/)
    // 宿主侧也必须是 null 而不是 0
    const status = read('src/doubao-status.ts')
    expect(status).toMatch(/anyAmount \? total : null/)
  })

  /** 面板内是账号表格，点行即切换账号。 */
  it('面板是账号表格，点行切换账号', () => {
    const credits = read('src/client/ComposerCredits.tsx')
    expect(credits).toContain('dbq-credits-table')
    expect(credits).toContain("action: 'select'")
  })

  /**
   * 规则：每账号读数只在面板打开时抓。
   *
   * 反例：5 分钟一次的读数乘以账号数 —— 一个健康的余额不该为一张没人看的
   * 表格付上游请求（workbuddy 的原始设计理由）。
   */
  it('面板数据只在打开时加载', () => {
    const credits = read('src/client/ComposerCredits.tsx')
    expect(credits).toMatch(/if \(!open\) \{[\s\S]{0,120}setPanelData\(null\)[\s\S]{0,60}return/)
  })

  /** 读数用 5 分钟周期，与余额的变化尺度一致。 */
  it('读数刷新周期是 5 分钟', () => {
    const credits = read('src/client/ComposerCredits.tsx')
    expect(credits).toMatch(/READOUT_INTERVAL_MS\s*=\s*5 \* 60 \* 1000/)
  })
})

describe('规则：读数只在当前模型属于本插件时显示', () => {
  /**
   * 反例：不判断 provider 就在所有会话里显示 —— 旧版 dsh-connect-doubao 同时
   * 装着，用 `doubao` provider 的会话里不该出现本插件的余额。
   */
  it('provider 判断是精确匹配 doubao-pro，不是前缀/包含', () => {
    const gate = read('src/client/ComposerCreditsGate.tsx')
    expect(gate).toMatch(/provider === 'doubao-pro'/)
    // 不得用 startsWith / includes 之类
    expect(gate).not.toMatch(/provider\.startsWith/)
    expect(gate).not.toMatch(/provider\.includes/)
  })

  /** `next` 压过 `lastUsed`：已选未发仍是 composer 显示的选择。 */
  it('next 优先于 lastUsed', () => {
    const gate = read('src/client/ComposerCreditsGate.tsx')
    expect(gate).toMatch(/projection\?\.next \?\? projection\?\.lastUsed/)
  })

  /** 投影缺失时不显示：宁可空着，也不显示一个可能属于别人的余额。 */
  it('投影缺失时不渲染读数', () => {
    const credits = read('src/client/ComposerCredits.tsx')
    expect(credits).toMatch(/if \(!visible\) return null/)
  })

  /**
   * 规则：挂在 `input.right`（紧贴模型选择器），不是 `input.left`。
   *
   * workbuddy 记录的原因：`input.left` 落在权限选择器旁 8px 处，两者都可点，
   * 伸手点「完全权限」会落到读数上把面板打开。
   */
  it('注册在 conversation.input.right 且 order 与 workbuddy 一致', () => {
    const index = read('src/client/index.ts')
    expect(index).toContain("'conversation.input.right'")
    expect(index).not.toMatch(/slots\.inject\('conversation\.input\.left'/)
    // order 4 = 紧贴模型选择器
    const regBlock = index.slice(index.indexOf("id: 'doubao-credits-pro'"))
    expect(regBlock.slice(0, 120)).toMatch(/order: 4/)
  })
})

describe('规则：面板行为与 workbuddy 一致', () => {
  it('存在锚定定位与外部点击关闭两个 hook', () => {
    const popover = read('src/client/popover.ts')
    expect(popover).toContain('useAnchoredPosition')
    expect(popover).toContain('useDismissOnOutsidePointer')
  })

  /** 反例：只在 resize 时重测 → 祖先滚动容器移动时面板留在原地。 */
  it('锚定定位监听 scroll 的捕获阶段', () => {
    const popover = read('src/client/popover.ts')
    expect(popover).toMatch(/addEventListener\('scroll', place, true\)/)
  })

  /** 反例：用 click 关闭 → 下面元素先被点到。 */
  it('外部关闭用 pointerdown 而不是 click', () => {
    const popover = read('src/client/popover.ts')
    expect(popover).toMatch(/addEventListener\('pointerdown', closeOutside\)/)
  })

  /** portal 算内部，否则点击面板本身会被判成外部而关掉它。 */
  it('外部关闭时把 portal 当作内部', () => {
    const popover = read('src/client/popover.ts')
    expect(popover).toMatch(/portal\?\.current\?\.contains\(event\.target\) !== true/)
  })

  /**
   * 反例（workbuddy 记录过的事故）：`react-dom` 被打包而不是外置 → 内联的
   * 开发构建以 process.env.NODE_ENV 开头，浏览器里抛 ReferenceError，
   * 整个客户端半边导入失败。
   */
  it('react-dom 必须在 CLIENT_EXTERNALS 里（否则 createPortal 会炸掉整个客户端）', () => {
    const config = read('tsdown.config.ts')
    const block = config.slice(config.indexOf('CLIENT_EXTERNALS'))
    const externals = block.slice(0, block.indexOf('] as const'))
    expect(externals).toContain("'react-dom'")
  })

  /** 面板要 esc 关闭。 */
  it('Escape 关闭面板', () => {
    const credits = read('src/client/ComposerCredits.tsx')
    expect(credits).toMatch(/event\.key === 'Escape'/)
  })

  /** 面板要能被读屏识别为对话框。 */
  it('面板带 role=dialog 与 aria-label', () => {
    const credits = read('src/client/ComposerCredits.tsx')
    expect(credits).toContain('role="dialog"')
    expect(credits).toContain('aria-label')
    // 触发器要有 aria-haspopup / aria-expanded
    expect(credits).toContain('aria-haspopup')
    expect(credits).toContain('aria-expanded')
  })
})

describe('规则：credits 路由的隔离与安全', () => {
  it('路由路径带 -pro 前缀', () => {
    const contract = read('src/client/contract.ts')
    expect(contract).toContain("'/plugins/dsh-connect-doubao-pro/credits'")
  })

  /** 与 pool 路由一样受 loopback 与写头保护。 */
  it('GET 与 POST 都过 guard，POST 需要写头', () => {
    const status = read('src/doubao-status.ts')
    const fnStart = status.indexOf('export function registerDoubaoCreditsRoute')
    expect(fnStart).toBeGreaterThan(-1)
    const fnBody = status.slice(fnStart, status.indexOf('\n}\n', fnStart))
    expect(fnBody).toContain('guard(req, res')
    expect(fnBody).toMatch(/write: req\.method === 'POST'/)
  })

  /** 一个账号失败不得让整个面板空白。 */
  it('逐账号并发读取，单个失败只影响那一行', () => {
    const status = read('src/doubao-status.ts')
    const fnStart = status.indexOf('export function registerDoubaoCreditsRoute')
    const fnBody = status.slice(fnStart, status.indexOf('\n}\n', fnStart))
    expect(fnBody).toContain('Promise.all')
    // 每行自己的 error 字段
    expect(fnBody).toMatch(/error: quota\.error === undefined \? null/)
  })
})
