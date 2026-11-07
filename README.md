# dsh-restart-desktop

在插件页 **「添加插件 ▾」** 菜单里加一行「重启 DSH 桌面端」：
先弹确认框，选「重启」后完全关闭程序（等价右上角关闭键的效果），再由独立重启器自动拉起。

---

## 一、文件结构

```
dsh-restart-desktop/
├── package.json             依赖清单 + dsh.bundle.patch + dsh.client 两端声明
├── cordis.patch.yml         Bundle 挂载声明（插入一条 Loader 行）
├── icon.svg                 插件图标（插件页显示）
├── locale/
│   ├── zh.json              meta.title / meta.description
│   └── en.json              同上（英文）
│
├── index.js                 ★ 宿主半端：两条 HTTP 路由 + 拉起重启器
├── lib/
│   ├── proc.js              运行时推导进程身份（exe / 主进程 PID / 是否桌面版）
│   └── stage.js             脚本暂存：复制到 $DSH_HOME，避免插件目录变动失效
│
├── client.js                ★ 浏览器半端：菜单行 + 确认弹窗
└── scripts/
    ├── launch-restarter.ps1 用 WMI 创建一个「逃出进程树」的重启器
    └── restart.ps1          等待 → 杀主进程 → 确认退出 → WMI 拉起新实例
```

安装方式是 `link:` 软链，改完 `client.js` 刷新页面即可；改 `index.js` 需重载插件。

---

## 二、两端各做什么

DSH 插件是「宿主半端 + 浏览器半端」两半：

| 半端 | 文件 | 职责 |
|---|---|---|
| 宿主（Node，跑在 DSH 的 Host 子进程里） | `index.js` | 真正的重启动作：识别进程、注册 HTTP 路由、调 PowerShell |
| 浏览器（挂在 Web UI） | `client.js` | 只做界面：菜单行、确认弹窗、倒计时 |

浏览器半端**不能直接杀进程**，所以它只发 HTTP 请求，由宿主半端执行。

---

## 三、完整工作流程

```
① 用户点「插件」页 →「添加插件 ▾」→「重启 DSH 桌面端」
        │
        │  client.js：菜单行 RestartMenuItem
        │  先把弹窗状态置为 open，再调 onDismiss() 关掉宿主菜单
        ▼
② 确认弹窗出现（挂在 shell.overlay，独立于菜单）
        │  文案：是否重启 DSH 桌面端？
        │  [取消]  [重启]
        ▼
③ 用户点「重启」
        │  POST /api/dsh-restart-desktop/restart
        ▼
④ 宿主 index.js 收到请求
        │  · appInfo() 拿到 exe 路径、主进程 PID（= process.ppid）、宿主 PID
        │  · 校验是桌面版 + Windows
        │  · 调 launch-restarter.ps1
        ▼
⑤ launch-restarter.ps1
        │  用 Invoke-CimMethod Win32_Process Create
        │  → 新进程挂在 WmiPrvSE.exe 下，逃出 Chromium 的 job object
        │  返回 restart.ps1 的 PID
        ▼
⑥ 宿主立刻返回 { ok, restarterPid, delayMs: 2500 }
        │  弹窗进入倒计时「2.5 秒后重启…」
        ▼
⑦ restart.ps1（独立进程，此时宿主已不再依赖它）
        │  等 2500ms（让 HTTP 响应和倒计时先落地）
        │  校验 PID 对得上、进程名匹配（防止 PID 复用误杀）
        │  taskkill /PID <主进程> /F      ← 只杀主进程，不带 /T
        │  轮询等主进程消失（最多 15s）
        │  等宿主 PID 消失，残留才 taskkill /T /F
        │  Invoke-CimMethod Win32_Process Create 拉起 exe  ← 关键：不继承控制台
        │  写日志 done
        ▼
⑧ DSH 重新启动，插件重新加载
```

---

## 四、三个关键技术点（都是踩过坑才定下来的）

### 1. 为什么不能直接在插件里 `app.relaunch()`

