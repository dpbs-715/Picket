<p align="center">
  <img src="src-tauri/icons/icon.png" alt="Picket" width="88" height="88" />
</p>

<h1 align="center">Picket</h1>

<p align="center">
  <strong>贴靠在 IDE 侧边的 macOS 桌面端 Git Agent 与轻量本地服务管理器。</strong>
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  macOS 14+（Apple Silicon） · MIT 协议 · 中英双语 · 跟随系统 / 深色 / 浅色主题
</p>

---

**Picket** 安静地停靠在你的 IDE 旁边，替你接管日常 Git 提交与本地服务启停的繁琐操作。勾选这次要发出的文件并点击 **C-Push**，隔离运行的 **Pi Core** Agent 只读取你授权的差异，按语义自动拆分为规范的 Conventional Commits、撰写清晰提交说明、严格按所选范围提交并推送。

除此之外，一键切换底栏 **自定义按钮**（`dcr` 代码审查、多阶段 `submit`、审 PR、发版打 Tag），或切到内置 **运行** 视图集中启停、监控并查看本地前后端开发服务日志。

<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/screenshots/zh/workbench-main.png" alt="Picket 主工作台：展示 Git/运行双视图切换、精确范围勾选、本地保留、按需提示词与一键 C-Push" width="360" /><br />
      <sub><strong>主工作台</strong> · 精确范围勾选、本地保留、按需提示词与一键 C-Push</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/screenshots/zh/workbench-review.png" alt="Picket 统一浮层消息抽屉：展示结构化代码审查风险清单、IDE 一键跳转与原位追问" width="360" /><br />
      <sub><strong>统一浮层消息抽屉</strong> · 结构化风险定位、IDE 跳转与原位追问</sub>
    </td>
  </tr>
</table>

## 亮点一览

| 模块 | 核心能力 |
| --- | --- |
| **精确范围 Git** | 一键 **C-Push** 自动拆分提交、零 `.git/index` 污染、仓库级 **本地保留**、平铺/目录树视图、IDEA 风格分支切换与无损 **拉取并变基** |
| **动作与技能** | 统一交互式 **浮层消息抽屉**、仓库级 **自定义按钮** 与跨仓库选择性同步、三档 **操作确认** 及 8 个离线内置 Git 技能 |
| **本地运行服务** | 运行期零大模型的 **`Git \| 运行`** 双视图、多模块 **AI 扫描项目**、本机 `$SHELL` 与共享环境变量、PGID 整组回收及独立多标签 **运行日志** 窗口 |
| **macOS 原生体验** | 顶栏双击切换 **置顶紧凑模式**（`400 × ~86`）、状态栏后台常驻弹窗、外部 IDE Diff 直达及触控 ID 密钥查看 |

---

## 核心能力

### 1. 精确范围 C-Push 与 Git 安全保障

- **一键 C-Push**：按需分析勾选文件的差异，自动拆分为 Conventional Commits、生成简洁提交说明并推送，仅在真正需要你拍板时停下询问。点击 **C-Push** 旁的提示词图标可随手补充临时约束（如“仅本地提交不推送”）。
- **零 `.git/index` 污染**：勾选文件只决定本次提交范围，绝不暗中执行 `git add` 或 `git reset`。部分暂存文件默认仅提交已暂存区块，未勾选的已暂存文件与 IDE 未暂存草稿逐字节原封不动。
- **本地保留（Local Keep）**：拖拽或右键将本机调试修改（如 `.env.local`）移入 **本地保留** 分组，在同仓库所有工作树中自动排除出 **全选**、**C-Push** 与自定义动作——不改 `.gitignore`、`.git/info/exclude`，也不碰 `skip-worktree` 或 `assume-unchanged`。
- **清爽工作区视图与受控同步**：支持 **平铺列表 / 目录树视图**（目录级三态勾选）、IDEA 风格本地/远程分支与关联工作树菜单（外部改动自动热更新）、无损 **拉取并变基**、推送失败 **仅重试推送**（绝不重复提交），以及显式授权的 Agent 冲突解决或外部 IDE 接管对账。**同步状态**区分未提交的文件改动和待推送的提交，仅依据本机记录的计数会明确标注。

### 2. 统一动作引擎、自定义按钮与 Git 技能

