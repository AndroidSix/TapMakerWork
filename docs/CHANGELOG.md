# Change log

<a id="release-0.1.13"></a>

## 2026-12-30 — TapMakerWork 0.1.13

### 新增
- 「启动」「刷新」保留在主工具栏的项目账号与控制台之间，移除无效的 FPS 调整和重复菜单入口。
- 修复窄窗口中预览坞超出工作区、授权按钮折行和账号列表对齐问题；更新 Electron、React、图片处理及构建依赖。
- 新增纯色石墨灰与银白外观；默认跟随系统，可在「设置 → 系统 → 外观」中手动切换，选择会保留。
- AI 文件通道和本机 HTTP 支持本地图片压缩，只处理当前项目 `assets/` 内的图片，可查询结果并在 IDE 中还原原图。
- 「设置 → 本地预览节能」默认开启：本 IDE 启动的单机预览在后台且系统长时间无输入时，经提醒后使用 Maker 正常停止。
- 「设置 → Maker MCP 版本」可自动更新稳定版。正在运行预览时推迟，保留 Beta 或固定版本选择。

### 性能
- Runtime 日志改为倒序读取末尾；预览启动或刷新后复用现有状态轮询，不再排队重复请求。

<a id="release-0.1.12"></a>

## 2026-12-02 — TapMakerWork 0.1.12

### 修复
- 主界面渲染进程退出后自动重载一次；短时间内反复退出时给出提示，不再一直停留在黑窗。

### 性能
- Runtime 实时预览和 Agent 截图直接传输 PNG 二进制；画面未变化时只返回帧编号。
- 限制主进程截图缓存，及时释放不再显示的帧，并在窗口不可见时暂停自动截图。

<a id="release-0.1.11"></a>

## TapMakerWork 0.1.11

### 修复
- 编辑桥定位项目订阅的 Lua Update 回调，支持直接读取 TimeStep；失败原因写入 Runtime 日志，停止或过期的会话不再误报为在线。
- 本地预览按目录名和发布标题优先识别游戏窗口；连接前不裁切横屏画面，连接后根据真实视口适配，横屏双视图上下排列。
- macOS 录屏只在用户主动申请时触发系统请求；重新聚焦后刷新授权状态，重置失败会提示，不再误报成功。

### 性能
- Rust 加速 macOS Runtime 临时目录筛选，并移除一轮无效枚举；未携带匹配架构的原生模块时沿用 Node 实现。
- Lua UI 索引在一次扫描内复用源码和解析结果；未变化的 Runtime 快照复用解析结果，发送命令不再加载快照。
- 本地图片压缩复用已读输入，保持原有编码、压缩判定和备份内容。

