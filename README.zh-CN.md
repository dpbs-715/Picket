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
      <img src="assets/screenshots/zh/workbench-main.png" alt="Picket 主工作台：展示 Git/运行双视图切换、精确范围勾选、本地保留、补充要求与一键 C-Push" width="360" /><br />
      <sub><strong>主工作台</strong> · 精确范围勾选、本地保留、补充要求与一键 C-Push</sub>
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

- **一键 C-Push**：仅分析已勾选文件的差异，自动拆分为 Conventional Commits、生成简洁提交说明并推送，只在真正需要你做决定时停下询问。点击 **C-Push** 旁的图标可以填写本次补充要求（如“仅本地提交不推送”）。
- **零 `.git/index` 污染**：勾选文件只决定本次提交范围，绝不暗中执行 `git add` 或 `git reset`。部分暂存文件默认仅提交已暂存区块，未勾选的已暂存文件与 IDE 未暂存草稿逐字节保持原样。
- **本地保留（Local Keep）**：将本机调试修改（如 `.env.local`）移入 **本地保留**，在同仓库所有工作树中自动排除出 **全选**、提交和代码审查范围——不改 `.gitignore`、`.git/info/exclude`，也不碰索引标记。
- **分支、工作树与子模块**：仓库和分支列表按使用频率排序；支持搜索本地/远程分支和关联工作树、创建或移除工作树、本地合并，以及独立于 `.gitmodules` 勾选子模块版本更新。在分支菜单中点击**获取更新**即可执行；有多个远程仓库时，选中一个即执行。分支菜单保持打开，云朵图标在获取期间变为旋转的加载图标，结束后恢复。
- **领先、落后提交数**：打开或切换项目、切换工作树或分支、回到主窗口时，Picket 先显示本地改动，再只检查当前分支跟踪的远程分支。启动时恢复的当前项目也会检查。完整模式和紧凑模式下，获取成功后 30 秒内不重复检查。
- **远程分支列表**：打开分支菜单时，自动刷新当前分支跟踪的远程仓库，成功后 60 秒内不重复获取。只有一个远程仓库时直接刷新其列表；有多个且当前分支没有跟踪目标时，由你手动选择。手动点击**获取更新**不受上述间隔限制。
- **不在后台轮询**：只在上述操作发生时检查，仓库忙碌时跳过，不自动拉取、合并或变基。离线时保留本地记录，获取失败 10 秒后再次触发即可重试。
- **工作区视图、提交历史与安全恢复**：支持 **平铺列表** 和三态 **目录树视图**，在 **提交历史** 中浏览分支记录并在 IDE 中查看历史差异，支持无损 **拉取并变基** 以及推送失败后的 **仅重试推送**（绝不重复提交）。如果远程地址或上游分支发生变化，Picket 会保留本地提交，恢复原推送目标后才能重试。

### 2. 自定义按钮、代码审查与 Git 技能