- **统一交互式浮层消息抽屉**：**C-Push**、**自定义按钮** 与 **拉取并变基** 共享一套会话协议、零 Token 宿主恢复交接与浮层消息抽屉，内置 7 种自适应深浅色主题的原生 UI 积木（安全 Markdown、提示条、指标卡片、可直达 IDE 的问题清单、检查清单、折叠代码块、文件胶囊），并支持完成后原位追问续跑。抽屉收起时，进度和完成状态在同一行原地更新。C-Push 完成时底栏控件保持对齐，「待推送」提示消失时中央的干净状态标题保持居中。
- **自定义按钮与跨仓库选择性同步**：通过底栏 **Split Button**（完整与紧凑模式均可）一键切换仓库级自定义按钮，工作区干净时同样可用；支持手动编写或与 Picket 自然语言对话生成，保存时可按仓库勾选批量同步。
- **三档全局操作确认模式**：在 **设置 → 通用 → 操作确认** 中统一切换 **`询问`** · **`自动`** · **`免确认`**。业务决策仍会停下询问，硬安全红线（禁止强制推送、禁止破坏性重置等）始终强制生效。 自动模式下，创建 PR 所需的普通推送等常规步骤直接执行，高风险命令在执行前由 Picket 确认。通过 API 向同仓库的 Issue、PR 或 MR 添加普通文字评论，也可以和使用评论命令一样直接执行。新运行的自定义操作会在本地会话记录中分别统计 Agent 提问卡和 Picket 执行确认卡的次数。
- **受控 CLI 工具链与热同步技能**：直接复用本机 `gh` / `glab` 登录态，在隔离工作树中执行 `submit` 并支持冷重启恢复。会话记录保存 Git 和平台 CLI 命令的耗时及简短错误分类。即使后台进程没有关闭输出管道，Picket 也不会无限等待。Picket 在删除源分支前备份并清理已核实的本地重复改动。免确认模式直接执行已验证的清理，其他模式在核实两阶段合并后可在同一张卡上确认本地清理和远端删分支。已合并的本地开发分支可以按已核实的目标分支通过 Git 安全删除检查，原工作区无需拉取或切换。如果源分支已删，也可以用第一次合并的目标分支核对；只有提交和文件内容都能验证的才清理。随包内置 8 个离线 Git 技能（`commit`、`push`、`cpush`、`dcr`、`create-issues`、`create-pr`、`review-pr`、`submit`），可在 **设置 → 技能** 中逐项启停或从自定义仓库热同步。

<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/screenshots/zh/workbench-light.png" alt="Picket 浅色主题：展示目录树视图与自定义按钮 Split Button 切换菜单" width="360" /><br />
      <sub><strong>浅色主题与自定义按钮</strong> · 目录树视图与底栏 Split Button 切换器</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/screenshots/zh/workbench-run.png" alt="Picket 本地运行服务视图：展示运行中置顶区块、Spring Boot 与 Vite 端口胶囊、折叠分组、共享环境变量与 AI 扫描" width="360" /><br />
      <sub><strong>本地运行服务</strong> · 运行中置顶、可点击端口胶囊、折叠分组与 AI 扫描</sub>
    </td>
  </tr>
</table>

### 3. 本地运行服务与独立运行日志窗口

- **`Git | 运行` 双视图（运行期零大模型）**：按仓库集中启停前端开发服务、Spring Boot / 后端 API、微服务与项目脚本（单仓库最多 64 条），完全独立于 Git 写锁；内置 12 套矢量语言图标、最新日志预览与可点击本地端口胶囊。
- **多模块 AI 扫描项目**：一键只读扫描单包及多模块工程（Maven / Spring Cloud、Gradle、pnpm/npm/yarn Workspace、Cargo、Go `go.work`、`Makefile`、`scripts/`）；大仓库自动呈现 **运行中置顶区块**、可折叠分组与即时搜索过滤，也支持纯离线手动维护。
- **本机 `$SHELL` 环境与 PGID 整组进程回收**：直接继承用户登录 Shell 环境（`nvm`、`fnm`、`volta`、`mise`、`pyenv`、`cargo`、Homebrew），绝不注入 Picket 模型 API Key；支持仓库 **共享环境变量**（配置 `JAVA_HOME` 时自动将 `<JAVA_HOME>/bin` 置顶到 `PATH`）与单命令覆盖。每个服务运行在独立 Unix 进程组（`PGID`）中，停止、启动中取消、重启或退出时干净回收整棵子进程树。
- **独立弹出运行日志窗口**：提供可单独关闭的标签页、容错 UTF-8 限长流式日志、可点击 `localhost` 链接、清空和停止按钮，以及原生窗口拖拽和双击缩放。关闭标签页、主窗口或日志窗口后，后台服务继续运行。点击命令旁的 **日志** 按钮可重新打开标签页。

