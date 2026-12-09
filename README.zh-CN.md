<p align="center">
  <img src="src-tauri/icons/icon.png" alt="Picket" width="88" height="88" />
</p>

<h1 align="center">Picket</h1>

<p align="center">
  <strong>一款独立的 macOS 应用，用于管理 Git 仓库、提交和推送代码，以及运行本地服务。</strong>
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  macOS 14+（Apple Silicon） · MIT 协议 · 中英双语 · 跟随系统 / 深色 / 浅色主题
</p>

---

勾选要提交的文件，点击 **C-Push**。Picket 会把改动拆成符合 Conventional Commits 规范的多次提交，生成提交说明并推送。

用 **自定义按钮** 运行重复的 Git 流程，或切到 **运行**，集中启停本地服务和查看日志。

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
| **Git** | 通过 **C-Push** 拆分提交、保留仅本机使用的文件、管理分支和工作树 |
| **操作** | 代码审查、可复用的 **自定义按钮**、内置 Git 技能 |
| **本地服务** | 扫描项目命令、启停服务、追踪实时日志 |
| **macOS** | 悬浮 **紧凑模式**、窗口置顶、状态栏控制 |

---

## 核心能力

### 1. 精确范围 C-Push 与 Git 安全保障

- **一键 C-Push**：按需分析勾选文件的差异，自动拆分为 Conventional Commits、生成简洁提交说明并推送，仅在真正需要你拍板时停下询问。点击 **C-Push** 旁的提示词图标可随手补充临时约束（如“仅本地提交不推送”）。
- **零 `.git/index` 污染**：勾选文件只决定本次提交范围，绝不暗中执行 `git add` 或 `git reset`。部分暂存文件默认仅提交已暂存区块，未勾选的已暂存文件与 IDE 未暂存草稿逐字节原封不动。
- 在父仓库的变更列表中，可以单独勾选**已暂存的子模块指针**并用 C-Push 提交。子模块指针默认不勾选，`.gitmodules` 有自己的勾选框。
- **本地保留（Local Keep）**：拖拽或右键将本机调试修改（如 `.env.local`）移入 **本地保留** 分组，在同仓库所有工作树中自动排除出 **全选**、**C-Push** 与自定义动作——不改 `.gitignore`、`.git/info/exclude`，也不碰 `skip-worktree` 或 `assume-unchanged`。如果只有 **本地保留** 改动，且目标分支不会改动这些路径，就能直接切换并原样保留改动，不需要 stash。目标分支也改了同一文件时，Picket 会提示具体文件并停止切换。
- **仓库切换**：仓库名下方显示切换后会进入的分支。左侧勾号标记当前仓库；如果对应工作树有 **本地保留** 之外的未提交文件变更，右侧会显示圆点。完整和紧凑模式下，滚动条贴着菜单右边缘，悬停变宽时，仍能点击行尾的 **⋯** 按钮。点击 **⋯** 默认向右下方展开菜单，空间不足时会避让窗口边缘。菜单可在 Finder 中打开所显示的工作树、复制其路径，或从 Picket 移除仓库。点击移除后无需二次确认，也不会删除本地文件、工作树或项目设置。移除完成后底栏立即提示，即使移除的是最后一个仓库；重新打开仓库时不会再显示旧提示。移除前须先处理完该仓库在 Picket 中的 Git 任务，并停止 Picket 启动且仍在运行的服务。
- **常用仓库与分支**：完整和紧凑模式的切换列表都会把用得多的排在前面；次数相同时，最近使用的优先，没用过的保留原顺序。在 Picket 中打开或切换仓库、切换分支会积累记录，重启后仍保留在本机。后台刷新和切换失败不计数。
- **提交历史**：在完整模式的 Git 视图，点击刷新旁边的提交历史图标。提交历史和服务日志在同一个独立窗口中分标签显示。默认查看当前分支，也可单独查看其他本地分支或远端跟踪分支。可在选定分支的提交图中按说明或哈希搜索，再到配置的 IDE 对比历史版本，不会切换分支或改动工作区。切换分支或提交时，旧内容淡出、新内容淡入，栏位不会移动。
- **清爽工作区视图与受控同步**：支持 **平铺列表**（统一行高，第二行显示目录或「根目录」）、**目录树视图**（目录级三态勾选）、IDEA 风格本地/远程分支与关联工作树菜单（本地分支图标与远程一级目录对齐；远程分支按 `/` 前缀折叠分组，同级文件夹仍按名称排在前面，同组分支按使用情况排序；外部改动自动同步）、无损 **拉取并变基**、推送失败 **仅重试推送**（绝不重复提交），以及显式授权的 Agent 冲突解决或外部 IDE 接管对账。**同步状态**区分未提交的文件改动和待推送的提交，仅依据本机记录的计数会明确标注。工作区干净时，完整模式的 Git 视图只在中间显示「没有未提交的改动」，右侧保留提交历史和刷新按钮。