- **补充要求**：点击 C-Push 或自定义按钮后，输入框立即锁定。任务未能启动时保留草稿，启动后原文移到消息抽屉，可展开查看或复制。重试同一任务时保留原要求，新任务不会自动沿用。执行失败或取消后，点击「重新使用」可将原文填回空白输入框，不会自动执行。
- **拉取失败时的处理**：主动执行「拉取并变基」失败时，消息抽屉会显示原因。紧凑模式下点击状态即可查看。选择「让 Picket 处理」，会带着报错和分支信息开启 Pi Core 会话，也可以选择自己处理。模型可以查看 Git 状态、向你提问，并在你确认后尝试拉取。它不能提交、推送或覆盖与远端改动重叠的草稿。已经进入变基的冲突仍可选择让 Agent 合并、手动合并或中止。
- **统一消息抽屉**：在一处跟踪 **C-Push**、**自定义按钮** 和 **拉取并变基** 的进度与结果。代码审查问题可直接跳转至 IDE，Issue / PR / MR 链接在默认浏览器打开，也可在抽屉中原位追问。
- **命令输出**：Git、平台 CLI、项目命令和隔离 Shell 的短输出会完整返回给 Agent，长输出默认展示开头和结尾。Agent 可在本次任务中用 `read_command_output` 分段查看或搜索标准输出、错误输出，不必为找日志重跑命令。对于能识别的项目命令错误，Picket 会告诉 Agent 在保留的输出中查看哪一行。时间线只显示简短原因或 CLI 返回的 HTTP 错误状态码，不展示原始日志。即使达到保留上限，Picket 也会继续读取两个输出流。脱敏记录仅临时保留（每个流最多 8 MiB，每次任务最多 64 MiB 或 128 条），缺失片段会标明，较早记录可能过期。Git 权限和「运行」实时日志不变。
- **合并命令帮助**：Picket 引导 Agent 复用 CLI 能力检查结果。单独执行 `glab mr merge --help`、`glab mr approve --help` 或 `gh pr merge --help`（也可用 `-h`）时，按只读查询处理，时间线明确标注帮助参数。实际合并和 GitLab 审批仍需提供已审查提交的完整 SHA。
- **审查验证**：Picket 引导 Agent 优先运行项目已有测试，合并同类验证，只在确认检查对象一致时复用结果。时间线显示命令用途，解释权限不足等已识别的错误，不展示内联脚本或原始输出。长任务会保留最近 30 步，另外 30 条记录优先保留早期失败步骤。
- **可复用的自定义按钮**：在完整或紧凑模式的底栏随时切换（工作区干净时也能运行）。支持用自然语言或技能命令编写，也可以由 Picket 协助生成，并同步到指定仓库。提交到隔离工作树时，Agent 可以带上本次已授权的文件修改或格式化结果，无需重新勾选。之后在 IDE 里写的新内容不属于这次授权。
- **内置 Git 技能与平台 CLI**：在 **设置 → 技能** 中管理 8 个内置 Git 技能（含创建 Issue 与独立工作树 `submit` 提交流程），直接复用本机 `gh` 和 `glab` 登录态。
- **向更新的分支提交**：所选文本改动与目标分支冲突时，可以选择「让 Picket 解决并继续」或暂停手动检查。如果只有一处冲突，且双方在同一位置插入不同内容，也可直接指定顺序。一次授权只覆盖本组列出的冲突，遇到业务取舍时 Agent 可以再问你。Picket 保留非冲突内容，重新核对改动后将整组转入隔离工作树，不改写原草稿。部分暂存的文件只转移已暂存的改动。中断后可在消息面板补充要求，重新核对进度；冲突授权不会沿用。
- **长任务与断点**：自定义动作初始可累计等待模型 10 分钟。每个新记录的隔离提交和完成两阶段合并后的联合清理各增加 5 分钟，累计最多 30 分钟。执行本机工具、等待用户选择时暂停计时；模型连续 2 分钟无响应的保护仍然有效。接近上限时，Picket 会在下一个工具调用结束时保存进度并提醒 Agent 收尾；重复查询或重复记录断点不会延时。
- **评审修复后续跑**：原提交和追加修复的快照分别保存，不作为新的提交授权。两阶段任务中断时，若已记录的合并请求覆盖原选区，切回后即使多了草稿，也可只继续晋级和清理，不会把新草稿一并提交。Picket 会重新核对工作树、修复历史、远端提交和文件现状。清理受阻时保留恢复所需的工作树，符合条件时提供「继续清理」或「保留文件和分支」，不再直接显示全部完成。
- **两阶段合并后的清理**：执行 `submit to <第一目标> then <最终目标>` 时，Picket 会核对两个远端分支都包含本次提交，再清理本地重复改动。若需保留草稿，结果会同时显示已核实的合入分支和跳过本地同步的原因。Agent 根据 Git 现状决定如何收尾，可请求快进原分支、移除临时工作树或安全删除对应的开发分支。Picket 在写入前核对工作区、草稿和提交版本，分别返回工作树和分支的处理结果。遇到阻碍时，Agent 能在本次执行中继续排查；任务结束后不会再自动快进或删分支。点击「继续清理」会重新检查剩余的本地任务，不会重复删除已处理的远端分支。
- **临时测试产物**：在已经核验的提交工作树中，与已跟踪的 `pom.xml` 同级、被 Git 忽略的 `target/` 目录内容和 `.flattened-pom.xml` 可随工作树移除。对于测试日志等其他忽略文件，Picket 会在项目命令通过独立的绝对路径参数指定临时工作树或其中的文件时，比对执行前后的文件。即使测试失败，新产生且之后未改动的普通文件也会先备份到 `~/.picket/worktree-backups/`，核验备份后再清理。时间线会显示备份位置。每个工作树最多备份 128 个文件，单个不超过 8 MiB，合计不超过 32 MiB。遇到无法核实来源的文件（包括旧任务留下的日志）、后续修改、敏感路径、本地保留文件、链接或备份失败时，Picket 会停止清理，列出阻塞原因和示例路径，供你核对后重试。
- **基线验证**：Agent 可以用 `git worktree add --detach` 在系统临时目录下新建独立的验证工作树，在同一任务中检查并请求安全移除，不必等提交工作树清理完毕。Picket 会重新核对工作树归属、提交版本和文件状态，不接管已有目录，也不会在 Agent 结束后自动删除验证工作树。
- **复审补修**：你同意补修后，Picket 可复用原有的 `submit` 隔离工作树。只有本次勾选并指定传入的文件可以提交，部分暂存的文件只传入暂存内容。如果工作树、分支或已审查的提交号不匹配，或存在冲突的草稿，Picket 会停止并保留现场。
- **技能同步**：已启用的技能校验失败时，保留整套旧版。未启用且不兼容的技能会标为**不可用**，悬停或用键盘聚焦可查看原因。普通相对链接不能超出技能目录。通过 `{{REPO_ROOT}}/rules/` 明确引用的 Markdown 规则及其链接到的规则文档会从同一提交一并同步。规则中的 `generated/<名称>/SKILL.md` 链接只能访问已启用的技能，不读取本机的生成文件。
- **自定义动作自主执行**：启动动作后，Agent 在已授权范围内直接执行命令和写入，包括任务要求的推送及经核验的清理，不再逐条弹窗。原「操作确认」设置已移除，旧配置不再生效。业务取舍、解决冲突、安装 CLI 和覆盖已有的 Git 忽略输出仍需你确认。未选草稿、本地保留文件和破坏性 Git 操作的保护不变。
- **项目工具与恢复**：Agent 可以只读查询 reflog，在本次新建的隔离工作树里按明确路径暂存已转入的文件。`git commit -m` 与提交工具使用相同的整组校验。清理可从匹配的历史任务找回工作树路径和文件快照，不会继承提交权限。证据不明确或文件已变更时会停止清理或保留相应草稿。项目脚本使用本机登录 Shell 的 `PATH`，文本管道在隔离环境中离线执行。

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