<table>
  <tr>
    <td align="center" valign="middle" width="60%">
      <img src="assets/screenshots/zh/run-logs-window.png" alt="Picket 独立弹出运行日志窗口：展示多服务标签页、可点击 localhost 端口胶囊与实时彩色日志" width="430" /><br />
      <sub><strong>独立运行日志窗口</strong> · 多服务标签、可点击 <code>localhost</code> 链接与实时日志</sub>
    </td>
    <td align="center" valign="middle" width="40%">
      <img src="assets/screenshots/zh/tray-popover.png" alt="Picket macOS 顶部状态栏弹窗：展示运行中服务快捷停止与按优先级排序的多仓库状态" width="245" /><br />
      <sub><strong>状态栏后台常驻</strong> · 运行中服务控制与多仓库优先级状态弹窗</sub>
    </td>
  </tr>
</table>

### 4. 置顶紧凑模式与 macOS 原生体验

- **置顶紧凑模式与顶栏双击切换**：双击主窗口顶部空白区域（或点击右上角切换按钮）即可在 **完整模式**（`400 × 700`）与 **紧凑模式**（约 `400 × 86` 两行悬浮条）之间平滑切换；置顶开关独立控制，自动跟随 macOS 普通桌面空间。无需展开大窗即可拉出项目、分支、远端同步、文件勾选、自定义动作与运行服务抽屉。
- **操作反馈**：完整模式在底栏上方显示简短回执，紧凑模式沿用现有状态行。较长的错误可点开查看详情，不会打开操作会话抽屉。
- **顶部状态栏后台常驻**：点红叉关闭主窗口时自动隐藏至顶部状态栏并收起 Dock 图标，进行中的任务与本地运行服务持续运行；点击菜单栏鲸鱼弹出状态小窗，直达运行中服务日志或一键 **停止**，并按优先级展示各仓库状态（超过 5 个仓库自动折叠干净工作区）。
- **自适应主题、IDE 直达与静默更新**：支持 **English / 简体中文** 即时切换与 **跟随系统 / 深色 / 浅色** 外观（冷启动跳跃小鲸鱼、主工作台、状态栏弹窗与运行日志窗全程同步），自动识别外部 IDE、仅在窗口失焦且需人工处理时发送 macOS 通知，并在 **设置 → 关于与更新** 提供 Ed25519 签名校验的应用内更新。手动检查会等待已在进行的自动检查，并显示结果。

<table>
  <tr>
    <td align="center" valign="middle" width="50%">
      <img src="assets/screenshots/zh/compact-bar.png" alt="Picket 置顶紧凑模式两行悬浮条：展示运行服务快捷入口、停止按钮、C-Push Split Button 与展开/置顶/设置工具栏" width="360" /><br />
      <sub><strong>置顶紧凑模式</strong> · 两行悬浮条（<code>400 × ~86</code>），集成运行服务与 Split Button</sub>
    </td>
    <td align="center" valign="middle" width="50%">
      <img src="assets/screenshots/zh/compact-drawer.png" alt="Picket 置顶紧凑模式展开运行服务快捷抽屉" width="360" /><br />
      <sub><strong>快捷抽屉</strong> · 无需展开大窗即可启停服务、勾选文件、切分支/动作或拉取变基</sub>
    </td>
  </tr>
</table>

---

## 典型使用流程

1. **打开仓库**：启动 Picket 并添加本地 Git 仓库，关联工作树与外部编辑器改动会自动热更新。
2. **确认范围**：正常变更默认勾选；取消勾选暂不提交的文件、切到 **目录树视图** 按目录批选，或把本机调试改动拖入 **本地保留**。双击文件可在首选 IDE 中查看 Diff。
3. **启停服务或补充要求 *（可选）***：切到 **运行** 视图启停本地服务，点 **C-Push** 旁的提示词图标补充临时约束，或通过 Split Button 切换自定义按钮。
4. **一键执行**：点击 **C-Push**（或当前自定义按钮），Picket 自动完成拆分、提交、同步与推送，仅在需要决策、合并冲突或重试推送时提醒。

---

## 支持的模型提供商与外部 IDE

### 模型提供商

每个供应商连接只需配置一次接口地址与 API Key，即可拉取远端模型列表并按需添加多个子模型。