### 2. 统一动作引擎、自定义按钮与 Git 技能

- **浮层消息抽屉**集中展示 **C-Push**、**自定义按钮** 和 **拉取并变基** 的进度和结果。写入提交时，进度条按已完成的提交数和 C-Push 计划总数显示；总数不确定时，只显示当前步骤。推送失败后，点 **查看推送失败** 打开抽屉；抽屉里的 **重试推送** 只发送已有提交，不会重复提交。代码审查发现可直接跳到 IDE，动作结果下方的 Issue 和 PR/MR 链接会用系统默认浏览器打开，也可以在抽屉里追问。GitLab 链接若使用内网短主机名，且项目有唯一匹配的 HTTP(S) 远端地址，Picket 会用该地址打开，并保留查询参数和评论定位。
- **自定义按钮**可在完整或紧凑模式的底栏切换，工作区干净时也能运行。可以自己编写，也可以让 Picket 生成，并选择要同步到哪些仓库。发起新的 `submit` 时，不会沿用已完成任务或其他分支的清理记录。
- **操作确认**在 **设置 → 通用** 中可选 **询问**、**自动** 或 **免确认**。自动模式会直接执行常规步骤，高风险命令需要确认。确认卡会先显示要做什么、在哪里执行。Picket 会拦截强制推送和破坏性重置。
- **项目工具**。自定义按钮执行项目检查和脚本时，使用本机登录 Shell 的命令搜索路径（`PATH`），不导入其他 Shell 变量，也不会自动安装缺失的项目工具。会话日志会提示找不到的命令和退出码，不保存命令的原始输出。
- **Git 与平台工具**复用本机 `gh` 和 `glab` 登录态。同一次 GitLab 动作共享远端主机及端口的认证结果，使用兼容的 `glab` 参数查询 Issue 和 MR，并保留评审评论的 Markdown 换行。Picket 在隔离工作树中按本次勾选的文件执行 `submit`。提交合并回原分支后，Picket 会把已记录的格式化改动与实际提交和远端合并目标核对，完全一致才备份并清理；后续未提交的草稿仍然保留。两段合并和 Issue 关闭已有记录时，动作超时后可点 **继续清理**，由 Picket 核实合并并完成剩余清理，无需调用模型。消息抽屉区分模型超时和任务累计等待上限，并记录工具被拦截的原因。内置 `create-issues` 和 `submit` 为新 Issue 的关联分支自动起名时，默认用简短英文（如 `42-fix-login-timeout`），不受提交语言设置影响。可在 **设置 → 技能** 管理 8 个内置 Git 技能；已同步的版本优先于内置版本。