### 3. 本地运行服务与独立日志窗口

- **无需模型即可管理服务**：在 **运行** 视图启停、重启开发服务、API 和脚本，支持可点击本地端口、按使用频率排序和折叠分组。
- **项目命令扫描**：自动扫描 npm/pnpm 工作区、Maven、Gradle、Cargo、Go 等单模块或多模块项目中的可运行命令，也支持手动添加与分组。
- **Spring Boot 环境**：展开 Maven 或 Gradle 服务，可多选从该服务 `application-*` 和 `bootstrap-*` 配置文件名中识别的环境，每项单独添加为一条命令。默认「跟随项目」，由 Spring 根据项目配置和环境变量决定。识别到配置不代表对应环境可连接。
- **保留扫描结果**：再次打开时显示当前工作树上次成功的扫描结果，重启 Picket 后也可复用。项目变化后可点「重新扫描」刷新；取消或失败时保留上次结果，不会改动已保存的命令。
- **Shell 环境与进程清理**：继承本机登录 Shell 环境，支持仓库共享变量与单条命令覆盖；停止服务或退出 Picket 时自动回收整个进程组。
- **独立运行日志窗口**：与 **提交历史** 共用独立多标签窗口，支持 **⌘F** 筛选日志、向上翻阅历史输出时不抢焦点，关闭日志标签不会停止正在运行的服务。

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

### 4. 紧凑模式与 macOS 原生体验

- **置顶紧凑模式**：折叠为两行悬浮条并可独立置顶，通过快捷抽屉直接切分支、勾选文件、选动作或启停服务。
- **状态栏常驻控制**：关闭主窗口后，进行中的任务和本地服务继续在后台运行；在顶部状态栏即可查看多仓库状态、打开日志或停止服务。
- **切换动效**：切换 **Git / 运行**、设置选项、自定义按钮创建方式和日志标签时，选中色块会拉伸、滑动并轻轻回弹，内容立即切换。开启 macOS 的“减弱动态效果”后，选中色块直接就位。
- **原生外观与签名更新**：支持中英双语、跟随系统 / 深色 / 浅色外观，macOS 26+ 支持原生 **液态玻璃**（自动遵循系统“减少透明度”和“增强对比度”设置），并在 **设置 → 通用 → 版本** 提供经签名验证的应用内更新。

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