| 提供商 | 默认接口格式 | 说明 |
| --- | --- | --- |
| **Anthropic** | Anthropic Messages (`/v1/messages`) | API Key 隔离存放于 `~/.picket/credentials.json`（`0600`） |
| **OpenAI** | OpenAI Responses (`/responses`) | 同时支持 Chat Completions |
| **DeepSeek** | OpenAI Chat Completions (`/chat/completions`) | API Key 隔离存放于 `~/.picket/credentials.json`（`0600`） |
| **Ollama（本地）** | OpenAI Chat Completions (`/chat/completions`) | 连接本地服务（如 `http://127.0.0.1:11434/v1`），无需 API Key |
| **自定义兼容** | 可自由选择 | 支持 OpenAI Chat Completions、OpenAI Responses 与 Anthropic Messages |

### 外部 IDE

macOS 下自动识别并支持按仓库独立指定首选编辑器：**IntelliJ IDEA**、**RustRover**、**WebStorm**、**Visual Studio Code**、**Cursor**。

---

## 安全与隐私

- **统一的 `~/.picket/` 本地隔离存储**：本地状态使用 `0700` 目录与 `0600` 原子写入文件；API Key 单独存放于 `~/.picket/credentials.json`（按连接 ID 索引），绝不写入 `models.json`、会话历史、日志或前端状态。
- **触控 ID / 系统密码查看密钥**：查看已保存的完整 API Key 必须通过 macOS **触控 ID** 或系统登录密码验证，且在 30 秒后或窗口失焦时自动隐藏并清除内存。
- **零隐式凭据**：首次启动处于零仓库、零模型的干净状态，绝不读取 Shell 环境变量中的 API Key 或外部开发工具登录态。
- **原生 Rust 受控执行**：所有 Git 写入、文件编辑与本地校验命令均由 Rust 桌面层核验执行，模型无法对仓库运行任意 Shell 命令。
- **复用现有本地认证**：推送、拉取及 `gh` / `glab` 操作直接复用你本机已有 Git/CLI 登录态，无需额外登录第三方账号。

---

## 安装与源码构建

> **系统要求**：**macOS 14.0+（Apple Silicon / `arm64`）**。

### 方式一：下载内测安装包

前往 [GitHub Releases](https://github.com/dpbs-715/Picket/releases) 下载最新 `.dmg` 安装包。打开镜像后，沿窗口中的箭头将 Picket 拖入「应用程序」。内测包采用 Ad-hoc 签名，首次启动前执行一次：

```bash
xattr -dr com.apple.quarantine /Applications/Picket.app
```

### 方式二：从源码运行与打包

**构建环境**：
- macOS 14.0+（Apple Silicon / `arm64`）与 Xcode Command Line Tools（`xcode-select --install`）
- [Node.js](https://nodejs.org/) `24.17.0` 与 [pnpm](https://pnpm.io/) `10.28.1`
- 通过 [rustup](https://rustup.rs/) 安装的 Rust `1.100.0`（版本固定于 [rust-toolchain.toml](rust-toolchain.toml)）

```bash
git clone https://github.com/dpbs-715/Picket.git
cd Picket
pnpm install --frozen-lockfile

# 桌面开发模式启动
pnpm desktop dev

# 构建独立 macOS .app 应用包
pnpm desktop build
```

打包产物位于 `src-tauri/target/release/bundle/macos/Picket.app`。

---

## 架构与开发

基于 **Tauri 2（Rust）**、**React 19 + TypeScript** 与独立的 **Pi Core** 侧车进程构建：

- `src/` — React 工作台界面、紧凑模式、状态栏弹窗、独立运行日志窗口与 `src/desktop/` 类型化 IPC 封装。
- `shared/` — 共享通信协议与 Rust 生成的 TypeScript 契约（`shared/generated/`，通过 `pnpm protocol:sync` 同步）。
- `agent/` — 随包 Pi Core 侧车运行时、执行策略配置、工具循环护栏与内置 Git 技能。
- `src-tauri/` — 原生 Rust 桌面协调层，负责 Git 读写、统一动作会话、本地 Run 进程组、窗口动效、状态栏托盘、凭据隔离与签名更新。

常用校验命令（完整架构说明与开发不变量请参阅 [AGENTS.md](AGENTS.md)）：

```bash
pnpm check                  # 协议一致性校验、TypeScript 类型检查、Vitest、Rust fmt/clippy 与单测
pnpm ui:verify              # 无头 Chrome 界面交互与布局回归套件
pnpm package:verify --ui    # 针对打包后的 macOS .app 执行端到端真机验证
```

## 开源协议

基于 [MIT License](LICENSE) 开源。
