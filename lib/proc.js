/**
 * 运行环境识别 —— 全部从 process 自身推导，不写死任何路径。
 *
 * 事实（桌面版实测）：
 *   · 插件跑在 Host 子进程里，Host 由 Electron 主进程 spawn
 *     → process.ppid 就是 Electron 主进程 PID，process.execPath 就是桌面版 exe
 *   · 因此路径信息是"运行时问出来的"，插件目录搬到哪都不影响
 */
import { basename } from 'node:path';

/** 当前进程在桌面版里的身份；不是桌面宿主时 desktop 为 false */
export function appInfo() {
  const exe = process.execPath ?? '';
  const base = basename(exe);
  // Electron 以 ELECTRON_RUN_AS_NODE=1 启动 Host 子进程，此时 versions.electron 仍有值
  const electron = process.versions?.electron ?? null;
  const desktop = Boolean(electron);
  return {
    platform: process.platform,
    exe,
    exeName: base,
    appPid: process.ppid,
    hostPid: process.pid,
    electron,
    desktop,
    // 只有「桌面宿主 + Windows」才走结束进程再拉起的路
    restartSupported: desktop && process.platform === 'win32' && base.length > 0,
    note: desktop
      ? `${base} · 主进程 ${process.ppid} · 宿主 ${process.pid}`
      : `当前不是桌面宿主（${base}），重启不可用`,
  };
}
