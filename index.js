/**
 * dsh-restart-desktop -- 宿主半端
 * ============================================================================
 * 提供两条 HTTP 路由给界面半端：
 *   GET  /status   当前进程身份 + 是否支持重启 + 上次动作
 *   POST /restart  排程「完全关闭 + 自动重启」
 *
 * 桌面版界面走 Electron 自定义协议，HTTP 路由必须注册在 ctx.connection.fetch；
 * webServer 那条只在源码模式有效，两条都挂，前端自己探测。
 *
 * 不 inject 任何服务：缺服务时降级，避免整条插件不激活。
 * ============================================================================
 */
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { appInfo } from './lib/proc.js';
import { logFile, stageScripts, workDir } from './lib/stage.js';

export const name = 'dsh-restart-desktop';
export const inject = [];

const API = '/api/dsh-restart-desktop';
const LEGACY = '/dsh-restart-desktop/api';
const DEFAULT_DELAY_MS = 2500;

/** cordis 里未 inject 的属性访问会抛错，必须与 ctx.get 分开 try */
function svc(ctx, key) {
  if (ctx === undefined || ctx === null) return undefined;
  try {
    const direct = ctx[key];
    if (direct !== undefined && direct !== null) return direct;
  } catch {
    // 未 inject：继续走 get
  }
  try {
    return ctx.get?.(key) ?? undefined;
  } catch {
    return undefined;
  }
}

function log(line) {
  try {
    appendFileSync(logFile(), `[${new Date().toISOString()}] ${line}\n`, 'utf8');
  } catch {
    // 磁盘不可写时不影响动作
  }
}

function readState() {
  try {
    const value = JSON.parse(readFileSync(join(workDir(), 'state.json'), 'utf8'));
    return value !== null && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

function writeState(next) {
  try {
    writeFileSync(join(workDir(), 'state.json'), JSON.stringify(next, null, 2), 'utf8');
  } catch {
    // 忽略
  }
}

/** 跑一段 PowerShell 并收集 stdout（隐藏窗口，带超时） */
function runPowerShell(args, timeoutMs = 25000) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let child;
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      resolve({ code: -1, out: '', err: String(error?.message ?? error) });
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // 忽略
      }
      resolve({ code: -1, out, err: err || 'timeout' });
    }, timeoutMs);
    child.stdout?.on('data', (chunk) => { out += String(chunk); });
    child.stderr?.on('data', (chunk) => { err += String(chunk); });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: -1, out, err: String(error?.message ?? error) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, out, err });
    });
  });
}