1. **打开、新建或克隆仓库**：打开本机目录（必要时可初始化 Git）、新建本地仓库，或复用本机 Git 凭据从 HTTPS / SSH 地址克隆；随时可通过 **绑定远程…** 关联远程仓库。
2. **配置模型（用于 AI 功能）**：在 **设置 → 模型** 中添加供应商连接即可启用 **C-Push** 与 AI 自定义按钮。本地运行服务和常规 Git 操作无需配置模型。
3. **选择提交范围**：勾选要提交的文件，把仅本机使用的改动放进 **本地保留**，双击文件可在 IDE 中查看差异。
4. **提交或运行**：点击 **C-Push**（可附带临时说明）、运行 **自定义按钮**，或切换到 **运行** 管理本地服务。如果推送、变基或提交流程中途中断，Picket 会在继续前核对实时 Git 历史，确保安全重试而不重复提交。

---

## 支持的模型提供商与外部 IDE

### 模型提供商

每个供应商连接只需配置一次接口地址与 API Key，即可拉取远端模型列表并按需添加多个子模型。可在每个模型的高级设置中选择 **默认思考等级**（`关闭 / 低 / 中 / 高`，初始为 `关闭`）。若接口不支持思考参数，Picket 会自动切换为 `关闭` 继续执行。

每个模型的高级设置中都可选填 **温度**。留空时不发送 `temperature`，由服务商决定；也可以填写模型支持的 `0` 至 `2` 之间的数值。测试连接和实际任务使用同一设置。部分模型只接受 `1`，部分接口在开启思考时会忽略温度。

**C-Push** 使用当前模型的默认思考等级。新建和已有的 **自定义按钮** 默认都 `跟随模型`，也可以在编辑按钮时单独指定等级。例如，模型默认设为 `低`，代码审查按钮可以设为 `高`，生成摘要的按钮可以设为 `关闭`。这个选择会随按钮同步到其他仓库，不会修改模型设置。选回 `跟随模型` 即可恢复使用当前模型的默认等级。

| 提供商 | 默认接口格式 | 说明 |
| --- | --- | --- |
| **Anthropic** | Anthropic Messages (`/v1/messages`) | |
| **OpenAI** | OpenAI Responses (`/responses`) | 同时支持 Chat Completions |
| **DeepSeek** | OpenAI Chat Completions (`/chat/completions`) | |
| **Ollama（本地）** | OpenAI Chat Completions (`/chat/completions`) | 连接本地服务（如 `http://127.0.0.1:11434/v1`），无需 API Key |
| **自定义兼容** | 可自由选择 | 支持 OpenAI Chat Completions、OpenAI Responses 与 Anthropic Messages |

