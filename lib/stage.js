/**
 * 脚本暂存 —— 避免插件目录位置变化导致失效。
 *
 * 做法：脚本源文件用 import.meta.url 相对定位（跟着插件走），
 * 运行时把它们复制到 $DSH_HOME/dsh-restart-desktop/scripts/，
 * 再从那个稳定位置执行。这样：
 *   · 插件目录被移动/升级 → 下次加载重新复制，照样工作
 *   · 重启器是 WMI 拉起的独立进程，只认暂存目录，不依赖插件落点
 *
 * $DSH_HOME 也是运行时推导（环境变量 → 桌面版默认位置），不写死盘符。
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url));
const SOURCE_DIR = join(PLUGIN_DIR, '..', 'scripts');

/** DSH 家目录：优先环境变量，退回桌面版的默认位置 */
export function dshHome() {
  const fromEnv = process.env.DSH_HOME;
  if (typeof fromEnv === 'string' && fromEnv.trim().length > 0) return fromEnv.trim();
  return join(homedir(), '.dsh');
}

/** 插件自己的稳定工作目录（日志、暂存脚本都在这，插件升级不会丢） */
export function workDir() {
  const dir = join(dshHome(), 'dsh-restart-desktop');
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function logFile() {
  return join(workDir(), 'restart.log');
}

/**
 * 把 scripts/ 下的脚本同步到稳定目录，返回该目录。
 * 内容不同的才重写，避免每次加载都碰盘。
 */
export function stageScripts() {
  const target = join(workDir(), 'scripts');
  mkdirSync(target, { recursive: true });
  let names = [];
  try {
    names = readdirSync(SOURCE_DIR).filter((name) => name.endsWith('.ps1'));
  } catch {
    return target;
  }
  for (const name of names) {
    const from = join(SOURCE_DIR, name);
    const to = join(target, name);
    try {
      const shouldCopy = !existsSync(to) || readFileSync(from).length !== readFileSync(to).length
        || !readFileSync(from).equals(readFileSync(to));
      if (shouldCopy) copyFileSync(from, to);
    } catch {
      // 单个脚本失败不阻断其余脚本
    }
  }
  return target;
}