插件跑在 **Host 子进程**里，拿不到 Electron 主进程的 `app` 对象。
而且桌面版把「关窗口」当作「隐藏到托盘」，`before-quit` 在有任务时还会弹确认框 ——
没有一条「礼貌退出」的程序入口，只能结束主进程。

### 2. 为什么重启器必须用 WMI 创建

Chromium 主进程带 **job object（kill-on-close）**：
主进程一死，它 spawn 的 Host 和普通子进程会被一起干掉。
所以重启器不能是普通子进程 —— 用 `Win32_Process.Create` 创建后，
父进程变成 `WmiPrvSE.exe`，既不在 job 里，也不会被父链带走。

> 实测证据：重启后新主进程的 `ParentProcessId` → `WmiPrvSE`。

### 3. 为什么拉起新实例也必须用 WMI（本次修掉的 bug）

第一版用 `Start-Process` 拉起 App，App 会**继承重启器的控制台**。
后果：那个黑窗口一旦被关掉，Windows 向它发 `CTRL_CLOSE_EVENT`，
**DSH 跟着退出，且没有任何报错** —— 表现为「关掉黑窗，程序也没了，还不会自动重启」。

改用 `Win32_Process.Create` 后，新进程由 `WmiPrvSE` 托起、不共享控制台，问题消失。

### 4. 主进程那一步为什么不能带 `/T`

`taskkill /T` 会顺着进程树往上/往下扫，
如果重启器当时还在树里，就会把自己也带走，于是「关了没人负责开」。

---

## 五、定位路径：为什么插件可以随便移动

全部运行时推导，没有写死盘符或插件路径：

| 需要的东西 | 怎么拿 |
|---|---|
| 桌面版 exe | `process.execPath` |
| 主进程 PID | `process.ppid` |
| 是否桌面版 | `process.versions.electron` 是否存在 |
| 插件自身脚本位置 | `import.meta.url` 相对定位 |
| 工作目录 `$DSH_HOME` | 环境变量 → 退回 `~/.dsh` |
| 执行用的脚本副本 | 启动时复制到 `$DSH_HOME/dsh-restart-desktop/scripts/` |

所以插件目录搬家、升级、重新 link 都不影响；
重启器只认 `$DSH_HOME` 下的稳定副本，不依赖插件落点。

---

## 六、产物位置

| 内容 | 路径 |
|---|---|
| 插件源码 | 本目录 |
| 暂存脚本 | `%USERPROFILE%\.dsh\dsh-restart-desktop\scripts\` |
| 运行日志 | `%USERPROFILE%\.dsh\dsh-restart-desktop\restart.log` |
| 状态记录 | `%USERPROFILE%\.dsh\dsh-restart-desktop\state.json` |

日志同时记录宿主侧（`[ISO] ...`）与脚本侧（`[yyyy-MM-dd HH:mm:ss] ...`），
排查时看最后几行即可判断走到哪一步。

---

## 七、界面样式对齐

菜单行按官方 `MenuItemButton` 的实际规格复刻（从 `dsh-web-frontend`
与 `plugin-manager` 的 CSS 取得）：

- 行：`flex` / `height 72px` / `padding 6px 12px` / `gap 10px` / `radius var(--dsw-radius-md)`
- 图标：`12×12` / `flex:none` / `currentColor`
- 标题：13px；描述：12px / 18px 行高 / 两行截断
- 悬停：`var(--dsw-alias-interactive-bg-hover)`，仅 `hover:hover` 指针下生效

实测行尺寸与官方两项完全一致（391×90），可访问名同样是「标题 + 描述」。

---

## 八、验证记录

| 项 | 结果 |
|---|---|
| 菜单行渲染与尺寸 | ✅ 与官方两项一致 |
| 点开后确认弹窗 | ✅ 正常显示 |
| 取消 | ✅ 关闭弹窗 |
| 确认重启 | ✅ 主进程被结束、自动拉起新实例 |
| 黑窗口残留 | ✅ 修复后不再出现 |
| 新实例父进程 | ✅ `WmiPrvSE`（已脱离 job object） |

已知限制：仅 Windows 桌面版可用；源码模式跑 `dsh web` 时会提示不支持。
