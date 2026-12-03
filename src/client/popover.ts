/**
 * 输入框读数面板需要的两个 shell 行为：把面板挂到触发器上，以及外部按下时关闭。
 *
 * 参考：dsh-connect-workbuddy 的 `client/popover.ts`（其源头是
 *   dingminhua/dsh-connect-trae 的 `client/popover.ts`）。逐条沿用其判断：
 *   同样的上下放置、同样的视口收边、同样的 scroll(capture)/resize/自身尺寸
 *   变化重测、同样的「pointerdown 落在触发器与面板之外即关闭」。这些不是
 *   随手写的 —— 那边 2.12.0/2.13.0 的面板位置错乱留下了记录，这里直接采用
 *   其最终结论。
 *
 * 本地实现而不从 `@deepseek-ai/dsh-client-ui-primitives` 导入：shell 确实为
 * 插件 bundle 注册了那个包，导入是合法的 —— 这是刻意选择，不是绕路：两个
 * 行为合计约 40 行 DOM 几何，自己持有它们让本组件能在 Node 测试里直接渲染，
 * 而不必 mock 一个本身还依赖 `*.module.css` 与更多 DSH 依赖的包。
 *
 * 一条被误诊过的事记在这里，因为这类事会被反复重新争论：参考项目当年的
 * 客户端加载失败曾被归因于「导入了 primitives 包」。不是那个原因。真因是
 * `import { createPortal } from 'react-dom'` 被打包而不是外置 —— 内联的
 * 开发构建以 `process.env.NODE_ENV` 开头，在浏览器里抛
 * `ReferenceError: process is not defined`，发生在模块求值期，于是整个
 * 客户端半边导入失败。见 `tsdown.config.ts` 的 `CLIENT_EXTERNALS`。
 */
import { useEffect, useLayoutEffect, useState } from 'react'
import type { CSSProperties, RefObject } from 'react'

/** {@link useAnchoredPosition} 的输入。 */
export interface AnchoredPositionOptions {
  /** 浮层是否已挂载并应跟随锚点。 */
  open: boolean
  /** 面板挂靠的元素。 */
  anchorRef: RefObject<HTMLElement | null>
  /** 浮层自身，用于测量真实尺寸后收边。 */
  panelRef: RefObject<HTMLElement | null>
  /** 从锚点的哪条边挂出：上方（`top`）或下方（`bottom`）。 */
  side?: 'top' | 'bottom'
  /** 与锚点的哪条边对齐：左（`start`）或右（`end`）。 */
  align?: 'start' | 'end'
  /** `side` 指定的边与面板之间保留的距离。 */
  gap: number
  /** 面板与视口每条边之间保留的距离。 */
  margin: number
}

/**
 * 与视口顶部保持的净空。
 *
 * shell 在窗口顶部保留一条区域（`--dsh-frame-top-clearance`）给窗口装饰，
 * 只按 `margin` 收边会让面板仍然落到它下面。变量缺失与全屏与否的分支按
 * shell 自己的方式处理：回退到 `min`。
 */
export function overlayTopMargin(min: number): number {
  if (typeof document === 'undefined') return min
  const root = document.documentElement
  const clearance = Number.parseFloat(getComputedStyle(root).getPropertyValue('--dsh-frame-top-clearance'))
  if (Number.isNaN(clearance)) return min
  return Math.max(min, (root.hasAttribute('data-fullscreen') ? 0 : clearance) + 20)
}

/** 让一个 `position: fixed` 浮层锚定在触发器上。 */
export function useAnchoredPosition(options: AnchoredPositionOptions): CSSProperties | null {
  const { open, anchorRef, panelRef, side = 'bottom', align = 'start', gap, margin } = options
  const [position, setPosition] = useState<CSSProperties | null>(null)

  // layout effect：首次测量发生在打开面板的那次提交里，收边用的是真实尺寸，
  // 于是面板不会先在错误位置闪一下。
  useLayoutEffect(() => {
    if (!open) {
      setPosition(null)
      return undefined
    }
    const place = (): void => {
      const rect = anchorRef.current?.getBoundingClientRect()
      if (rect === undefined) return
      const panel = panelRef.current
      const width = panel?.offsetWidth ?? 0
      const height = panel?.offsetHeight ?? 0
      let left = align === 'end' ? rect.right - width : rect.left
      let top = side === 'top' ? rect.top - gap - height : rect.bottom + gap
      // 只在尺寸已知的轴上收边：零测量会把面板钉在 margin 上。
      if (width > 0) left = Math.min(Math.max(left, margin), window.innerWidth - width - margin)
      if (height > 0) top = Math.min(Math.max(top, overlayTopMargin(margin)), window.innerHeight - height - margin)
      setPosition({ left, top })
    }
    place()
    // 捕获阶段：祖先滚动容器也会移动锚点，window 上的冒泡监听看不到它。
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    // 面板自身高度会在这两个事件之外变化（出现一行状态），陈旧的收边会让它
    // 越过必须遵守的 margin。判空因为 jsdom 下没有 ResizeObserver。
    const panel = panelRef.current
    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined' && panel !== null) {
      observer = new ResizeObserver(place)
      observer.observe(panel)
    }
    return () => {
      observer?.disconnect()
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open, anchorRef, panelRef, side, align, gap, margin])

  return position
}

/**
 * 点击落在浮层之外时关闭它。
 *
 * `portal` 算作内部：面板被 portal 到 `document.body`，不是 `root` 的后代，
 * 点击面板本身否则会被判成「外部」而把用户正在用的浮层关掉。
 */
export function useDismissOnOutsidePointer(
  root: RefObject<HTMLElement | null>,
  open: boolean,
  setOpen: (open: boolean) => void,
  portal?: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    if (!open) return undefined
    const closeOutside = (event: PointerEvent): void => {
      if (event.target instanceof Node
        && root.current?.contains(event.target) !== true
        && portal?.current?.contains(event.target) !== true) {
        setOpen(false)
      }
    }
    // 用 `pointerdown` 而不是 `click`：按下即关才是 shell 浮层的手感，
    // 而且它发生在下面某个元素被点击生效之前。
    document.addEventListener('pointerdown', closeOutside)
    return () => { document.removeEventListener('pointerdown', closeOutside) }
  }, [root, open, setOpen, portal])
}