export function apply(ctx) {
  const info = appInfo();
  const scripts = stageScripts();
  let restartState = { phase: 'idle', at: 0, restarterPid: null, delayMs: DEFAULT_DELAY_MS, error: null };

  log(`加载：${info.note}；脚本目录 ${scripts}`);

  function record(kind, ok, note) {
    const state = readState();
    const at = new Date().toISOString();
    state.lastAction = { at, kind, ok, note: String(note ?? '').slice(0, 300) };
    writeState(state);
    log(`${kind} ${ok ? 'OK' : 'FAIL'} ${note ?? ''}`);
  }

  async function startRestart(body) {
    if (restartState.phase === 'scheduled' || restartState.phase === 'running') {
      return { status: 409, body: { ok: false, error: '已经在重启流程里了' } };
    }
    if (!info.restartSupported) {
      return { status: 409, body: { ok: false, error: info.note } };
    }
    const delayMs = Number.isFinite(Number(body?.delayMs))
      ? Math.min(15000, Math.max(1200, Math.round(Number(body.delayMs))))
      : DEFAULT_DELAY_MS;

    restartState = { phase: 'running', at: Date.now(), restarterPid: null, delayMs, error: null };
    log(`重启请求：主进程 ${info.appPid} / 宿主 ${info.hostPid} / 延迟 ${delayMs}ms`);

    const result = await runPowerShell([
      '-File', join(scripts, 'launch-restarter.ps1'),
      '-AppPid', String(info.appPid),
      '-HostPid', String(info.hostPid),
      '-Exe', info.exe,
      '-Script', join(scripts, 'restart.ps1'),
      '-Log', logFile(),
      '-DelayMs', String(delayMs),
    ]);

    const match = /PID\s+(\d+)/.exec(result.out || '');
    if (result.code === 0 && match !== null) {
      const restarterPid = Number(match[1]);
      restartState = { phase: 'scheduled', at: Date.now(), restarterPid, delayMs, error: null };
      record('restart', true, `已排程：${delayMs}ms 后结束主进程 ${info.appPid} 并重新启动（重启器 ${restarterPid}）`);
      return { status: 200, body: { ok: true, restarterPid, delayMs, appPid: info.appPid, exe: info.exe } };
    }

    const error = (result.err || result.out || `exit ${result.code}`).trim().slice(0, 400);
    restartState = { phase: 'failed', at: Date.now(), restarterPid: null, delayMs, error };
    record('restart', false, `拉起重启器失败：${error}`);
    return { status: 500, body: { ok: false, error } };
  }

  const routes = {
    '/ping': {
      methods: ['GET'],
      handler: async () => ({ status: 200, body: { ok: true, plugin: name, version: '1.0.0' } }),
    },
    '/status': {
      methods: ['GET'],
      handler: async () => ({
        status: 200,
        body: {
          ok: true,
          app: info,
          restart: restartState,
          lastAction: readState().lastAction ?? null,
          log: logFile(),
        },
      }),
    },
    '/restart': {
      methods: ['POST'],
      handler: async (_query, body) => startRestart(body ?? {}),
    },
  };

  async function handle(method, path, body) {
    const route = routes[path];
    if (route === undefined) return { status: 404, body: { ok: false, error: `没有这个接口：${method} ${path}` } };
    if (!route.methods.includes(method)) return { status: 405, body: { ok: false, error: `${path} 不支持 ${method}` } };
    return route.handler(undefined, body);
  }

  const json = (value, status = 200) => new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

  // 桌面版走这条（必须挂在 /api 下，带鉴权）
  ctx.inject(['connection'], (c) => {
    const fetchHost = c.connection?.fetch;
    if (fetchHost?.register === undefined) {
      log('connection 没有 fetch 路由能力，跳过桌面通道');
      return;
    }
    const disposers = [];
    for (const [path, route] of Object.entries(routes)) {
      try {
        disposers.push(fetchHost.register({
          path: `${API}${path}`,
          methods: route.methods,
          requestBody: 'buffered',
          fetch: async (request) => {
            try {
              const isPost = request.method !== 'GET' && request.method !== 'HEAD';
              let body;
              if (isPost) {
                try {
                  body = await request.json();
                } catch {
                  body = {};
                }
              }
              const r = await handle(request.method, path, body ?? {});
              return json(r.body, r.status);
            } catch (error) {
              log(`fetch 路由 ${path} 异常：${error?.message ?? error}`);
              return json({ ok: false, error: String(error?.message ?? error).slice(0, 300) }, 500);
            }
          },
        }));
      } catch (error) {
        log(`注册 fetch 路由 ${path} 失败：${error?.message ?? error}`);
      }
    }
    ctx.effect(() => () => {
      for (const dispose of disposers) {
        try {
          dispose?.();
        } catch {
          // 忽略
        }
      }
    });
    log(`connection.fetch 已挂载 ${API}/*（${disposers.length} 条）`);
  });

  // 源码模式 / 老宿主走这条
  ctx.inject(['webServer', 'connection'], (c) => {
    if (!c.webServer?.register || typeof c.connection?.admit !== 'function') return;
    const dispose = c.webServer.register({
      kind: 'prefix',
      path: LEGACY,
      handler: async (req, res) => {
        // Match the shared API's trust and principal checks before reading the body.
        const admission = c.connection.admit(req);
        if (admission.peer?.principal.kind !== 'owner') {
          res.writeHead(admission.rejection ?? 403, { 'cache-control': 'no-store' });
          res.end();
          return;
        }
        const url = new URL(req.url || '/', 'http://localhost');
        const path = url.pathname.startsWith(LEGACY) ? url.pathname.slice(LEGACY.length) || '/' : url.pathname;
        const method = (req.method || 'GET').toUpperCase();
        let body;
        if (method !== 'GET' && method !== 'HEAD') {
          body = await new Promise((resolve) => {
            let size = 0;
            const chunks = [];
            req.on('data', (chunk) => {
              size += chunk.length;
              if (size > 64 * 1024) {
                resolve({});
                req.destroy();
                return;
              }
              chunks.push(chunk);
            });
            req.on('end', () => {
              const text = Buffer.concat(chunks).toString('utf8');
              try {
                resolve(text ? JSON.parse(text) : {});
              } catch {
                resolve({});
              }
            });
            req.on('error', () => resolve({}));
          });
        }
        try {
          const r = await handle(method, path, body ?? {});
          res.statusCode = r.status;
          res.setHeader('content-type', 'application/json; charset=utf-8');
          res.setHeader('cache-control', 'no-store');
          res.end(JSON.stringify(r.body));
        } catch (error) {
          res.statusCode = 500;
          res.end(JSON.stringify({ ok: false, error: String(error?.message ?? error).slice(0, 300) }));
        }
      },
    });
    ctx.effect(() => () => {
      try {
        dispose?.();
      } catch {
        // 忽略
      }
    });
    log(`webServer 前缀已挂载 ${LEGACY}`);
  });
}