<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/screenshots/zh/workbench-light.png" alt="Picket 浅色主题：展示目录树视图与自定义按钮 Split Button 切换菜单" width="360" /><br />
      <sub><strong>浅色主题与自定义按钮</strong> · 目录树视图与底栏 Split Button 切换器</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/screenshots/zh/workbench-run.png" alt="Picket 本地运行服务视图：展示运行中置顶区块、Spring Boot 与 Vite 端口胶囊、折叠分组、共享环境变量与命令扫描" width="360" /><br />
      <sub><strong>本地运行服务</strong> · 运行中置顶、可点击端口胶囊、折叠分组与命令扫描</sub>
    </td>
  </tr>
</table>

### 3. 本地运行服务与独立运行日志窗口

- **Git 和运行视图**各自独立。在 **运行** 中启停开发服务、API 和脚本无需模型，也可以查看最新日志或打开本地端口。删除仍有服务运行的命令时，确认「停止并删除」后才会停止服务并移除命令。
- **常用运行命令**：完整和紧凑模式都把成功启动或重启次数多的命令排在前面；次数相同，最近启动的优先。保留原来的分组顺序和「正在运行」置顶，使用记录按仓库保存在本机，重启后仍有效。
- **Picket 扫描**可从 npm/pnpm 工作区、Maven、Gradle、Cargo、Go 等单模块或多模块项目中发现运行命令。没配置模型时仍可打开扫描窗口，选择 **配置模型** 或 **手动添加**。可以按分组和筛选查找命令。新建或编辑命令时，可以选择已有分组、直接输入新分组名，也可以留空。
- **Shell 环境与进程清理**。服务继承本机登录 Shell 的环境，支持仓库共享变量和单条命令覆盖。停止服务或退出 Picket 时会回收子进程。
- **独立运行日志窗口**也承载提交历史标签。服务标签优先显示服务名，选中后可查看命令、打开本地链接、清空日志或停止服务。窗口缩至最小时，工具栏会缩小留白，过长的链接仍可横向滚动，为日志输出留出空间。重复的空白进度输出会合并，不会挤掉有内容的日志。每个进程最多保留最近 2,000 行，同时限制总大小。向上滚动时不会被新日志拉回底部，点击底部的 **跳到最新** 可恢复跟随。关闭日志标签不会停止服务。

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

- **原生窗口按钮**。完整模式和紧凑模式下，macOS 的关闭、最小化和全屏按钮都与仓库入口和工具栏垂直居中对齐。横向拖动主窗口边缘时，三个按钮也会保持对齐。
- **紧凑模式**。双击顶栏空白处或点击工具栏切换成两行悬浮条。仍可拖动顶栏移动窗口，但不能拖动边缘或角落调整大小。可独立置顶，也能直接从抽屉切分支、勾选文件或控制服务。
- **操作反馈**：完整模式的短回执、警告和错误居中显示在模型和操作按钮之间，不挤动消息抽屉。点警告或错误可看详情；需要时可直接点 **模型设置**。Git 状态读取失败只在 Git 视图说明，不再在底栏重复报错。目录未初始化 Git 时可重新选择目录并确认初始化；其他读取问题可重试或查看 **技术详情**。紧凑模式仍在运行和 C-Push 按钮旁单行显示反馈，详情按需展开。完整和紧凑模式的「查看进度」按钮悬停时只稍加深底色，文字颜色不变。
- **状态栏控制**。关闭主窗口后，进行中的任务和本地服务会继续运行。仓库名下方显示分支和工作区或任务状态；右侧单独显示按本机记录待推送或待拉取的提交数。点开顶部状态栏图标也可以打开日志或停止服务。
- **外观和更新**。支持中英文切换，以及跟随系统、深色和浅色外观。在支持原生液态玻璃的 macOS 26 或更高版本上，未保存过这项设置时默认开启「液态玻璃」，可在 **设置 → 通用** 更改。完整和紧凑模式都使用通透玻璃和轻模糊，底色沿整窗轻柔过渡，保持文字和底栏控件清晰。本地保留融入同一块玻璃，按钮指令只在入口处加胶囊底色。设置、模型配置、自定义按钮和运行命令页面也共用玻璃底。项目、模型与动作选择使用带细亮边的通透雾面，紧凑模式抽屉也沿用这一材质。进度、提问和结果共用的消息抽屉是一整张圆角雾面，和底栏之间留有间距；输入框和删除类确认框保留实底。运行日志和提交历史窗口跟随同一开关，正文背后留有更厚的衬色。开启系统的「减少透明度」或「增强对比度」时恢复实底。Picket 会和外观主题一起记住你的选择。不支持液态玻璃的 Mac 继续使用实底。可在 **设置 → 关于与更新** 安装经过签名验证的更新。只有拿到更新包总大小后，才会显示下载进度条。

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

