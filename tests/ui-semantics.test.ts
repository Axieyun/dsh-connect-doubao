/**
 * 规则：草稿态与忙碌遮罩的语义不能被简化掉。
 *
 * 这两个都是 workbuddy 花了几轮才修对的交互，用测试把它们钉住，
 * 防止后续重构时「顺手简化」成错误行为。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const read = (p: string): string => readFileSync(join(root, p), 'utf8')

describe('规则：偏好走草稿，运行时事实立即生效', () => {
  /**
   * workbuddy 的原话：「一种状态、两套写入」。偏好（模式开关）走草稿+保存；
   * 测试结果等运行时事实由 Host 直接落盘，绝不经保存按钮 ——
   * 混在一起时，一次「保存」会用旧草稿覆盖刚测出的结果。
   */
  it('模式开关有草稿状态，不直接写服务端', () => {
    const card = read('src/client/DoubaoPoolCard.tsx')
    // 草稿态必须是 null-able（null = 未编辑，跟随服务端）
    expect(card).toMatch(/useState<boolean \| null>/)
    // onChange 只能改草稿，不能直接 postPool
    const modeBlock = card.slice(card.indexOf('dbq-pool-modebar'), card.indexOf('dbq-pool-empty'))
    expect(modeBlock).toContain('setDraftManual')
    const onChangeBlock = modeBlock.slice(modeBlock.indexOf('onChange'))
    const onChangeEnd = onChangeBlock.indexOf('}}')
    expect(onChangeBlock.slice(0, onChangeEnd)).not.toContain('postPool')
  })

  it('有 dirty 标记与保存/放弃按钮', () => {
    const card = read('src/client/DoubaoPoolCard.tsx')
    expect(card).toContain('modeDirty')
    expect(card).toContain('未保存')
    expect(card).toContain('保存')
    expect(card).toContain('放弃')
  })

  /**
   * 反例（不这么做会怎样）：用户点「放弃」后，服务端轮询返回了另一个值，
   * 本地草稿一直压着它，界面从此与服务端不一致。
   */
  it('服务端值与草稿一致时自动清除草稿（不留下永久压制的本地状态）', () => {
    const card = read('src/client/DoubaoPoolCard.tsx')
    expect(card).toMatch(/draftManualRaw === serverManual[\s\S]{0,80}setDraftManual\(null\)/)
  })

  /** 运行时事实（测试）必须立即生效，不得进入草稿。 */
  it('测试操作直接生效，不进入草稿', () => {
    const card = read('src/client/DoubaoPoolCard.tsx')
    const testAll = card.indexOf("postPool('test-all')")
    expect(testAll).toBeGreaterThan(-1)
    // 该调用点附近不应出现 setDraftManual
    const around = card.slice(Math.max(0, testAll - 300), testAll + 100)
    expect(around).not.toContain('setDraftManual')
  })
})

