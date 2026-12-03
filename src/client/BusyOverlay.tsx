/**
 * 忙碌遮罩：所有「结果要等列表重读才落到屏幕上」的账号操作共用一层。
 *
 * 参考：dsh-connect-workbuddy 的 `client/BusyOverlay.tsx`。
 *
 * 关键设计（照抄它的语义，这是它最有价值的部分）：
 *   遮罩不只表示「请求还在飞」，而是持续到**列表刷新落地**为止。Host 已经
 *   改完、卡片的快照还没回来，这段真空期就是用户看到的「删了但还在」
 *   「添加了但没出现」。把遮罩的关闭条件绑在刷新完成上，延迟就从
 *   「看不见」变成「看着它发生」。
 *
 * 遮罩本身不自己计时：文案由调用方按场景给出（删除中 / 测试中 / 登录中），
 * 这里只负责「显示什么」。这是它唯一需要被共用的事实来源 —— 各处的场景
 * 文案不同，视觉与语义必须一致。
 *
 * @module dsh-connect-doubao/client-busy-overlay
 */
import type { ReactElement } from 'react'

export interface BusyOverlayProps {
  /** 场景文案，调用方已本地化（例如「正在删除…」）。 */
  message: string
  /** 文案下方的补充细节，已本地化；缺省不渲染。 */
  hint?: string
  /** 是否显示。false 时什么都不渲染 —— 常驻的隐形层会吃掉点击。 */
  visible: boolean
}

/**
 * 遮罩的转圈：一段会呼吸的弧。
 *
 * 用 SVG 而不是 CSS border-ring：单色双弧在任何主题下都可读，且
 * `currentColor` 让它继承所在层的颜色。`aria-hidden` 因为遮罩的
 * `role="status"` 已经会播报文案，装饰性弧线再播报一次是噪音。
 */
function VeilSpinner(): ReactElement {
  return (
    <svg className="dbq-veil-spinner" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <circle className="dbq-veil-spinner-track" cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="2" />
      <circle className="dbq-veil-spinner-arc" cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

/**
 * 遮罩本体。
 *
 * 刻意**不是** modal dialog：它没有可聚焦控件、没有关闭方式 —— 用户在这里
 * 没有要决定的事，只有一段要等的时间。`aria-busy` 加礼貌级 live region
 * 就够，这就是等待界面需要的全部无障碍契约。
 */
export function BusyOverlay({ message, hint, visible }: BusyOverlayProps): ReactElement | null {
  if (!visible) return null
  return (
    <div className="dbq-veil" role="status" aria-busy="true" aria-live="polite">
      <div className="dbq-veil-card">
        <VeilSpinner />
        <span className="dbq-veil-text">{message}</span>
        {hint === undefined ? null : <span className="dbq-veil-hint">{hint}</span>}
      </div>
    </div>
  )
}