1. 选择 **打开本机仓库…** 并选中一个文件夹。如果还没有初始化 Git，可以点 **初始化并打开**，也可以取消并保持原样。你也可以在仓库切换器或空白工作台选择 **新建本地仓库…**，再在 macOS 目录面板中点击 **新建文件夹**。初始化不会修改、暂存或提交现有文件。使用 C-Push 前，在 **设置 → 模型** 中添加模型。
2. 勾选要提交的文件。本机专用的改动可以放进 **本地保留**。双击文件可在 IDE 查看差异。
3. 点击 **C-Push** 或选择 **自定义按钮**。需要给这次操作补充要求时，点击提示词图标。

新建本地仓库不会创建远程仓库。没有配置远程时，点顶部的 **绑定远程…**，粘贴已有仓库的 HTTPS 或 SSH 地址。点 **绑定** 只保存地址，不上传提交。如果地址已保存、但暂时读不到 Git 状态，点 **刷新远程状态**，不需要重新绑定。Picket 打开期间，收起表单或切换工作树会保留原工作树的地址草稿和错误提示。

C-Push 执行到推送时如果还没有远程，同一个消息栏会显示推送分支，可点 **绑定并推送**。如果其他 Git 客户端已经绑定了远程，输入已有地址即可 **确认并推送**，Picket 不会覆盖它。首推只向确认过的地址和分支推送，并以已批准的提交作为分支顶端；`pre-push` 钩子仍会收到配置里的远程名和分支引用。重试时，如果远端分支已包含这笔提交，即使后来又有了新提交，也不会再推一次；重试不会重复创建提交，也不会取消勾选后来新增的改动。地址变了或不存在时，Picket 会请你重新确认。

重新打开同一个 Git 工作树会保留待继续的任务。如果在原文件夹重新初始化了另一个仓库，Picket 会保留提示词草稿，但不会沿用旧任务和授权。重启后再试旧任务，也不会清空已保存的提示词。

---

## 支持的模型提供商与外部 IDE

### 模型提供商

每个供应商连接只需配置一次接口地址与 API Key，即可拉取远端模型列表并按需添加多个子模型。打开「新增模型」表单时，光标会自动进入「模型 ID」输入框。删除连接前会提示将移除多少个子模型，以及是否包含当前使用的模型。

| 提供商 | 默认接口格式 | 说明 |
| --- | --- | --- |
| **Anthropic** | Anthropic Messages (`/v1/messages`) | |
| **OpenAI** | OpenAI Responses (`/responses`) | 同时支持 Chat Completions |
| **DeepSeek** | OpenAI Chat Completions (`/chat/completions`) | |
| **Ollama（本地）** | OpenAI Chat Completions (`/chat/completions`) | 连接本地服务（如 `http://127.0.0.1:11434/v1`），无需 API Key |
| **自定义兼容** | 可自由选择 | 支持 OpenAI Chat Completions、OpenAI Responses 与 Anthropic Messages |

### 外部 IDE

查看差异或跳转到审查意见对应的代码时，可以打开外部 IDE。Picket 会自动识别已安装的 **IntelliJ IDEA**、**RustRover**、**WebStorm**、**Visual Studio Code** 和 **Cursor**，并支持为每个仓库选择首选编辑器。