接入 [Kimi Code](https://www.kimi.com/code/docs/kimi-code/models.html) 时，选择 **自定义兼容**，填写套餐支持的模型 ID。`k3.2-flash`、`k3.1-pro`、`k3.1-pro-highspeed`、`k3` 和 `kimi-for-coding` 默认填入 1M 上下文和 128K 最大输出；`k3-256k` 和 `kimi-for-coding-highspeed` 默认填入 256K 上下文和 32K 最大输出。如果套餐只允许 `k3` 或 `k3.1-pro` 使用 256K 上下文，请在高级设置中将上下文长度改为 `262144`。

### 外部 IDE

查看差异或从审查意见跳转到代码时可直接打开外部编辑器。Picket 会自动识别已安装的 **IntelliJ IDEA**、**RustRover**、**WebStorm**、**Visual Studio Code** 和 **Cursor**，并支持按仓库设置首选编辑器。跳转到 JetBrains 编辑器中的文件或行号时，Picket 会先传入已有项目的目录，避免编辑器误把文件名当成项目名。

---

## 安全与隐私

- **本地存储**：配置保存在 `~/.picket/`，API Key 单独存放在 `~/.picket/credentials.json`。
- **手动清理**：在 **设置 → 通用 → 缓存与历史记录** 查看闲置临时文件夹和所有仓库已完成任务历史的数量与预估大小。勾选后会汇总预计可清理的大小。历史记录只统计符合清理条件的部分。确认删除历史后，对应的消息和追问上下文无法恢复，Git 提交不受影响。Picket 会保留进行中、可重试及恢复所需的任务记录。临时文件只清理有 Picket 标记且未被占用的 IDE 对比、隔离命令及命令行请求目录，不动旧版无标记目录、设置、密钥和仓库文件。清理列表、清理结果或手动检查更新的结果被遮挡时，设置页会自动向下滚动。后台检查更新不改变滚动位置。
- **受保护的密钥查看**：查看已保存的密钥需要触控 ID 或 macOS 登录密码，完整密钥会在 30 秒后或窗口失焦时自动隐藏。
- **凭据隔离**：首次启动时仓库和模型列表为空；Git 与平台操作直接复用你已有的本机登录态。
- **受控执行**：所有 Git 写入、文件编辑和本地命令均由原生 Rust 层校验后执行。

---

## 安装与源码构建

> **系统要求**：**macOS 14.0+（Apple Silicon / `arm64`）**。

### 方式一：下载内测安装包

从 [GitHub Releases](https://github.com/dpbs-715/Picket/releases) 下载并打开 DMG，把 Picket 拖入「应用程序」。内测包使用临时签名，首次启动前需在终端执行一次：

```bash
xattr -dr com.apple.quarantine /Applications/Picket.app
```

### 方式二：从源码运行与打包

前置依赖：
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

基于 **Tauri 2（Rust）**、**React 19 + TypeScript** 与独立的 **Pi Core** 侧车进程构建，通用 React 控件基于 [shadcn/ui](https://ui.shadcn.com/) 的 Base UI 组件并适配 Picket 桌面主题：

- `src/` — React 工作台界面、紧凑模式、状态栏弹窗与独立运行日志 / 提交历史窗口。
- `src/ui/` — 共用的桌面配色、玻璃材质配置（`shared/desktop-canvas.json`）及 `shadcn/` 通用控件。
- `shared/` — 桌面 IPC 与 Rust ↔ Pi 协议定义、生成绑定（`pnpm protocol:sync`）与契约样例。
- `agent/` — 随包 Pi Core 侧车运行时、执行策略、工具循环护栏与内置 Git 技能。
- `src-tauri/` — 原生 Rust 桌面协调层，负责 Git 读写、统一动作会话、本地 Run 进程组、窗口动效、状态栏托盘、凭据隔离与签名更新。

维护约定、模块边界与 CI / 发布说明见 [AGENTS.md](AGENTS.md)。请勿在同一检出目录中并行执行会触发侧车准备的命令。

在 **Actions → Check → Run workflow** 手动运行前端和 Rust 检查。推送 `v*` 标签后，发布流程会重新执行这两组检查，验证浏览器界面，构建并测试 macOS 应用，最后打包 DMG 并创建发布草稿。

```bash
pnpm architecture:check                 # 检查 TypeScript 和 Rust 模块依赖边界
pnpm perf:check                         # 选择、滚动、日志、扫描并发与本地 Git 耗时测试
pnpm protocol:check                     # 核对生成的协议绑定与 Rust 定义是否一致
pnpm check:web                          # TypeScript、架构检查与 Vitest（含侧车测试）
pnpm check:rust                         # Rust 格式、Clippy、测试与协议核对
pnpm check                              # 依次运行前端与 Rust 全部检查
pnpm ui:verify                          # 无头 Chrome 界面交互与布局回归套件
pnpm desktop build                      # 验证应用包之前先构建发布版应用
pnpm package:verify --ui                # 原生应用冒烟测试（实底模式）
pnpm package:verify --ui --liquid-glass # 在支持的 macOS 上同时验证原生液态玻璃
```

### 本地 Rust 构建空间

从源码运行 Picket 开发版时，点击 **设置 → 通用 → 缓存与历史记录 → 查看可清理项**，还会列出这份源码下已有的 `src-tauri/target/debug`、`src-tauri/target/release` 和 `src-tauri/target-smoke` 目录及其大小。这些目录只供查看，不计入清理合计。扫描不会跟随符号链接，也不会扫描你在 Picket 中打开的其他项目。文件大小与 `du` 统计的磁盘占用可能不同。

开发时，Picket 自身保留增量编译和部分调试信息，第三方依赖不生成调试信息。测试保留报错时的源码行号，关闭增量编译。修改 Rust 代码后，重新编译测试程序可能会更慢。正式发布的编译配置保持不变。

```bash
pnpm cache:status             # 查看 src-tauri 下各构建目录的占用，包括独立的冒烟测试目录
pnpm clean:picket --dry-run   # 预览清理范围，三条清理命令都支持 --dry-run
pnpm clean:picket             # 清理 Picket 自身的开发和测试产物，保留编译好的依赖
pnpm clean:debug              # 清空 target/debug，包括编译好的依赖
pnpm clean:rust               # 清空 target，包括正式应用包和 DMG
```

清理只在手动执行时发生，请先停止构建。清理范围限定在当前项目的 `src-tauri/target`，不会清理 `target-smoke` 和外部 Cargo 目录。建议首次构建后运行 `pnpm cache:status`，正常开发几天后再对比一次。父目录的统计已包含子目录。

## 开源协议

基于 [MIT License](LICENSE) 开源。