### 安装
- macOS 请下载对应架构的 .pkg，安装包未公证，按 [macOS 安装说明](../README.md#macos-install) 操作；更新后系统可能要求重新授权。

<a id="release-0.1.10"></a>

## 2026-11-18 — TapMakerWork 0.1.10

### 修复
- **回退 0.1.9 的 ad-hoc 补签**：0.1.9 引入的 `scripts/after-pack.cjs` 用 ad-hoc 签名，而 ad-hoc 的 designated requirement 绑定 `cdhash`，每次重新打包都会变。结果是系统设置里的录屏开关一直是打开的，TCC 却持续报 `Failed to match existing code requirement`，界面只能提示「未允许录屏」——这正是用户遇到的回归。
- 现已回到 0.1.7/0.1.8 的完全未签名状态（`CSC_IDENTITY_AUTO_DISCOVERY=false`，产物 `Identifier=Electron`）。此时 macOS 按**安装路径**识别应用（实测 TCC `subject=/Applications/TapMakerWork.app/...`），覆盖升级到同一路径时授权得以保留，实测 `Failed to match` 出现 0 次。
- 新增「重置授权」入口（设置页、授权向导、Runtime 镜像画布）：调用 `tccutil reset ScreenCapture com.androidsup.tapmakerwork` 清掉匹配不上的旧记录，让系统重新询问一次。这是旧记录已经失效时的唯一解法。
- 修正误导文案：原来一律显示「macOS 未允许录屏」，即使开关已经打开。现在区分「确实未授权」与「授权记录停在旧版本上」两种情况，并直接给出重置指引。
- 权限卡片与授权向导的「开发模式」提示改为按 `packaged` 判断；正式未签名包不再被误报为开发模式，而是提示「按安装位置记录授权，挪动 App 位置后需重新授权」。

### 打包与发布
- 版本号同步至 **0.1.10**。

<a id="release-0.1.9"></a>

## 2026-11-13 — TapMakerWork 0.1.9

### 修复
- **macOS 录屏授权反复弹窗（真正的根因）**：0.1.8 的 `.app` 没有代码签名。`dist:mac` 里的 `CSC_IDENTITY_AUTO_DISCOVERY=false` 让 electron-builder 完全跳过签名，产出的包只有 Electron 二进制自带的链接器签名（`Identifier=Electron`），`Contents/_CodeSignature/CodeResources` 缺失，`codesign --verify` 直接失败。macOS 的 TCC 靠代码签名把录屏授权绑定到 app 身份，签名无效时系统无法复用已记录的授权 —— 所以就算在系统设置里允许了，每次抓屏仍会重新弹框。0.1.8 里加的门禁只能拦住「未授权」，拦不住「授权了但签名对不上」。
- 新增 `scripts/after-pack.cjs`：打包后自动补做签名（默认 ad-hoc，可通过 `TAPMAKERWORK_CODESIGN_IDENTITY` 指定真实证书），并立即用 `codesign --verify --strict` 校验，不通过就让构建失败，避免再发出带缺陷的安装包。
- 主进程新增安装包签名自检：签名无效时抓屏直接返回 `app_signature_invalid`，不再调用 `getSources()` 去触发系统框；权限状态新增 `signatureValid` 字段。
- 设置页「系统授权」卡片与授权向导改为明确提示「安装包签名无效」，不再把它显示成未授权。

### 打包与发布
- 版本号同步至 **0.1.9**（GitHub Release 标签 **`v0.1.9`**）。

<a id="release-0.1.8"></a>

## 2026-11-12 — TapMakerWork 0.1.8

### 修复
- **macOS 录屏授权框不再反复弹出**：系统 TCC 授权框由 `desktopCapturer.getSources()` 触发，此前 Runtime 画布（500ms / 1.5s）、预览面板（1s）、Agent 帧上传（10s）三个后台轮询都在无条件枚举窗口，用户点「拒绝」后下一轮又把系统框顶出来。现在主进程在未授权时直接返回 `screen_recording_permission_required`、不再调用窗口枚举，三个轮询在未授权时完全停摆；只有用户主动点「刷新画面」「选择窗口」「打开系统录屏设置」才允许触发一次系统框。
- **授权状态即时生效**：新增 `useScreenCaptureAllowed`，监听主进程权限变更，并在窗口重新获得焦点 / 可见性变化时重读状态；在系统设置里改完授权回到应用即生效，不必重启。
- **未授权时给出可操作入口**：Runtime 画布空态新增「打开系统录屏设置」按钮，直接跳到「隐私与安全性 → 屏幕与系统音频录制」。
- 资源体检在 macOS 上因 `/var` 与 `/private/var` 符号链接导致的路径识别失败已修复。

### 性能
- 未授权、窗口隐藏时预览与 Runtime 画面完全停止抓屏；主进程继续对重复画面复用缓存帧，减少 PNG 编码与 IPC 传输，CPU 与耗电明显下降。

### 工程
- IDE 主界面按功能拆分为 `title-bar` / `status-bar` / `terminal-panel` / `git-panel` / `hierarchy-pane` / `left-pane` / `settings-panel` 等独立模块，单文件规模从近 4000 行降到可控范围，改动不再牵动全局。

### 打包与发布
- 版本号同步至 **0.1.8**（GitHub Release 标签 **`v0.1.8`**）。

<a id="release-0.1.7"></a>

## 2026-10-12 — TapMakerWork 0.1.7

### 新功能
- **Lua 智能编辑**：编辑 Lua 时实时标出语法错误（红色波浪线 + 问题列表）；补全当前项目与 `urhox-libs` 中的模块、函数和字段，悬停显示签名与文档注释。Monaco 补齐此前缺失的查找/替换、折叠、括号匹配、多光标等编辑功能。
- **资源体检**（工具 → 资源体检，或「素材」标题栏按钮）：包体报告按图片/音频/字体等类型统计占比，列出最大的 12 个文件与可压缩候选；未被脚本引用的素材可批量移入项目回收站（`.tapmakerwork/trash`），支持恢复（原位置已有同名文件时跳过）和清空。
- **图片增量压缩**：按内容哈希记住已压缩/无需压缩的图片，再次压缩时直接跳过；可勾选「忽略缓存，全部重新压缩」。点击结果里的图片可在棋盘格背景上对比压缩前后，并一键还原原图。
- **画布安全区检查**：按当前设备在画布上画出刘海、Home 条等不安全区域并标注像素；按钮、文字等内容节点进入不安全区或超出画布时高亮，工具栏显示越界数量，点击条目即可选中对应节点。可随时关闭。
- **Runtime 管理**（工具 → Runtime 管理，或点击状态栏「Runtime 运行中 ×N」）：列出所有账号下未停止的本地预览会话，显示 Runtime / Supervisor PID 与运行时长，可查看各会话自己的日志、切换到该项目、停止单个或全部；进程已退出的残留会话可一键清理。
- **一键反馈包**（工具 → 一键反馈包、设置页「社区交流」，或运行时错误弹窗「生成反馈包」）：自动汇总 TapMakerWork / Maker CLI / 游戏版本、系统、项目信息、Runtime 日志、Bridge 日志、最近错误和 Studio 终端日志，附问题描述与复现步骤模板；用户目录、token、签名参数自动脱敏。可复制到剪贴板发到 QQ 群，或保存为 Markdown 文件。

### 性能
- 查询预览状态与日志改为直接读本地 `session.json`，不再每次轮询都启动一次 Maker CLI。
- 合并重复的状态轮询，UI 快照改由 WebSocket 推送；窗口隐藏时暂停截图，画面未变化时不重复上传。
- 遥测 SDK、Monaco 编辑器与各工具面板改为按需加载；移除约 7MB 的 TS 语言服务 worker（TS/JS 仍有语法高亮）。

### 修复
- 改 Lua 后，`Assets.*` 字符串缓存按脚本修改时间失效，颜色/文本回写不再读到旧值。
- 预览日志按项目的会话目录读取，多个项目同时运行时不再串日志；Windows 上用户目录识别改用系统接口。
- 打开中的项目目录被删除时 Bridge 不再因未处理的异常退出，重复的发布错误只记录一次。

### 安全
- 打包版不再放行 4173 开发来源；拦截网页发起的跨站无 Origin 请求（只读图片接口除外）。

### 工程
- 接入 ESLint（typescript-eslint + react-hooks）；CI 增加 lint、构建与 Windows 校验；Playwright 冒烟脚本入库（`npm run smoke`）。
- Bridge 引入路由表，工具、Git、Maker 账号、Lua、资源、Runtime、反馈等路由拆分到 `routes/` 并补测试。

### 打包与发布
- 版本号同步至 **0.1.7**（GitHub Release 标签 **`v0.1.7`**）。

<a id="release-0.1.6"></a>

## 2026-10-12 — TapMakerWork 0.1.6

### 新功能
- **多项目同时运行 Runtime**：切换项目不再停止上一个项目的 UrhoXRuntime；项目标签上的绿点表示该项目 Runtime 正在运行，关闭非当前标签时会停止该项目的预览。Bridge 按 Runtime 上报的项目名过滤 HTTP 通道，其它项目的快照不会覆盖当前画布。
- **Node.js 一键升级**：设置页按 Node 实际安装方式识别 winget / Homebrew / Volta / nvm 并提供「一键升级」（输出进构建终端）；nvm-windows、fnm、macOS 官方安装包等无法无人值守的方式改为展示一行升级命令与「复制」按钮。
- **新游雷达**：「每日上线」增加「今日」「近3天」快捷范围并高亮当前范围；含今天的区间在缓存超过 30 分钟后自动重新拉取。

### 双端对齐修复
- **Windows 切换/升级 Maker MCP**：不再直接启动 `npx.cmd`（新版 Node 会报 `EINVAL`），改用 npm 自带的 CLI 入口，必要时通过 `cmd.exe` 转义调用；Maker CLI 子进程不再弹控制台窗口。
- **切换账号后 MCP 版本不丢失**：`~/.taptap-maker` 指向当前账号目录，现会扫描所有账号目录下的 `mcp-runtime`。
- **实时编辑桥注入**：Update 钩子支持任意 TimeStep 变量名与事件参数名；保留入口文件 UTF-8 BOM 与 CRLF，并自动修复此前被挤到文件中间的 BOM。
- **失败原因可见**：注入失败给出中文原因（保留错误码），打开项目时弹出提示并写入 Runtime 日志；自动重启 Runtime 失败也会提示。
- **Runtime 匹配**：项目绑定非全局账号时，也能匹配到该账号预览目录下的 Runtime 状态。

### 项目与 Git
- 打开项目时自动把 `.tapmakerwork/` 写入项目 `.gitignore`（幂等，保留 CRLF）。

### 防止丢改动 / 写坏文件
- **代码编辑器**：切换文件前确认未保存修改；保存时若文件已被 AI 助手或其它编辑器改过，会提示是否覆盖，不再静默覆盖。
- **编码保护**：保存时保留 UTF-8 BOM；非 UTF-8（如 GBK）文件只读打开，拒绝写回，避免中文变乱码。
- **原子写入**：项目文件、AI 通道文件、图片压缩结果、账号配置均先写临时文件再替换；Windows 上文件被短暂占用时自动重试。
- **视觉改动写回 Lua**：语法检查改为 Lua 5.3（支持 `//`、位运算）；不再改到共享默认文案、其它控件的同名变量或已漂移的行；修复 passthrough 插入位置导致的语法错误。
- **切换项目**：切换/关闭前先保存待写入的视觉改动，避免写进下一个项目；忽略过期的打开结果。
- **Runtime 匹配**：不再把其它项目的 Runtime 状态当成当前项目；限制快照分片大小。
- 外部图片接管不再因同名而互相覆盖，也不会复制非图片文件；图片压缩拒绝整盘/用户主目录；撤销历史上限 100 步。

### 桌面端稳定性与安全
- Bridge 以「监听成功」为准判定启动，超时/端口占用给出明确原因；运行中意外退出会自动重启（最多 3 次）；应用内重启前先停止 Bridge，避免端口残留。
- 内嵌预览只允许 http/https 并拦截弹窗；外链与更新下载链接只放行 https；强制更新不能被「暂不更新 / 不再提醒」跳过；macOS 重新打开窗口后恢复定时检查更新。
- Studio：日志每频道最多保留 1000 行；窗口隐藏时暂停轮询；doctor 改为 POST。

### 打包与发布
- 版本号同步至 **0.1.6**（GitHub Release 标签 **`v0.1.6`**）。
- CI 发布改为仅构建 Windows；`version.json` 不再提供 macOS 直链，mac 用户会被引导到发行页（可本地构建后手动上传 `.pkg`）。
- 推送 `v*` 标签时校验版本号，并自动创建 GitHub Release 草稿（附 Windows 安装包与 `latest.yml`），流程见 [`DESKTOP_RELEASE.md#release-process`](./DESKTOP_RELEASE.md#release-process)。

<a id="release-0.1.5"></a>

## 2026-10-06 — TapMakerWork 0.1.5

### 本版核心功能
- **AI 控 IDE / Runtime（跨工具）**：Cursor、Trae、WorkBuddy、Codex、Claude 等可读取运行时 UI 活树、错误与画面，并控制 patch、预览启停、构建、doctor、打开 UI/终端、截帧等——无需 Project MCP。
- **开箱文件通道**：打开项目即写入 `.tapmakerwork/ai/`（`STATUS.md`、`ui-snapshot.json`、`errors.json`、`preview.png`、`inbox`/`outbox`）；可选本机 HTTP `http://127.0.0.1:43121/api/agent/*`。
- **闭环调试约定**：改完必须再读 STATUS / snapshot / errors（`AGENTS.md` 自动插入说明）；Runtime `live` 时自动刷新 `preview.png`。
- **报错置前**：运行/预览失败时桌面 IDE 自动提到前台（任务栏/Dock 提示），避免漏看错误。
- **移除 Project MCP**；官方 Maker CLI 版本门禁不变。协议详见 [`docs/AGENT_FILE_CHANNEL.md`](./AGENT_FILE_CHANNEL.md)。

### 用法
1. 打开 **TapMakerWork**，绑定 Maker 游戏项目（建议启动 Runtime / 预览）。
2. 用任意 AI IDE 打开**同一游戏项目目录**。
3. 对 AI 说：`按 .tapmakerwork/ai/STATUS.md 闭环调试`。
4. 可选自检：`curl -s http://127.0.0.1:43121/api/agent/status`。

### 打包与其它
- 版本号同步至 **0.1.5**（GitHub Release 标签为 **`v0.1.5`**：[发行页](https://github.com/AndroidSix/TapMakerWork/releases/tag/v0.1.5)）。

<a id="release-0.1.4"></a>

## 2026-09-28 — TapMakerWork 0.1.4

### 账号与本地后台
- **全局账号同步本机**：切换全局账号会把 `~/.taptap-maker` 指到对应账号目录（符号链接），外部 Maker CLI / Cursor MCP 与 IDE 一致；首次使用会把旧目录迁到 `~/.tapmakerwork/maker-homes/default`。
- **Maker / 开发者后台内嵌**：命令栏可在 IDE 内打开制造后台与开发者后台；同一账号两边共享登录态；支持弹出独立小窗与嵌回。
- 后台工具栏增加 **「网页账号」下拉**，可手动切换 Cookie 分区；每账号独立登录，互不串号。
- **修复后台切换未隔离**：此前切账号会误复用旧浏览器视图；现按 partition 强制重建，分区前缀为 `persist:tapmakerwork-console-v2-*`。
- **修复本项目账号菜单点不开** / 无法切换：下拉改为 portal，账号 API 带 `projectRoot`，刷新与指定不再依赖 Bridge 内存里是否仍开着项目。
- 打开后台默认跟本项目解析账号；账号列表分别显示 CLI / 网页登录态。
- 项目账号自动核对优先读各账号本机 `projects.json`，并缓存上次成功结果，减少断网时退回全局导致串号。

### 本地预览
- 启动预览用右下角 **轻量 toast** 显示进度，成功后自动消失。
- 本地 Runtime 按账号 home 隔离；缺 Runtime（`Runtime is missing`）时自动 `preview install`。
- 遇到旧版 Maker Console 占用（`Another Maker version is serving the console`）时，自动 `console stop` 后重试。

### 打包与其它
- Apple Silicon 一键打包缺 Rosetta 时自动安装 Rosetta，再继续打 Windows NSIS。
- 修复命令栏「工具 / 更多」下拉被 overflow 裁切；窄屏收起的入口可通过右侧「更多」展开。
- 版本号同步至 **0.1.4**（GitHub Release 标签为 **`v0.1.4`**：[发行页](https://github.com/AndroidSix/TapMakerWork/releases/tag/v0.1.4)）。

<a id="release-0.1.3"></a>

## 2026-09-28 — TapMakerWork 0.1.3

- Maker MCP 低于 **0.0.34** 时弹出升级提示，升级完成前不能继续使用。0.0.34 及以上可以直接使用。
- 工作台环境检查：当前版本已达到 0.0.34，但当前通道有更新的对应版本时，卡片上仍显示「升级」。
- 设置里的 Maker MCP 版本，在当前版本低于 0.0.34 时给出「升级到 0.0.34」。
- 实时编辑工具栏在「编辑」右侧增加「同步代码」开关，默认打开。关闭后界面改动只留在预览，不写回 Lua。
- 设置里可以添加多个 Maker 账号，并切换哪一个是全局账号。项目默认跟随全局账号；有多个账号时，预览、测试码和提交会先按项目自动核对，也可以手动指定。编辑代码不会切换账号，正在运行的预览保持启动时的账号。
- 系统菜单「账号」和主界面标题栏都能直接切换全局账号或指定当前项目。开始页和底部状态栏展示当前 TapMakerWork 版本号。
- 添加账号和重新登录会新开无痕窗口，避免沿用浏览器里已经登录的账号。改名和添加在账号面板里直接输入。
- 打开项目后，命令栏直接显示本项目正在使用的账号，以及是已指定、已核对还是沿用全局。
- 安装版里升级 Maker MCP 时，会改用本机 Node.js 旁边的 npx，避免桌面环境找不到命令。
- 新游雷达的热度榜和每日上线列表可以按热度或评分升降序排序。

<a id="release-0.1.2"></a>

## 2026-09-24 — TapMakerWork 0.1.2

近两日（9/23–9/24）汇总，应用内更新提醒同步本条要点：

- **发行页**：[github.com/AndroidSix/TapMakerWork/releases/tag/0.1.2](https://github.com/AndroidSix/TapMakerWork/releases/tag/0.1.2)（标签为 `0.1.2`，无 `v` 前缀；macOS 请下 `.pkg`）
- **macOS 安装**：对外改为未签名 `.pkg`（保留 ZIP 给应用内更新）。请下 `.pkg` 不要下 `.dmg`；被拦截后到「隐私与安全性」点「仍要打开」。详见 [README macOS 安装说明](../README.md#macos-install)。
- **实时编辑 = 重启 = 正式运行**：能写进 Lua 的回写源码；写不进的按 `$path` 记入 `UiOverrides.lua` 并重放；无法落盘会还原并提示原因。
- **Yoga 回写加固**：工厂控件改动落到调用处、防串写；布局表达式按差值改写；拖拽保留已选节点。
- **新游雷达**：TapTap 制造 / 商店热门 / Steam 对照，赛道象限与每日上线汇总。
- **工作台**：Maker CLI 一键修复；终端复制/清空归入当前频道。
- **其它**：NanoVG live-edit 命令通道修复、Windows 预览 Supervisor 恢复、版本清单可一键跳文档。

详细条目见下方同日与 9/23 各小节。版本号同步至 **0.1.2**。

## 2026-09-24 — 工作台环境检查支持一键修复 Maker CLI

- 官方 Maker CLI 检查不通过时，环境卡片右侧显示「一键修复」。
- 点击后自动拉取稳定版并安装，完成后刷新工作台与健康状态。
- 右侧「下一步」在该项 blocked 时也会优先指向同一修复动作。

## 2026-09-24 — macOS 安装包改为未签名 PKG，恢复「仍要打开」

- 网上下载的 DMG 拖出 ad-hoc 签名 App 后，macOS 15 及更新系统不会在「隐私与安全性」显示「仍要打开」。
- 对外 macOS 安装包改为 `.pkg`（仍保留 ZIP 给应用内更新）。未签名安装包被拦截后可以点「仍要打开」，安装器把 App 写到「应用程序」且不带隔离属性。
- arm64 与 x64 的 `.pkg` 由 `scripts/build-mac-pkg.mjs` 依次生成。electron-builder 并行打两种架构时会共用同一个临时包，后完成的一边会把临时文件删掉并让整次打包失败。

## 2026-09-24 — 实时修改成功 = 重启 = 正式运行

- 标准：预览里改成功并保存的属性，重启后和正式包里必须是同一个效果。这条规则不依赖某个项目的写法。
- 能写进游戏 Lua 的，仍然回写源码。
- 写不进源码的（共用组件内部节点、布局表达式、找不到控件等），按控件的稳定身份 `$path` 记入 `scripts/tapmakerwork/UiOverrides.lua`。适配器在游戏启动和控件挂上界面时用 `SetStyle` 重放，并钉住被改过的字段，避免游戏自己的 `Refresh` 把修改盖掉。
- 没有 `$path` 的修改仍然当场还原，避免预览和重启各看各的。
- 画布拖拽移动当前选中的节点本身。层级树里选中后再拖，不会被点到的子节点抢走。
- 重新打开项目会更新适配器。需要再开始一次本地预览，运行中的游戏才会带上 `$path` 和重放。
- 回写布局别名时不再整词替换变量名。原先会把 `local topPad = safe.safeTop` 改成 `local topPad + 18 = safe.safeTop`，脚本无法加载，预览启动就是黑屏。写坏的结果现在会整段丢弃，不落盘。
- 已经带偏移的布局表达式（`attrTop - 7`、`(expr) - 26`）再次拖动时改的是这个偏移量，不会再套一层括号。
- 多子节点的布局行（三张卡那一行）不接受把宽度缩到六成以下，也不接受从 0 写成很大的 left。单卡的盒子不会再写到整行容器上。
- `text` / `title` 即使已经写进 Lua，仍留在实例覆盖里。游戏自己的 `SetText`（例如刷新兵力）之后会把改过的文字钉回去。

## 2026-09-24 — 预览 = 重启：无法落盘的实时修改自动还原；拖拽不再抢走已选节点

- 根因一：Runtime `AddChild` 记录的 `_sourceLine` 是**父控件构造行**（`Label@259` 实为 UiStyle.lua:267 的卡片标题、`Label@105` 是 113 行的按钮文字）。UiStyle 工厂内部节点没有属于自己的实例 Lua，拖动它们只会活在预览里，重启必然对不上。
- 根因二：画布 `pointerdown` 总是重新命中最顶层节点，在层级树里选中按钮后一拖，实际移动的是按钮里的文字。
- 现在 UiStyle 内部且无 `id` 的节点，拖动/缩放会**自动改为变换所属的调用处控件**（PrimaryButton / UpgradeCard 根），并 toast 说明；`text`/颜色等仍按原路由回写调用处。
- 按下点落在已选节点（含层级树选中的祖先）范围内时保持选中直接拖动；1.2 秒内原地再点一次才循环切换到下层节点。结构画布同样按已选祖先处理。
- Bridge 保存时对所有未写入 Lua 的属性（`kit_internal_geometry` / `opts_passthrough` / `layout_expression` / `widget_not_found` …）**下发还原补丁**：编辑树与 Runtime 一起回到编辑前的值（未设置的几何回到 `relative` / 0 / 原测量尺寸），toast 改为「N 项修改无法写入游戏 Lua，预览已还原」并给出原因说明。
- 新增跳过原因 `kit_internal_geometry`；带 `id` 的实例 Label（如 `produceLev`）仍可按 id 落盘几何。

## 2026-09-24 — 阻断 sidecar 回放工厂几何 / 禁止给 Label 硬塞 absolute

- 根因：未落盘的 `Panel@259`/`Label@259` 几何进了 `UiStyle.ui.json`，刷新时 SetStyle 再叠一层；同时对无 `position` 的 Label（如 produceLev）插入 absolute，导致「123123」飞字、卡片文字重叠。
- 未落盘几何与 opts_passthrough 等失败项**不再**写入 sidecar，刷新也不再回放几何。
- 禁止向原本没有几何字段的控件插入 `left/top/width/height/position`。
- 预览会话若仍跑脏副本，需 stop→start 从干净工程 Lua 重建。

## 2026-09-24 — 终端：复制/清空归入当前频道

- Tab 栏只保留频道切换与面板级操作（收起 / 最大化 / 还原布局）。
- 「复制」「清空」移到各频道内容区工具条，作用于当前选中频道的输出。

## 2026-09-24 — 回写成功但写错目标：容器/字号保护

- 根因：提示「已回写」却把 `backgroundImage` 写进 `lobbyBlock`，把 `fontSize` 从 34 拉到 50，重启后卡片文字重叠、全屏被图污染，差距越改越大。
- 禁止对多 `children` 且无套件脸（bg/rim/title/text）的布局容器写入 `backgroundImage`/`color`/`fontSize` 等。
- 禁止 `fontSize` 明显撑爆 Label 高度（UpgradeCard 大数字压住等级行）。
- 已还原乱世夺城 `MainHUD.lua` 被污染内容。

## 2026-09-24 — Yoga 回写举一反三加固

- `CARD_LEFT` / 复杂布局式：按拖动差值改写为 `CARD_LEFT + Δ` 或 `(expr) ± Δ`。
- `rotate` / `transform` / `opacity`：调用处落盘时自动给 UiStyle 工厂补 `opts.*` 透传，避免「提示已同步、重启丢失」。
- 工厂改文案不再广播改 Lobby/Home/Faction 的 SetText；无唯一目标时拒绝。
- `previousProps` 补采 `bg`/`rim`/`title`，冻结首次几何与颜色锚点。

## 2026-09-24 — Yoga 回写：contentTop+N 按拖动差值改写并同步 Layout

- 拖动后重启仍偏差：live SetStyle 生效，但 `top = contentTop + 546` 被拒写（layout_expression），且 `Layout()` 每帧用硬编码偏移覆盖。
- 现按「编辑前求值 top」与「新 top」的差值改写 `contentTop + N`，并整文件同步同款表达式（Build 调用处 + `local pvpTop = …`）。
- 拒绝把父相对测量值（left 80→3、width 560→554）写进设计字面量；冻结首次 previousProps 几何基准。

## 2026-09-24 — Yoga 回写：禁止把 live 相对坐标冻进布局表达式

- 根因：拖动工厂内 Label 时 Yoga 上报父相对坐标（`left=0, top=-4`），回写把 `top = contentTop + 470` 盖掉，重启后按钮飞位。
- 禁止用字面量覆盖 `contentTop + N` / `CARD_LEFT + …` 等布局数学；`left/top/width/height/position` **不再**经 UiStyle 工厂路由到调用处。
- Label 几何仍可按 `id` 落盘；`style.x`/`theme.x` 仍可按需冻结。

## 2026-09-24 — Yoga 回写：消歧 / UpgradeCard.title / Label.position

- `Panel@….text:nearby_no_insert`：走调用处路由，`text`→`UpgradeCard.title`，并按 `preferredFile` 避免串改其它页面。
- `Label@….fontColor:call_site_ambiguous`：用**编辑前**文案 + `top`/`bg` 消歧同尺寸兄弟按钮；`UiStyle.lua` 不作实例 preferredFile。
- `Label@….position:widget_not_found`：按 `id`/文案写回真实 `UI.Label` 表的 `left`/`top`/`position`。
- 硬约束不变：实时改成功 = Lua 落盘；未落盘仍 `persistence.complete=false`。

## 2026-09-23 — Yoga 工厂 UI 回写防串写（发布加固）

- **不再**把实例颜色/字段插进邻近无关 Panel（曾误改 `staminaRow`）。
- nearby 匹配窗口收紧到 ±6；禁止 nearby 插入；表达式优先走 `opts_passthrough`。
- `PrimaryButton` / `SecondaryButton` / `CaptionBar` / `Chip` / `UpgradeCard`：工厂内 `rim`/`core`/`bg`/`opts.*` 改动路由到**调用处**（`bg`/`rim`/`fontSize`/`title`/`text`…）。
- 共享文案：优先把 `text = Assets.Subtitle` **冻成该按钮字面量**，避免改到广告按钮或改坏标题用的 Assets。
- **禁止**控件编辑回写 `Assets.X = "…"`（标题用 `Title .. Subtitle` 拼接时，改按钮会误改整条标题）。
- `UpgradeCard` 颜色写入 `bg`（不再插入无效的 `backgroundColor`）。
- 同尺寸兄弟 `PrimaryButton` 的 `fontColor`/`bg` 按文案锚点写，不串到相邻按钮。
- **按钮填色落盘**：`Panel` 选择器可匹配 `PrimaryButton`（Button），并容忍行号漂移；`backgroundColor`→`bg` 成功后清掉旁路残留，避免 IDE 石灰绿、重启仍金色。
- **标题 Label@父行**：`children = { levelLabel }` 导致 `Label@316.widget_not_found` 时，按 `id`/`Title · Subtitle` 定位，并改写 `SetText(Assets.Title .. …)`，避免只活在预览、重启被 Refresh 冲掉。
- **`backgroundImage` 可持久化**：Inspector 能改图就应写回 Lua（不再 `key_not_writable`）；UpgradeCard 等工厂自动补上 `backgroundImage = opts.backgroundImage`，避免预览有图、重启丢失。
- **举一反三**：补齐 Inspector/画布可编辑但未写回的 `rotate`、`transform`，以及常用的 `textAlign`/`verticalAlign`/`whiteSpace`/`pointerEvents`/`boxShadow`/`flexWrap`；用 `INSPECTOR_EDITABLE_KEYS` 测例锁住「能改必能落盘」。
- **硬约束**：实时改成功必须等于游戏 Lua 落盘。保存时若仍有未写入项，返回 `persistence.complete=false` 并 toast 警告「重启会丢失」，不再把仅旁路覆盖当成已同步。
- 游戏工程内容不代改；用新 IDE 在 Studio 里再编辑一次即可正确落到 Lua。

## 2026-09-23 — 为什么改动只在 .ui.json / 重启丢失

- 游戏 Runtime **从不读取** `.ui.json`；旁路只给 IDE 用。重启后只能靠 Lua 源码。
- 你改的按钮文字落在 `UiStyle.PrimaryButton` 工厂里的 `opts.text or ""`：不能冻进工厂，以前回写失败 → 只剩 `.ui.json`，且 `123123` 还被当成数字。
- 现已：嵌套行号定位、`text` 保持字符串、跳过 `opts.*` 工厂透传，并在全项目唯一调用处改 `text = "..."` 字面量。

## 2026-09-23 — 文字回写不到代码的根因修复

- 真机快照上的布局数值曾被误写进 Lua（`MainHUD.lua` 被改坏，已建议从 git 恢复）。
- 列表模板逻辑会丢掉 `text`，导致改字只生效在内存、不进源码。
- 现改为：专用 `pendingLuaWritebacks` 保留文字；runtime 不再对整树做布局差分回写；无 source 时用当前打开文件的转换树按文案对齐行号。

## 2026-09-23 — 修复结构草图 / 运行时 Lua 回写失效

- 根因：Yoga 仅在 `UI_INSPECTOR_ENABLED` 时记录 `_sourceFile/_sourceLine`；未开启时节点变成 `runtime:0`，回写队列为空。且 `snapshotSource=runtime` 时跳过了树回写。
- 修复：启动时强制 `UI_INSPECTOR_ENABLED`；从节点 id（`file:line:type`）恢复定位；保存时用「编辑树 vs Lua 转换」差分收集脏属性；始终对提交快照做字面量回写。
- 乱世夺城已更新 `TapMakerWorkBridge.lua` 与 `client_main.lua` 引导段；需 **Maker preview refresh / 重进界面** 后新建的 UI 才带源码行号。

## 2026-09-23 — live-edit 卡顿 / 属性框 / Lua 回写修复

- Runtime 已连接时，autosave 不再同步阻塞 `maker preview refresh`（画面已由 SetStyle 生效），消除编辑卡顿主因。
- 属性输入框随选中节点重置；失焦即提交，文字支持防抖 live 提交，不必再按回车。
- Lua 回写：解析真实项目相对路径、容忍 Runtime 行号漂移（±6），非 runtime 编辑也会进入回写队列。

## 2026-09-23 — Yoga live-edit 回写 Lua 字面量

- 保存视觉旁路时，Yoga 上用户改过的视觉属性会固化进项目 Lua（按 `source.file + line + type`）。
- 原为 `style.*` / `options.theme.*` 等表达式的字段，若用户给出了具体值，会替换为字面量以真正生效到项目；`onClick` 等行为回调不改。
- 缺少的视觉字段可插入；无法序列化的残留仍留在 `.ui.json`。
- Studio 保存提示与 agent 日志会显示回写条数与文件。

## 2026-09-24 — 新游雷达：每日上线汇总

- 新增「每日上线」页：分页拉取制造新上榜，按 `released_time` 汇总区间内上线数、均分、最热/高分、赛道与逐日明细。
- 默认近 7 天，可选手动日期或近 14 / 30 天；独立缓存，不拖慢其它渠道刷新。

## 2026-09-24 — 新游雷达：商店榜 + Steam 对照

- 数据渠道扩展：**TapTap 制造** / **TapTap 商店热门**（`app-top/v2/hits`）/ **Steam 公开精选**（畅销 + 新品）。
- 面板顶部可切换渠道；单渠道失败不影响其它渠道；Steam 图标走本地代理。
- itch.io / SteamSpy 因 Cloudflare 或接口不可用未接入。

## 2026-09-23 — 工具集：新游雷达

- Studio「工具」新增 **新游雷达**：拉取 TapTap 制造 `maker/v1/app-list` 榜单，本地计算赛道机会指数 / 象限，并支持离线快照。
- 工具入口提供一次性红点（首次打开新游雷达后消失）。

## 2026-09-23 — NanoVG live-edit sync + terminal tools (0.1.2)

> **macOS 安装提示：** 未签名包会被 Gatekeeper 拦截；系统设置若无「仍要打开」，请自行拉取源码打包。  
> 一键查看：
> [macOS 安装说明](../README.md#macos-install) ·
> [源码打包详细步骤](./DESKTOP_RELEASE.md#macos-build-from-source)

- NanoVG bridge no longer POSTs a runtime snapshot on every `nvgEndFrame`; Update polls `/api/runtime/commands` first so patches are not starved (fixes 台球大师-style games where the IDE tree moved but the preview did not).
- HTTP client uses a short cooldown instead of permanently disabling after the first failure.
- Adapter bootstrap embeds `project.json` / folder title as `projectName` when `Config.lua` is missing; file-channel matching also uses Maker `preview/*/session.json` `project_realpath`.
- Studio terminal panel adds **复制** and **清空** for the active log channel.
- Version bumped to **0.1.2**.
- `version.json` release notes now lead with the macOS Gatekeeper tip and expose one-click `links` into the README / DESKTOP_RELEASE anchors above.

## 2026-09-23 — Windows Maker preview supervisor recovery (harder)

- When Maker reports supervisor unreachable / ownership unverified, preview start now: `stop` → retry → **safely retire dead `~/.taptap-maker/preview/<hash>/session.json`** (and stale `operation.lock`) → start again.
- Session retirement only runs when recorded supervisor/runtime PIDs are confirmed missing (or Windows PID reuse by a non-Maker process). Processes are never killed.
- Failure copy now points at deleting/renaming `session.json` and reboot as last resorts when auto-recovery cannot clear a live or unknown PID.

## 2026-09-23 — Windows Maker preview supervisor recovery

- Preview `start` now detects Maker’s “Preview supervisor is unreachable / Process ownership is unverified” failure, runs one `stop` then retries `start` automatically.
- Studio and Runtime logs show Chinese remediation steps for leftover Windows sessions, antivirus/WMI blocks, and Task Manager cleanup instead of raw Maker JSON only.

## 2026-09-23 — live-edit window pick for bare Maker titles

- macOS Runtime capture now prefers the exact project-titled Maker preview window (e.g. `台球大师`) and demotes editor titles that only contain the project name (`App.tsx — 台球大师`).
- Window ranking also uses portrait/landscape aspect against the game viewport so a wide IDE is not mistaken for the Runtime frame.
- Runtime snapshot refresh drops stale `selectedId` values that no longer exist in the live tree (fixes empty inspector after opening `main`).

## 2026-09-22 — NanoVG source path open fix

- Runtime NanoVG call-site paths now normalize Maker `require` chunk names (`pool/ui/DrawUtil`) to project files (`scripts/pool/ui/DrawUtil.lua`).
- Bridge file open resolves the same module / absolute / missing-`.lua` variants, so clicking Runtime nodes opens the real UI source without ENOENT.
- Yoga snapshot source paths are likewise rewritten to project-relative `scripts/…` paths.

## 2026-09-22 — app update manifest

- Added root `version.json` for IDE version comparison, release notes and per-platform download URLs (Gitee/GitHub raw, same pattern as `community.json`).
- Desktop update flow now prompts with **立即更新 / 暂不更新 / 不再提醒**, plus menu **帮助 → 检查更新**.

## 2026-09-23 — GameAlgo Report Pack

- Published the TapMakerWork IDE Report Pack (`gamealgo-report-pack.json`) with overview, retention, version coverage, milestone funnels and IDE usage charts.
- Desktop telemetry now defaults to non-debug GameAlgo events so formal dashboards can receive traffic from local development builds.

## 2026-09-22 — GameAlgo IDE telemetry

- Switched anonymous usage analytics to the domestic GameAlgo Web SDK (`@gamealgo/web`); product events and milestones report with `platform=web`.
- Removed the local Node telemetry receiver, custom HTTP endpoint, and leftover main-process flush stubs; Settings keep an opt-out switch and local session/active duration.
- Registered IDE custom events in the GameAlgo catalog and linked the admin dashboard from Settings.

## 2026-09-22 — NanoVG Runtime adapter

- Added `TapMakerWorkNanoVGBridge.lua`: proxies global `nvg*` draw calls into a virtual node tree with stable call-site IDs, real AABB hit boxes, live parameter overrides and `.ui.json` persistence — without rewriting game Lua.
- 「接入当前项目」now auto-detects Yoga (`urhox-libs/UI`) vs NanoVG and installs the matching bridge; wrong-backend managed hooks are rewired on reinstall.
- Studio health exposes `uiBackend`; screen scan keeps NanoVG surfaces as runtime stubs when static Lua conversion cannot build a widget tree.

## 2026-09-21 — Gitee updates and source-control workspace

- Replaced the editable application-update source with a fixed check against the `AndroidSUP/tap-maker-work` Gitee release API, with manual release-page fallback when updater metadata is unavailable.
- Added direct Gitee and GitHub repository shortcuts to Settings.
- Removed preview screenshot capture and screenshot evidence from the workbench, preview dock, protocol and Bridge API; delivery now focuses on executable validation signals.
- Rebuilt the Git workspace around staged and unstaged groups, per-file and bulk actions, keyboard commit, pull/push controls, a compact commit graph and VS Code-style right-click menus.
- Documented the workbench as an original TapMakerWork composition built from project-specific delivery stages; external projects inform integration patterns rather than supplying its dashboard layout.

## 2026-09-21 — live editor viewport and hierarchy navigation

- Live-edit and actual Runtime panes now fit the complete game viewport by both available width and height, preserving the engine-reported aspect ratio during panel and terminal resizing.
- Selecting a visual node now opens its source UI file without leaving Runtime editing, switches to the hierarchy panel, expands its ancestor chain and reveals the matching tree row immediately.
- The hierarchy action bar now remains fixed while the node tree scrolls independently beneath it.

## 2026-09-21 — anonymous usage telemetry

- Added opt-out anonymous usage telemetry focused on session duration and active time, with local lifetime totals shown in Settings.
- Tracks bounded product events without project paths, source or Maker credentials.
- Superseded by the 2026-09-22 GameAlgo Web SDK integration (local HTTP receiver removed).

## 2026-09-21 — desktop delivery, permissions and updates

- Changed Maker subprocesses to follow the system Node.js discovered from PATH, login shells, Homebrew, Volta and standard Windows locations; legacy managed runtimes no longer override it.
- Added a skippable first-run macOS permission guide for Screen Recording and Accessibility, with live status, direct System Settings links, recheck and restart actions.
- Added a stable `com.androidsup.tapmakerwork` application identity, hardened-runtime entitlements and explicit signing guidance so new-machine permissions persist across signed releases.
- Added production loading for the bundled Studio and a packaged Bridge child process, removing the development-server dependency from installed builds.
- Added one-command macOS/Windows packaging, native two-platform CI artifacts, DMG/ZIP and NSIS targets, and deterministic explicit-signing behavior.
- Added configurable update feeds, automatic periodic checks, manual checks, download progress, failure states and restart-to-install through electron-updater.
- Added a default-off hardware-acceleration setting with an explicit restart state, so GPU rendering can be enabled only on compatible machines.
- Added strict TapTap Maker project recognition through `.project/project.json`; ordinary folders are rejected without replacing the active project.
- Added a first-install EULA and privacy-policy gate that documents local data use, Screen Recording, Accessibility, research intent and the decline-to-exit behavior.
- Added automatic live Runtime error detection with a focused recovery dialog, complete logs and a copy-ready AI repair prompt.
- Added a dedicated Maker backend shortcut beside the TapTap developer-console shortcut.
- Added project closing from both the native File menu and the title-bar project tab, including unsaved-code confirmation and a clean return to the welcome screen.
- Added author-game and voluntary-sponsorship shortcuts, with an accessible in-app viewer for the repository's WeChat and Alipay support codes.
- Added an explicit “I have authorized” permission confirmation so macOS users can enable restart even when System Settings does not refresh the permission status in-process.

## 2026-09-20 — true Runtime view and explicit source navigation

- Maker MCP now defaults to the newest version already installed on the device, with correct prerelease ordering.
- Studio settings can check the official stable and Beta channels, install updates, switch channels, or pin an installed version.
- Canvas clicks now select controls without automatically switching to code; source navigation is an explicit inspector action.
- Play mode now opens a dedicated true Runtime view instead of presenting the DOM control-tree renderer as final game output.
- The desktop host samples the actual Maker / UrhoX window, with automatic matching, manual window selection and a macOS screen-recording permission state.
- Final Runtime frames now share one surface with engine-reported hit-test rectangles, selection labels, drag movement, eight-direction resizing and keyboard nudging.
- The Runtime inspector remains visible beside the final frame and edits position, size and appearance without switching to code.
- Live-edit mode keeps the captured frame synchronized with Runtime while preserving editor-owned selection and draft overlays during interaction.
- Added an opt-in adapter installer, automatic entry backup and a savedata file transport for Maker environments that block localhost HTTP.
- Fixed the sandboxed Electron preload entry to compile as CommonJS, restoring reliable desktop IPC injection for project picking, embedded preview and Runtime capture.
- Design canvas, Web preview and true Runtime are separately named and described so each rendering path has a clear role.
- Runtime status now recognizes both the official Maker preview process and the optional UI Bridge connection.
- UI discovery now scans the complete `scripts` tree instead of assuming every screen lives under `scripts/ui`, and the refresh action performs a real rescan.
- The file browser now opens project files in a locally bundled Monaco editor, avoiding the blank loading state caused by blocked CDN initialization.
- Runtime auto-selection now rejects a bare project-name editor window and prefers the titled Maker / UrhoX game window, preventing Cursor from being shown as the final frame.
- The Events and Animation inspector tabs now expose their own populated or empty states and retain explicit source-navigation actions.
- Runtime edit mode now keeps the edit frame synchronized with the latest engine frame instead of leaving the left pane visually stale after a property change.
- Added shared Shift multi-selection across the Runtime canvas, structure canvas and hierarchy tree; group move, rotate, scale and keyboard nudging apply to every selected node.
- Added a Cocos-style transform toolbar: `Q` select, `W` move, `E` rotate, `R` scale and `T` rect, with visible gizmos, matching inspector fields, an incremental-snap toggle and Ctrl/Cmd temporary snapping.
- Added official Node.js LTS update checks beside Maker MCP versions; optional updates install into an isolated TapMakerWork runtime without overwriting the system Node.js.
- Routed desktop `Command/Ctrl+Z` and redo through the visual editor history instead of Electron's native text history, while preserving native undo inside form fields and Monaco.
- Runtime transforms now stream throttled patches while dragging and coalesce the entire gesture into one undo step.
- Added accessible Unity-style RGBA editors for image tint, text color and background color, including native color selection, per-channel sliders/numbers, alpha and hexadecimal input.
- Added native Runtime input forwarding on macOS: the captured game surface now has a Play mode and the live result pane accepts clicks that are mapped back to the real Runtime window.
- Reworked the structure canvas around its real logical viewport size, with scrollable overflow, 10–400% zoom, step controls and one-click best fit.
- Added persistent document-tab ordering plus detachable, movable and resizable workspace panels that can be dragged back to the dock; keyboard and visible-button alternatives remain available.

## 2026-09-20 — delivery loop workspace

- Added a six-stage delivery cockpit backed by live Bridge facts rather than static demo data.
- Added contextual tools for Maker Doctor, visual editing, preview, evidence capture, test QR generation and explicit remote build.
- Expanded project asset discovery to images, audio, video, models and fonts, with source/config reference detection.
- Added an evidence center for preview shots, UI sidecars, Runtime snapshots and test QR readiness.
- Exposed the shared delivery overview and objective through the project MCP.

## 2026-09-18 — M0 working slice

- Added React/Vite Studio, Electron desktop host, protocol and local Bridge workspaces.
- Bound the pilot project read-only and discovered official Maker `0.0.34-beta.4`.
- Added official preview status/log/start/stop/refresh adapters.
- Added project real-path and symlink-escape rejection.
- Added static/hybrid Lua UI conversion with stable source mappings and source hashes.
- Loaded real `HomePage.lua` in Monaco without enabling project writes.
- Added visual patch revisions, WebSocket synchronization, undo and redo.
- Added Runtime command queue and staged state-preserving Lua adapter.
- Added project MCP resources and tools for Codex, Claude and Cursor.
- Upgraded Electron and Vitest to audited fixed releases and pinned a fixed DOMPurify transitive dependency.
- Kept Shell disabled until macOS and Windows OS-sandbox escape suites pass.
- Made no changes to the pilot project or official Maker installation.
- Reserved a macOS-only title-bar safe area so the TapMakerWork brand does not overlap native traffic-light controls; browser and Windows layouts remain unchanged.
- Added double-click macOS and Windows launchers with remembered project selection, first-run dependency installation and actionable startup errors.