---

## 安全与隐私

- **本地存储**。配置保存在 `~/.picket/`，API Key 单独存放在 `~/.picket/credentials.json`。
- **查看密钥**需要触控 ID 或 macOS 登录密码。完整密钥将在 30 秒后或窗口失焦时隐藏。
- **模型凭据单独配置**。首次启动时仓库和模型列表为空。Git 和平台操作复用你已有的本机登录态。
- **受控的命令执行**。Git 写入、文件编辑和本地命令由 Rust 桌面层校验。

---

## 安装与源码构建

> **系统要求**：**macOS 14.0+（Apple Silicon / `arm64`）**。

### 方式一：下载内测安装包

从 [GitHub Releases](https://github.com/dpbs-715/Picket/releases) 下载并打开 DMG，把 Picket 拖入「应用程序」。内测包使用临时签名，首次启动前需要在终端执行下面的命令。

```bash
xattr -dr com.apple.quarantine /Applications/Picket.app
```

### 方式二：从源码运行与打包

先安装以下工具。
- Xcode 命令行工具（`xcode-select --install`）
- [Node.js](https://nodejs.org/) `24.17.0` 与 [pnpm](https://pnpm.io/) `10.28.1`
- 通过 [rustup](https://rustup.rs/) 安装的 Rust `1.100.0`（版本固定于 [rust-toolchain.toml](rust-toolchain.toml)）

```bash
git clone https://github.com/dpbs-715/Picket.git
cd Picket
pnpm install --frozen-lockfile
pnpm desktop dev
```

运行 `pnpm desktop build` 可生成 `src-tauri/target/release/bundle/macos/Picket.app`。

---

## 架构与开发

基于 **Tauri 2（Rust）**、**React 19 + TypeScript** 与独立的 **Pi Core** 侧车进程构建。通用 React 控件使用 [shadcn/ui](https://ui.shadcn.com/)，沿用 Picket 的桌面主题：

- `src/` — React 工作台界面、紧凑模式、状态栏弹窗、独立运行日志窗口与 `src/desktop/` 类型化 IPC 封装。
- `src/ui/theme/` — 共用的桌面配色和玻璃材质。网页视图和原生窗口从 `shared/desktop-canvas.json` 读取同一套底色和托盘圆角。原生外观由 `src-tauri/src/window_motion/appearance.rs` 统一更新，托盘和日志窗只读取结果。
- `src/ui/shadcn/` — 基于 shadcn/ui 的 Base UI 组件，包括选择器、标签页、菜单、对话框、进度条和空状态。Run 列表、扫描结果和 Git Log 共用搜索控件。点击搜索框里的清除按钮后，焦点回到输入框。按钮的操作提示可在悬停或键盘聚焦时显示。问答单选、供应商和 Run 图标选择支持方向键。
- `shared/` — 共享通信协议与 Rust 生成的 TypeScript 契约（`shared/generated/`，通过 `pnpm protocol:sync` 同步）。
- `agent/` — 随包 Pi Core 侧车运行时、执行策略配置、工具循环护栏与内置 Git 技能。
- `src-tauri/` — 原生 Rust 桌面协调层，负责 Git 读写、统一动作会话、本地 Run 进程组、窗口动效、状态栏托盘、凭据隔离与签名更新。

开发约定见 [AGENTS.md](AGENTS.md)。按需运行下面的检查。

```bash
pnpm check                  # 协议一致性校验、TypeScript 类型检查、Vitest、Rust fmt/clippy 与单测
pnpm ui:verify              # 无头 Chrome 界面交互与布局回归套件
pnpm package:verify --ui                # 原生应用冒烟测试，默认用实底
pnpm package:verify --ui --liquid-glass # 在支持的 macOS 上也验证原生液态玻璃
```

## 开源协议

基于 [MIT License](LICENSE) 开源。
