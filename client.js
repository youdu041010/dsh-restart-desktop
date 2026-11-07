/**
 * dsh-restart-desktop -- 浏览器半端
 * ============================================================================
 * 两处注册，缺一不可：
 *   1. plugins.add.actions —— 菜单行本身。点击后先关闭宿主的「添加插件」菜单。
 *   2. shell.overlay       —— 确认弹窗的宿主。必须独立于菜单注册：
 *      宿主用 open 状态整体挂载菜单，onDismiss() 会让菜单连同菜单行一起卸载，
 *      若弹窗挂在菜单行组件内部，点击瞬间就会被一起卸载掉，弹窗永远不出现。
 *
 * 样式对齐官方 MenuItemButton（取自 dsh-web-frontend 与 plugin-manager 实际 CSS）：
 *   item   flex / min-height 34px / padding 6px 8px / radius var(--dsw-radius-md)
 *          font-size 13px / line-height 20px
 *   插件页覆盖 [role=menuitem]：gap 10px / height 72px / padding 6px 12px
 *   icon   12x12 inline-flex flex:none
 *   描述   12px / 18px 行高 / 两行截断
 *   悬停   var(--dsw-alias-interactive-bg-hover)，仅 hover 指针
 * ============================================================================
 */
window.__ModuleLoader__.load({
  id: 'dsh-restart-desktop',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const CANDIDATES = ['/api/dsh-restart-desktop', '/dsh-restart-desktop/api'];
    let BASE = null;

    const resolveBase = async () => {
      if (BASE !== null) return BASE;
      for (const candidate of CANDIDATES) {
        try {
          const response = await fetch(`${candidate}/ping`, {
            credentials: 'same-origin',
            signal: AbortSignal.timeout(2500),
          });
          if (response.ok) {
            BASE = candidate;
            return candidate;
          }
        } catch {
          // 试下一条
        }
      }
      BASE = CANDIDATES[0];
      return BASE;
    };

    const asJson = async (response) => {
      const text = await response.text().catch(() => '');
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        // 不是 JSON
      }
      if (!response.ok) {
        const detail = data?.error || data?.message || text.slice(0, 160) || response.statusText;
        throw new Error(`HTTP ${response.status}${detail ? '：' + detail : ''}`);
      }
      return data;
    };

    const jpost = async (path, body) => {
      const base = await resolveBase();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        const response = await fetch(base + path, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body || {}),
          signal: controller.signal,
        });
        return await asJson(response);
      } catch (error) {
        if (error?.name === 'AbortError') throw new Error('请求超时 —— 插件后端没有响应');
        if (error instanceof TypeError) throw new Error(`找不到插件后端（${base}）`);
        throw error;
      } finally {
        clearTimeout(timer);
      }
    };

    // ---- 弹窗状态：菜单行与弹窗宿主分处两个 slot，用模块级 store 连接 ----
    const listeners = new Set();
    let state = { open: false, busy: false, error: null, countdown: null };
    let countdownTimer = null;

    const emit = () => {
      for (const listener of listeners) listener();
    };

    const setState = (patch) => {
      state = { ...state, ...patch };
      emit();
    };

    const subscribe = (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };

    const getState = () => state;

    const stopCountdown = () => {
      if (countdownTimer !== null) {
        clearTimeout(countdownTimer);
        countdownTimer = null;
      }
    };

    const closeDialog = () => {
      stopCountdown();
      setState({ open: false, busy: false, error: null, countdown: null });
    };

    const openDialog = () => {
      stopCountdown();
      setState({ open: true, busy: false, error: null, countdown: null });
    };

    const runRestart = async () => {
      if (state.busy) return;
      setState({ busy: true, error: null, countdown: null });
      try {
        const result = await jpost('/restart', {});
        const delayMs = Number(result?.delayMs || 2500);
        const until = Date.now() + delayMs;
        const tick = () => {
          if (!state.open) return;
          const left = Math.max(0, (until - Date.now()) / 1000);
          setState({ countdown: left });
          if (left > 0) countdownTimer = setTimeout(tick, 100);
        };
        setState({ countdown: delayMs / 1000 });
        tick();
      } catch (caught) {
        setState({ busy: false, countdown: null, error: String(caught?.message ?? caught) });
      }
    };

    const CSS = `
/* ---- 菜单行：与官方 MenuItemButton 同规格 ---- */
.dshrd-item{display:flex;align-items:center;gap:10px;width:100%;box-sizing:border-box;
  min-height:34px;height:72px;padding:6px 12px;border:none;border-radius:var(--dsw-radius-md);
  background:transparent;cursor:pointer;font:inherit;font-size:13px;line-height:20px;
  color:var(--dsw-alias-label-primary);text-align:left;}
@media (hover:hover){.dshrd-item:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
.dshrd-item:focus-visible{background:var(--dsw-alias-interactive-bg-hover);outline:none}
.dshrd-item:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}
.dshrd-icon{display:inline-flex;align-items:center;justify-content:center;
  width:12px;height:12px;flex:none;color:var(--dsw-alias-label-secondary);}
.dshrd-text{display:flex;flex-direction:column;gap:2px;flex:1;min-width:0;
  white-space:normal;overflow:hidden;}
.dshrd-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.dshrd-desc{font-size:12px;line-height:18px;max-height:36px;overflow:hidden;
  color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere;
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;}

/* ---- 确认弹窗（挂在 shell.overlay，需自行接管指针事件） ---- */
.dshrd-overlay{position:fixed;inset:0;z-index:1200;display:flex;align-items:center;
  justify-content:center;padding:24px;pointer-events:auto;
  background:color-mix(in srgb, var(--dsw-alias-bg-base,#000) 55%, transparent);}
.dshrd-dialog{width:min(420px,100%);box-sizing:border-box;display:flex;flex-direction:column;
  gap:14px;padding:20px;border-radius:var(--dsw-radius-xl);
  border:.5px solid var(--dsw-alias-border-l3);
  background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);
  box-shadow:var(--dsw-elevation-prominent);}
.dshrd-dialog-title{margin:0;font-size:15px;font-weight:600;line-height:22px;}
.dshrd-dialog-text{margin:0;font-size:13px;line-height:20px;
  color:var(--dsw-alias-label-secondary);}
.dshrd-dialog-list{margin:0;padding-left:18px;font-size:12.5px;line-height:19px;
  color:var(--dsw-alias-label-secondary);}
.dshrd-error{margin:0;font-size:12px;line-height:18px;overflow-wrap:anywhere;
  color:var(--dsw-alias-state-error-primary);}
.dshrd-bar{display:flex;justify-content:flex-end;gap:8px;margin-top:2px;}
.dshrd-btn{height:32px;padding:0 14px;border-radius:var(--dsw-radius-md);cursor:pointer;
  font:inherit;font-size:13px;line-height:20px;
  border:.5px solid var(--dsw-alias-border-l4);
  background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);}
@media (hover:hover){.dshrd-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
.dshrd-btn:disabled{opacity:.5;cursor:default;}
.dshrd-btn[data-primary]{border-color:transparent;color:#fff;
  background:var(--dsw-alias-state-error-primary);}
@media (hover:hover){.dshrd-btn[data-primary]:hover:not(:disabled){filter:brightness(1.06);}}
.dshrd-count{font-variant-numeric:tabular-nums;}
`;

    function RestartIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', width: 12, height: 12, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.6,
        strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', focusable: 'false',
      },
        h('path', { d: 'M13.4 8A5.4 5.4 0 1 1 11.8 4.2' }),
        h('path', { d: 'M13.4 2.6V5.7h-3.1' }));
    }

    /** 菜单行：点击后关闭宿主菜单，把弹窗状态交给 overlay 宿主 */
    function RestartMenuItem({ onDismiss }) {
      return h('button', {
        type: 'button',
        role: 'menuitem',
        className: 'dshrd-item',
        onClick: () => {
          openDialog();
          try { onDismiss?.(); } catch { /* 忽略 */ }
        },
      },
        h('span', { className: 'dshrd-icon', 'aria-hidden': 'true' }, h(RestartIcon)),
        h('span', { className: 'dshrd-text' },
          h('span', { className: 'dshrd-title' }, '重启 DSH 桌面端'),
          h('span', { className: 'dshrd-desc' }, '完全关闭程序，然后自动重新打开。')));
    }

    /** 弹窗宿主：独立于菜单，菜单卸载不影响它 */
    function RestartDialogHost() {
      const snapshot = React.useSyncExternalStore(subscribe, getState, getState);

      React.useEffect(() => {
        if (!snapshot.open) return undefined;
        const onKey = (event) => {
          if (event.key === 'Escape' && !snapshot.busy) closeDialog();
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
      }, [snapshot.open, snapshot.busy]);

      if (!snapshot.open) return null;

      const locked = snapshot.busy || snapshot.countdown !== null;

      return h('div', {
        className: 'dshrd-overlay',
        onMouseDown: (event) => {
          if (event.target === event.currentTarget && !locked) closeDialog();
        },
      }, h('div', {
        className: 'dshrd-dialog',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'dshrd-dialog-title',
      },
        h('h2', { className: 'dshrd-dialog-title', id: 'dshrd-dialog-title' }, '是否重启 DSH 桌面端？'),
        h('p', { className: 'dshrd-dialog-text' }, '重启会把当前程序完全关闭，然后自动重新打开。'),
        h('ul', { className: 'dshrd-dialog-list' },
          h('li', {}, '窗口会消失几秒后自动回来'),
          h('li', {}, '正在进行的对话与任务会被中断'),
          h('li', {}, '若 30 秒内没有自动打开，请手动双击桌面图标')),
        snapshot.error !== null ? h('p', { className: 'dshrd-error' }, snapshot.error) : null,
        h('div', { className: 'dshrd-bar' },
          h('button', {
            type: 'button',
            className: 'dshrd-btn',
            disabled: snapshot.busy,
            onClick: closeDialog,
          }, '取消'),
          h('button', {
            type: 'button',
            className: 'dshrd-btn',
            'data-primary': '',
            disabled: snapshot.busy,
            onClick: () => { void runRestart(); },
          }, snapshot.countdown !== null
            ? h('span', { className: 'dshrd-count' }, `${snapshot.countdown.toFixed(1)} 秒后重启…`)
            : snapshot.busy ? '正在排程…' : '重启'))));
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const style = document.createElement('style');
        style.textContent = CSS;
        document.head.appendChild(style);
        ctx.effect(() => () => style.remove(), 'dsh-restart-desktop: 样式');

        const slots = (typeof ctx.get === 'function' ? ctx.get('slots') : undefined) || ctx.slots;
        if (slots?.inject === undefined || slots?.register === undefined) return;

        ctx.effect(() => slots.inject('plugins.add.actions', () => slots.register({
          name: 'plugins.add.actions',
          id: 'restart-desktop',
          order: 10,
        }, RestartMenuItem)), 'dsh-restart-desktop: 菜单行');

        ctx.effect(() => slots.inject('shell.overlay', () => slots.register({
          name: 'shell.overlay',
          id: 'restart-desktop.dialog',
          order: 80,
        }, RestartDialogHost)), 'dsh-restart-desktop: 确认弹窗');
      },
    };
  },
});
