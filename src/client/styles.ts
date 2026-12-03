/**
 * Card styling, delivered as one scoped stylesheet string.
 *
 * A string (not a CSS import) because the browser bundle is injected into the
 * host page at runtime: a `import './x.css'` would need a bundler plugin the
 * client build deliberately does not use, and a `<style>` element inserted on
 * mount keeps the card self-contained.
 *
 * Every selector is namespaced under `dbq-` so nothing here can reach a host
 * element, and every rule uses explicit colours rather than host tokens — a
 * card that inherited the host's theme variables would render unreadable the
 * moment the host renames one.
 *
 * Colours are checked for contrast against their own background (all text
 * pairs are >= 4.5:1, the WCAG AA threshold for body text).
 *
 * Visual hierarchy: one soft surface for the card, one raised panel per quota
 * window, a hairline between sections, and exactly one loud element per row
 * (the "what is left" figure). Numbers use tabular figures so a countdown
 * ticking every second does not make the line jitter.
 *
 * @module dsh-connect-doubao/client-styles
 */
export const DOUBAO_CARD_CSS = `
.dbq-card { display: flex; flex-direction: column; gap: 16px; padding: 16px 18px;
  border: 1px solid #262b33; border-radius: 14px; color: #e8eaed;
  background:
    radial-gradient(120% 150% at 0% 0%, rgba(74, 158, 255, .12), transparent 58%),
    linear-gradient(180deg, #191c22 0%, #14161b 100%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .04), 0 12px 30px -14px rgba(0, 0, 0, .8);
  font-size: 13px; line-height: 1.55; font-variant-numeric: tabular-nums; }

.dbq-head { display: flex; align-items: baseline; justify-content: space-between;
  gap: 12px; padding-bottom: 2px; }
.dbq-title { font-weight: 600; font-size: 15px; letter-spacing: .01em; }
.dbq-sub { color: #9aa0a6; font-size: 12px; }

.dbq-section { display: flex; flex-direction: column; gap: 10px; }
/* Hairline instead of a box per section: five bordered boxes read as a form,
   one card with dividers reads as a panel. */
.dbq-section + .dbq-section { padding-top: 16px; border-top: 1px solid #21252c; }
.dbq-section-title { font-weight: 600; font-size: 12px; letter-spacing: .05em;
  color: #b6bdc7; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
/* Counts and the plan name double as a pill, so they stop competing with the
   section label for the same visual weight. */
.dbq-count { color: #a8bdd4; font-size: 11px; font-weight: 500; letter-spacing: 0;
  background: #1e242c; border: 1px solid #2b323c; border-radius: 999px; padding: 1px 8px; }
.dbq-note { color: #9aa0a6; font-size: 12px; }

/* One raised panel per window: the row is the unit of the quota area, so it
   carries the surface instead of sitting bare on the card. */
.dbq-row { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px;
  background: #13161b; border: 1px solid #20242b; border-radius: 10px;
  transition: border-color .15s ease, background .15s ease; }
.dbq-row:hover { border-color: #2c333d; background: #151920; }
.dbq-row-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
.dbq-label { font-weight: 500; font-size: 12.5px; color: #dfe3e8; }
/* The loud element of the row: what is left, at a size the eye lands on first. */
.dbq-figure { font-size: 14px; font-weight: 600; color: #eef2f7; white-space: nowrap; }
.dbq-figure-sub { color: #9aa0a6; font-size: 12px; font-weight: 400; }
.dbq-row-foot { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.dbq-meta { color: #9aa0a6; font-size: 11.5px; white-space: nowrap; }
.dbq-bar { height: 8px; border-radius: 999px; background: #1c2027; overflow: hidden;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .03); }
.dbq-fill { height: 100%; border-radius: 999px; background: linear-gradient(90deg, #3b82f6, #60a5fa);
  box-shadow: 0 0 10px rgba(74, 158, 255, .4);
  transition: width .5s cubic-bezier(.22, .61, .36, 1), background .2s ease; }
.dbq-fill.dbq-warn { background: linear-gradient(90deg, #d97706, #fbbf24);
  box-shadow: 0 0 10px rgba(245, 166, 35, .38); }
.dbq-fill.dbq-full { background: linear-gradient(90deg, #dc2626, #ef4444);
  box-shadow: 0 0 10px rgba(229, 83, 75, .42); }

.dbq-state { display: flex; align-items: center; gap: 8px; }
.dbq-dot { width: 8px; height: 8px; border-radius: 999px; flex: none; background: #4a9eff;
  box-shadow: 0 0 0 3px rgba(74, 158, 255, .18); }
.dbq-dot.dbq-warn { background: #f5a623; box-shadow: 0 0 0 3px rgba(245, 166, 35, .18); }
.dbq-dot.dbq-bad { background: #e5534b; box-shadow: 0 0 0 3px rgba(229, 83, 75, .2); }
.dbq-state-text { color: #e8eaed; }
.dbq-profile { color: #8b929b; font-size: 11.5px; word-break: break-all; }

.dbq-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.dbq-btn { appearance: none; border: 1px solid #333a44; background: #20242b; color: #e8eaed;
  border-radius: 8px; padding: 6px 11px; font-size: 12px; font-weight: 500; cursor: pointer;
  transition: background .15s ease, border-color .15s ease, transform .06s ease; }
.dbq-btn:hover:not(:disabled) { background: #272d36; border-color: #3f4956; }
.dbq-btn:active:not(:disabled) { transform: translateY(1px); }
.dbq-btn:focus-visible { outline: 2px solid #60a5fa; outline-offset: 2px; }
.dbq-btn:disabled { opacity: .45; cursor: not-allowed; }
.dbq-btn.dbq-primary { border-color: #3b82f6; background: #2563eb; color: #fff; }
.dbq-btn.dbq-primary:hover:not(:disabled) { background: #2f6ff0; border-color: #60a5fa; }
.dbq-btn.dbq-dirty { border-color: #f5a623; background: #3a2c15; color: #ffd79a; }
.dbq-dirty-flag { color: #f5a623; font-size: 12px; }

.dbq-models { display: flex; flex-direction: column; gap: 6px; }
.dbq-model { display: flex; align-items: flex-start; gap: 9px; padding: 7px 10px; cursor: pointer;
  border: 1px solid #20242b; border-radius: 8px; background: #13161b;
  transition: background .15s ease, border-color .15s ease; }
.dbq-model:hover { background: #161a20; border-color: #2b323c; }
.dbq-model input[type=checkbox] { margin: 2px 0 0; flex: none; accent-color: #4a9eff; }
.dbq-model-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.dbq-model-name { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.dbq-badge { font-size: 11px; color: #9fb2c8; background: #1e242c; border: 1px solid #2f3641;
  border-radius: 999px; padding: 0 7px; }
/* The multiplier the client menu prints next to a model. Monospace-ish and
   narrow so a column of them lines up; a campaign tag is outlined instead of
   filled so a temporary promo cannot read as the standing price. */
.dbq-rate { font-size: 11px; color: #ffcf7a; background: #2a2418; border: 1px solid #4a3c22;
  border-radius: 999px; padding: 0 7px; font-variant-numeric: tabular-nums; }
.dbq-rate-promo { color: #ffb4a8; background: transparent; border-style: dashed; }
/* The thinking ladder a model offers. A level the client declares but no real
   request has exercised yet is dimmed and dotted, never silently dropped. */
.dbq-levels { display: inline-flex; gap: 4px; flex-wrap: wrap; }
.dbq-level { font-size: 11px; color: #8fa6bd; border: 1px solid #2f3641; border-radius: 6px;
  padding: 0 5px; }
.dbq-level-unverified { color: #7b8a99; border-style: dotted; }
.dbq-model-desc { color: #9aa0a6; font-size: 11px; }
.dbq-saved { color: #7fd18a; font-size: 12px; }
.dbq-error { color: #ff9d99; font-size: 12px; }

@media (prefers-reduced-motion: reduce) {
  .dbq-fill, .dbq-btn, .dbq-row, .dbq-model, .dbq-rate-trigger { transition: none; }
}

/* ---- dialog composer model-selector & toolbar multiplier control ---- */
.dbq-host-badged {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  vertical-align: baseline;
  white-space: nowrap;
}
.dbq-host-badged-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dbq-host-badge {
  flex: none;
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  padding: 1px 8px;
  font-size: 11px;
  line-height: 17px;
  font-weight: 500;
  white-space: nowrap;
}
.dbq-host-badge[data-tone="outline"] {
  border: 0.5px solid var(--dsw-alias-border-l4, #3a404a);
  color: var(--dsw-alias-label-tertiary, #9aa0a6);
}
.dbq-host-badge[data-tone="solid"] {
  background: var(--dsw-alias-label-primary, #e6e8eb);
  color: var(--dsw-alias-bg-layer-3, #181a1f);
}
.dbq-host-badge[data-tone="neutral"] {
  background: var(--dsw-alias-bg-module-platform, rgba(128, 128, 128, 0.14));
  color: var(--dsw-alias-label-secondary, #9aa0a6);
}
.dbq-host-badge[data-tone="quiet"] {
  color: var(--dsw-alias-label-tertiary, #9aa0a6);
}
.dbq-host-badge[data-tone="success"] {
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #3fb950) 10%, transparent);
  color: var(--dsw-alias-state-success-primary, #3fb950);
}
.dbq-host-badge[data-tone="info"] {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #4a9eff) 10%, transparent);
  color: var(--dsw-alias-state-business-primary, #4a9eff);
}
.dbq-host-badge[data-tone="warning"] {
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #d29922) 12%, transparent);
  color: var(--dsw-alias-state-warn-primary, #d29922);
}
.dbq-host-badge[data-tone="danger"] {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #f85149) 10%, transparent);
  color: var(--dsw-alias-state-error-primary, #f85149);
}

.dbq-picker-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
  vertical-align: middle;
}
.dbq-picker-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dbq-picker-rate {
  flex: none;
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  padding: 0 6px;
  font-size: 11px;
  line-height: 16px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: var(--dsw-alias-state-warn-primary, #e0a838);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #e0a838) 12%, transparent);
  border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary, #e0a838) 32%, transparent);
}
.dbq-picker-rate-promo {
  color: var(--dsw-alias-state-error-primary, #ff7b72);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #ff7b72) 10%, transparent);
  border-style: dashed;
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #ff7b72) 45%, transparent);
}

.dbq-rate-control {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: none;
}
.dbq-rate-trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 8px;
  border-radius: var(--dsw-radius-sm, 6px);
  border: 0.5px solid var(--dsw-alias-border-l4, rgba(128, 128, 128, 0.25));
  background: transparent;
  color: var(--dsw-alias-label-secondary, #9aa0a6);
  font-size: 12px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: pointer;
  outline: none;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}
@media (hover: hover) {
  .dbq-rate-trigger:hover {
    background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12));
    color: var(--dsw-alias-label-primary, #e6e8eb);
  }
}
.dbq-rate-trigger-open {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.14));
  color: var(--dsw-alias-label-primary, #e6e8eb);
}
.dbq-rate-trigger-promo {
  color: var(--dsw-alias-state-error-primary, #ff7b72);
  border-style: dashed;
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #ff7b72) 45%, transparent);
}
.dbq-rate-trigger-caret {
  font-size: 10px;
  opacity: 0.75;
}

.dbq-rate-popover {
  position: fixed;
  z-index: 9999;
  width: min(340px, calc(100vw - 24px));
  max-height: min(380px, calc(100vh - 96px));
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: var(--dsw-radius-md, 10px);
  background: var(--dsw-alias-bg-layer-3, #1e2127);
  color: var(--dsw-alias-label-primary, #e6e8eb);
  border: 0.5px solid var(--dsw-alias-border-l4, rgba(128, 128, 128, 0.3));
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.28);
  font-size: 12px;
}
.dbq-rate-popover-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.dbq-rate-popover-title {
  font-weight: 600;
  font-size: 13px;
}
.dbq-rate-popover-refresh {
  padding: 2px 8px;
  border-radius: var(--dsw-radius-sm, 6px);
  border: 0.5px solid var(--dsw-alias-border-l4, rgba(128, 128, 128, 0.3));
  background: transparent;
  color: var(--dsw-alias-label-secondary, #9aa0a6);
  font-size: 11px;
  cursor: pointer;
}
.dbq-rate-popover-refresh:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.14));
  color: var(--dsw-alias-label-primary, #e6e8eb);
}
.dbq-rate-popover-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  overflow-y: auto;
  max-height: 250px;
}
.dbq-rate-popover-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border-radius: var(--dsw-radius-sm, 6px);
}
.dbq-rate-popover-row-active {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.16));
}
.dbq-rate-popover-model {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.dbq-rate-popover-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dbq-rate-current-tag {
  flex: none;
  font-size: 10px;
  padding: 0 5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #4a9eff) 14%, transparent);
  color: var(--dsw-alias-state-business-primary, #4a9eff);
}
.dbq-rate-popover-missing,
.dbq-rate-popover-empty {
  color: var(--dsw-alias-label-tertiary, #9aa0a6);
}
.dbq-rate-popover-note {
  font-size: 11px;
  line-height: 1.4;
  color: var(--dsw-alias-label-tertiary, #9aa0a6);
  border-top: 0.5px solid var(--dsw-alias-border-l4, rgba(128, 128, 128, 0.2));
  padding-top: 6px;
}

/* ---- account pool（对标 workbuddy 的表格布局）-------------------- */
.dbq-pool { display: flex; flex-direction: column; gap: 12px; }

/* 头部：标题 + 当前服务账号徽章（右对齐） */
.dbq-pool-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.dbq-pool-title { margin: 0; font-size: 15px; font-weight: 600; color: #e8eaed; }
.dbq-pool-current-badge {
  margin-left: auto; max-width: 100%; overflow: hidden; text-overflow: ellipsis;
  padding: 2px 8px; border-radius: 999px; font-size: 11px; line-height: 16px;
  color: #a8c7ff; background: rgba(74, 158, 255, .14);
  border: 1px solid rgba(74, 158, 255, .32); white-space: nowrap;
}
.dbq-pool-badge-auto { color: #9aa0a6; background: rgba(255,255,255,.05); border-color: #333943; }

/* 模式条：手动/自动切换 */
.dbq-pool-modebar {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  padding: 8px 10px; border: 1px solid #262b33; border-radius: 8px;
  background: rgba(255, 255, 255, .02);
}
.dbq-pool-mode { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: #e8eaed; cursor: pointer; }
.dbq-pool-mode input { width: 14px; height: 14px; accent-color: #4a9eff; cursor: pointer; }
.dbq-pool-mode input:disabled { cursor: not-allowed; opacity: .45; }
.dbq-pool-mode-hint { font-size: 11px; color: #9aa0a6; }

/* 草稿标记：未保存的改动 */
.dbq-pool-dirty {
  margin-left: auto; display: inline-flex; align-items: center; gap: 6px;
  padding: 3px 8px; border-radius: 6px; font-size: 11px;
  color: #e0c27a; background: rgba(251, 191, 36, .1);
  border: 1px solid rgba(251, 191, 36, .3);
}
.dbq-pool-dirty-dot {
  width: 6px; height: 6px; border-radius: 999px; background: #fbbf24; flex: none;
}
.dbq-pool-dirty button { font-size: 10.5px; padding: 2px 8px; border-radius: 5px; }

.dbq-pool-empty { font-size: 12px; line-height: 18px; color: #9aa0a6; padding: 8px 0; }

/* 表格：4 列 grid，带容器查询 */
.dbq-pool-table {
  container-type: inline-size;
  border: 1px solid #262b33; border-radius: 10px; overflow: hidden;
  background: rgba(255, 255, 255, .015);
}
.dbq-pool-thead, .dbq-pool-row {
  display: grid;
  grid-template-columns: 22px minmax(0, 1.7fr) minmax(0, 1.3fr) 54px 244px;
  align-items: center;
  column-gap: 10px;
  padding: 9px 12px;
}
.dbq-pool-thead {
  font-size: 11px; font-weight: 600; color: #8b919b;
  border-bottom: 1px solid #262b33; background: rgba(255, 255, 255, .03);
}
.dbq-pool-row { border-top: 1px solid rgba(255, 255, 255, .045); position: relative; }
.dbq-pool-thead + .dbq-pool-row { border-top: 0; }
.dbq-pool-row:hover { background: rgba(255, 255, 255, .025); }

/* 当前服务账号行：左侧色条 + 背景 + inset 阴影（workbuddy 的做法） */
.dbq-pool-row-current {
  background: rgba(86, 134, 254, .07);
  box-shadow: inset 3px 0 0 0 #4a9eff, inset 0 0 0 1px rgba(74, 158, 255, .18);
}
.dbq-pool-row-current:hover { background: rgba(86, 134, 254, .1); }

/* 拖拽：手柄、拖起态、落点指示线 */
.dbq-pool-col-grip {
  display: flex; align-items: center; justify-content: center;
  font-size: 11px; line-height: 1; letter-spacing: -1px;
  color: #5b6169; cursor: grab; user-select: none;
  border-radius: 4px; padding: 2px 0;
}
.dbq-pool-col-grip:hover { color: #9aa0a6; background: rgba(255, 255, 255, .06); }
.dbq-pool-col-grip:active { cursor: grabbing; }
.dbq-pool-row-dragging { opacity: .45; }
/* 落点：整行描一圈虚线，比单像素插入线更容易看见 */
.dbq-pool-row-drop {
  box-shadow: inset 0 0 0 1px #4a9eff, inset 3px 0 0 0 #4a9eff;
  background: rgba(74, 158, 255, .1);
}

/* 齿轮：手工指定虚拟设备 ID */
.dbq-pool-gear {
  padding: 2px 6px; font-size: 12px; line-height: 1;
  border-radius: 5px; cursor: pointer;
  border: 1px solid transparent; background: transparent;
  color: var(--dsw-alias-label-secondary, #9aa0a6);
}
.dbq-pool-gear:hover:not(:disabled) {
  color: var(--dsw-alias-label-primary, #e8eaed);
  background: var(--dsw-alias-bg-hover, rgba(255, 255, 255, .07));
}
/* 手工指定过：用颜色区别于派生值，否则用户看不出这行被改动过 */
.dbq-pool-gear-set {
  color: #e0c27a;
  border-color: rgba(251, 191, 36, .35);
  background: rgba(251, 191, 36, .08);
}

/* 设备编辑器：作为该行 grid 的第二行，跨满所有列 */
.dbq-pool-device-editor {
  grid-column: 1 / -1;
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
  margin-top: 6px; padding: 8px 10px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l3, #2c323b);
  background: var(--dsw-alias-bg-sunken, rgba(0, 0, 0, .18));
}
.dbq-pool-device-label {
  font-size: 11px; font-weight: 600;
  color: var(--dsw-alias-label-secondary, #9aa0a6);
}
.dbq-pool-device-input {
  flex: 1 1 180px; min-width: 140px; max-width: 260px;
  padding: 3px 7px; border-radius: 5px;
  border: 1px solid var(--dsw-alias-border-l2, #3a3f47);
  background: var(--dsw-alias-bg-base, #20242b);
  color: var(--dsw-alias-label-primary, #e8eaed);
  font-size: 11.5px; font-variant-numeric: tabular-nums;
  letter-spacing: .3px;
}
.dbq-pool-device-input:focus { outline: none; border-color: #4a9eff; }
.dbq-pool-device-note {
  flex: 1 1 100%;
  font-size: 10.5px; color: var(--dsw-alias-label-tertiary, #8b919b);
}
.dbq-pool-device-error {
  flex: 1 1 100%;
  font-size: 10.5px; color: var(--dsw-alias-state-error-primary, #ff8a80);
}

.dbq-pool-col-account { display: flex; align-items: center; gap: 6px; min-width: 0; flex-wrap: wrap; }
.dbq-pool-account-name {
  font-size: 12.5px; font-weight: 600; color: #e8eaed;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%;
}
.dbq-pool-tag {
  flex: none; padding: 1px 6px; border-radius: 4px; font-size: 10px; line-height: 14px;
  color: #9aa0a6; background: rgba(255, 255, 255, .06); border: 1px solid #333943;
}
.dbq-pool-tag-current { color: #a8c7ff; background: rgba(74, 158, 255, .16); border-color: rgba(74, 158, 255, .34); }

.dbq-pool-col-status { display: flex; align-items: center; gap: 6px; min-width: 0; }
.dbq-pool-dot { flex: none; width: 7px; height: 7px; border-radius: 999px; }
.dbq-pool-dot-ok { background: #34d399; box-shadow: 0 0 0 2px rgba(52, 211, 153, .18); }
.dbq-pool-dot-warn { background: #fbbf24; box-shadow: 0 0 0 2px rgba(251, 191, 36, .18); }
.dbq-pool-dot-err { background: #ef4444; box-shadow: 0 0 0 2px rgba(239, 68, 68, .18); }
.dbq-pool-dot-idle { background: #6b7280; }
.dbq-pool-status-text { font-size: 11.5px; color: #c6c9d0; white-space: nowrap; }
.dbq-pool-status-detail {
  font-size: 10.5px; color: #7f8590; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; min-width: 0;
}

.dbq-pool-col-cool { font-size: 11.5px; color: #9aa0a6; font-variant-numeric: tabular-nums; }

.dbq-pool-col-actions { display: flex; gap: 5px; justify-content: flex-end; flex-wrap: nowrap; }
.dbq-pool-col-actions button, .dbq-pool-actions button {
  font-size: 11px; padding: 3px 9px; border-radius: 6px; cursor: pointer; white-space: nowrap;
  border: 1px solid #3a3f47; background: #20242b; color: #e8eaed; transition: border-color .12s, background .12s;
}
.dbq-pool-col-actions button:hover:not(:disabled), .dbq-pool-actions button:hover:not(:disabled) {
  border-color: #4a9eff; background: #262c35;
}
.dbq-pool-col-actions button:disabled, .dbq-pool-actions button:disabled {
  opacity: .4; cursor: not-allowed;
}
.dbq-pool-btn-danger { color: #ff9b92 !important; border-color: #4a2b2b !important; }
.dbq-pool-btn-danger:hover:not(:disabled) { border-color: #ef4444 !important; background: rgba(239, 68, 68, .12) !important; }
.dbq-pool-btn-primary {
  color: #a8c7ff !important; border-color: rgba(74, 158, 255, .4) !important;
  background: rgba(74, 158, 255, .1) !important;
}

.dbq-pool-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.dbq-pool-error { font-size: 11.5px; color: #ff8a80; }
.dbq-pool-busy { font-size: 11px; color: #9aa0a6; }

/* 窄容器：收起冷却列与状态详情 */
@container (max-width: 620px) {
  .dbq-pool-thead, .dbq-pool-row { grid-template-columns: 22px minmax(0, 1.4fr) minmax(0, 1fr) 236px; }
  .dbq-pool-col-cool { display: none; }
  .dbq-pool-status-detail { display: none; }
}

/* ---- 忙碌遮罩（对标 workbuddy 的 BusyOverlay）-------------------- */
/* 用 DSH 主题变量，跟随亮/暗主题；变量缺失时回退到深色可读值。 */
.dbq-veil {
  position: fixed; inset: 0; z-index: 60;
  display: flex; align-items: center; justify-content: center;
  background: var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, .32));
  backdrop-filter: var(--dsw-mask-blur, blur(2px));
}
.dbq-veil-card {
  display: flex; flex-direction: column; align-items: center; gap: 8px;
  max-width: min(340px, 80vw); padding: 16px 20px;
  border: 1px solid var(--dsw-alias-border-l2, #2a2f38); border-radius: 12px;
  background: var(--dsw-alias-bg-elevated, #1b1f26);
  box-shadow: 0 12px 30px -14px rgba(0, 0, 0, .8);
}
.dbq-veil-text { font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-primary, #e8eaed); text-align: center; }
.dbq-veil-hint { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary, #9aa0a6); text-align: center; }
.dbq-veil-spinner { width: 20px; height: 20px; color: var(--dsw-alias-label-secondary, #9aa0a6); animation: dbq-veil-spin 1.5s linear infinite; }
.dbq-veil-spinner-track { opacity: .25; }
.dbq-veil-spinner-arc { stroke-dasharray: 12 150; animation: dbq-veil-dash 1.5s ease-in-out infinite; }
@keyframes dbq-veil-spin { to { transform: rotate(360deg); } }
@keyframes dbq-veil-dash {
  0% { stroke-dasharray: 1 150; stroke-dashoffset: 0; }
  50% { stroke-dasharray: 90 150; stroke-dashoffset: -35px; }
  100% { stroke-dasharray: 90 150; stroke-dashoffset: -124px; }
}
@media (prefers-reduced-motion: reduce) {
  .dbq-veil-spinner { animation: none; }
  .dbq-veil-spinner-arc { animation: none; stroke-dasharray: 18 150; stroke-dashoffset: -3; }
}

/* ---- 输入框读数 + 账号余额面板（对标 workbuddy 的 ComposerCredits）---- */
.dbq-credits { display: inline-flex; align-items: center; }
.dbq-credits-anchor { position: relative; display: inline-flex; }

/* 裸读数：可点，但没有边框/背景 —— 它是一个读数，不是按钮 */
.dbq-credits-readout {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 2px 6px; border: 0; border-radius: 5px; cursor: pointer;
  font-size: 11.5px; line-height: 16px; white-space: nowrap;
  color: var(--dsw-alias-label-secondary, #9aa0a6);
  background: transparent;
  font-variant-numeric: tabular-nums;
  transition: background .12s, color .12s;
}
.dbq-credits-readout:hover {
  color: var(--dsw-alias-label-primary, #e8eaed);
  background: var(--dsw-alias-bg-hover, rgba(255, 255, 255, .07));
}
.dbq-credits-readout[aria-expanded="true"] {
  color: var(--dsw-alias-label-primary, #e8eaed);
  background: var(--dsw-alias-bg-hover, rgba(255, 255, 255, .07));
}

/* 面板：position:fixed，坐标由 useAnchoredPosition 给 */
.dbq-credits-panel {
  position: fixed; z-index: 70; min-width: 260px; max-width: min(360px, 86vw);
  padding: 10px; border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2, #2a2f38);
  background: var(--dsw-alias-bg-elevated, #1b1f26);
  box-shadow: 0 16px 36px -16px rgba(0, 0, 0, .85);
}
.dbq-credits-panel-head {
  display: flex; align-items: center; justify-content: space-between;
  gap: 8px; margin-bottom: 8px;
}
.dbq-credits-panel-title {
  font-size: 12px; font-weight: 600;
  color: var(--dsw-alias-label-primary, #e8eaed);
}
.dbq-credits-refresh {
  font-size: 11px; padding: 2px 8px; border-radius: 5px; cursor: pointer;
  border: 1px solid var(--dsw-alias-border-l2, #3a3f47);
  background: var(--dsw-alias-bg-base, #20242b);
  color: var(--dsw-alias-label-secondary, #c6c9d0);
}
.dbq-credits-refresh:hover:not(:disabled) { border-color: #4a9eff; }
.dbq-credits-refresh:disabled { opacity: .45; cursor: not-allowed; }

.dbq-credits-empty {
  padding: 10px 4px; font-size: 11.5px;
  color: var(--dsw-alias-label-secondary, #9aa0a6); text-align: center;
}

/* 账号表格：一行一个账号，点行即切换 */
.dbq-credits-table { display: flex; flex-direction: column; gap: 2px; }
.dbq-credits-thead, .dbq-credits-row {
  display: grid; grid-template-columns: minmax(0, 1fr) 68px 48px;
  align-items: center; column-gap: 8px;
}
.dbq-credits-thead {
  padding: 2px 8px; font-size: 10.5px; font-weight: 600;
  color: var(--dsw-alias-label-tertiary, #8b919b);
  border-bottom: 1px solid var(--dsw-alias-border-l4, #262b33);
  margin-bottom: 2px;
}
.dbq-credits-thead > span:nth-child(2) { text-align: right; }
.dbq-credits-row {
  padding: 6px 8px; border: 0; border-radius: 6px; cursor: pointer;
  background: transparent; text-align: left; width: 100%;
  transition: background .12s;
}
.dbq-credits-row:hover:not(:disabled) {
  background: var(--dsw-alias-bg-hover, rgba(255, 255, 255, .06));
}
.dbq-credits-row-current {
  background: rgba(86, 134, 254, .1);
  box-shadow: inset 2px 0 0 0 #4a9eff;
  cursor: default;
}
.dbq-credits-name {
  font-size: 11.5px; color: var(--dsw-alias-label-primary, #e8eaed);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.dbq-credits-amount {
  font-size: 11.5px; text-align: right;
  color: var(--dsw-alias-label-primary, #e8eaed);
  font-variant-numeric: tabular-nums;
}
.dbq-credits-state {
  font-size: 10px; text-align: right;
  color: var(--dsw-alias-label-tertiary, #8b919b);
}
.dbq-credits-error {
  margin-top: 6px; font-size: 11px;
  color: var(--dsw-alias-state-error-primary, #ff8a80);
}
`