describe('规则：忙碌遮罩必须持续到列表刷新落地', () => {
  it('存在 BusyOverlay 组件且被卡片使用', () => {
    expect(existsSync(join(root, 'src/client/BusyOverlay.tsx'))).toBe(true)
    const card = read('src/client/DoubaoPoolCard.tsx')
    expect(card).toContain('BusyOverlay')
  })

  /** workbuddy 的原话：遮罩不仅表示「请求还在飞」，而是持续到列表刷新落地。 */
  it('遮罩在有返回值、setView 之后才关闭（不是请求一返回就关）', () => {
    const card = read('src/client/DoubaoPoolCard.tsx')
    const actStart = card.indexOf('const act = useCallback')
    const actBlock = card.slice(actStart, card.indexOf('}, [])', actStart))
    const setViewAt = actBlock.indexOf('setView(next)')
    const setBusyFalseAt = actBlock.indexOf('setBusy(false)')
    expect(setViewAt).toBeGreaterThan(-1)
    expect(setBusyFalseAt).toBeGreaterThan(-1)
    // setBusy(false) 必须在拿到 next 之后（即不在 await 之前）
    const awaitAt = actBlock.indexOf('await fn()')
    expect(awaitAt).toBeLessThan(setBusyFalseAt)
  })

  /** 反例：遮罩文案写死一句话 → 用户分不清在等什么。 */
  it('遮罩文案随操作场景变化', () => {
    const card = read('src/client/DoubaoPoolCard.tsx')
    expect(card).toContain('BUSY_COPY')
    // 至少覆盖主要操作（键可能带引号，如 'test-all'）
    for (const action of ['add', 'remove', 'test-all', 'rename', 'order']) {
      expect(card).toMatch(new RegExp(`['"]?${action}['"]?:\\s*\\{[^}]*message:`))
    }
  })

  /** 反例：不可见的遮罩层仍会吃掉点击 —— 必须条件渲染。 */
  it('不可见时不渲染 DOM（避免隐形层吃掉点击）', () => {
    const overlay = read('src/client/BusyOverlay.tsx')
    expect(overlay).toMatch(/if \(!visible\) return null/)
  })

  /** 无障碍：等待界面需要 aria-busy + 礼貌级 live region。 */
  it('遮罩带 aria-busy 与 aria-live', () => {
    const overlay = read('src/client/BusyOverlay.tsx')
    expect(overlay).toContain('aria-busy')
    expect(overlay).toContain('aria-live="polite"')
    expect(overlay).toContain('role="status"')
  })

  /** 反例：装饰性转圈被屏幕阅读器重复播报。 */
  it('转圈 svg 标了 aria-hidden', () => {
    const overlay = read('src/client/BusyOverlay.tsx')
    const svgBlock = overlay.slice(overlay.indexOf('<svg'), overlay.indexOf('</svg>'))
    expect(svgBlock).toContain('aria-hidden')
  })

  /** 尊重系统「减少动态效果」设置。 */
  it('CSS 尊重 prefers-reduced-motion', () => {
    const styles = read('src/client/styles.ts')
    // styles.ts 里有多个 prefers-reduced-motion 块（rate controls 也有一个），
    // 这里检查的是遮罩的那一个 —— 它在文件末尾（最后出现）。
    const idx = styles.lastIndexOf('prefers-reduced-motion')
    expect(idx).toBeGreaterThan(-1)
    const block = styles.slice(idx, idx + 400)
    expect(block).toContain('animation: none')
    // 且必须同时覆盖弧线与容器两个动画
    expect(block).toContain('.dbq-veil-spinner')
    expect(block).toContain('.dbq-veil-spinner-arc')
  })
})

describe('规则：拖拽手柄不能抢走行内按钮的点击', () => {
  /**
   * 反例：整行 draggable 会让按钮点不动（拖拽手势先吃掉 mousedown）。
   * 只有手柄可拖，按钮才能正常点击。
   */
  it('只有手柄元素 draggable，行本身不 draggable', () => {
    const card = read('src/client/DoubaoPoolCard.tsx')
    // 行元素的开标签里不能有 draggable
    const rowIdx = card.indexOf('className={\n                  `dbq-pool-row')
    expect(rowIdx).toBeGreaterThan(-1)
    // 从行标签开始到第一个 > 结束，这段里不能出现 draggable
    const rowTagEnd = card.indexOf('>', rowIdx)
    expect(card.slice(rowIdx, rowTagEnd)).not.toContain('draggable')
    // 手柄（带 onDragStart 的那个 span）必须有 draggable
    const dragStartIdx = card.indexOf('onDragStart')
    expect(dragStartIdx).toBeGreaterThan(-1)
    const gripStart = card.lastIndexOf('dbq-pool-col-grip', dragStartIdx)
    const gripTag = card.slice(gripStart, dragStartIdx)
    expect(gripTag).toContain('draggable')
  })

  it('拖拽开始会写入 dataTransfer（Firefox 必需，否则不启动拖拽）', () => {
    const card = read('src/client/DoubaoPoolCard.tsx')
    expect(card).toContain('dataTransfer.setData')
  })

  it('拖拽结束清理状态（否则行会一直半透明）', () => {
    const card = read('src/client/DoubaoPoolCard.tsx')
    expect(card).toMatch(/onDragEnd=\{\(\) => \{ setDragId\(null\); setOverId\(null\) \}\}/)
  })
})
