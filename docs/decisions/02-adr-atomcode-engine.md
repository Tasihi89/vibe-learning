# ADR 02：把回答引擎做成可切换的适配层（atomcode / agy / doubao / claude）

> 决策日期：2026-12-16

## 背景

上游只有一个回答引擎：`claude -p`，用的是 Claude Code 的登录和额度。有些环境里 Claude Code 没装、没登录，或指向只在本机可用的网关，网关不开页面上就一个回答也出不来；而不少用户的电脑上已经装好并登录了别的命令行 AI，可以直接用自己的额度和模型。因此把回答引擎做成可切换的适配层。

## 决定

1. `serve.mjs` 的 `startAgent()` 改成按 `settings.json` 的 `engine` 分派：`atomcode`（默认）、`agy`、`doubao`、`claude`。页面、提示词、回答格式都不动。
2. atomcode 的调用方式定为：
   `atomcode --prompt-file <临时文件> -C <项目目录> --output-format jsonl --append-system-prompt <SYSTEM> --no-review -y --no-telemetry [--provider <模型条目名>]`
   - 提示词走 `--prompt-file`：Windows 命令行有长度上限，回答格式那条提示词一万多字，走参数会截断。
   - **不加 `--ephemeral`**。不带会话的无头请求会被 AtomGit 的策略拒绝（`403 access disabled by request policy`），Qwen4 还能过、glm5.3-flash 一律不过；加了会话就正常。这是实测出来的，不是参数猜错。
3. 流事件翻译：`message.delta` → 页面文字；`reasoning.delta` → 丢掉（思考过程不给学习者看）；`tool.started` → 页面上的「在读 xx / 在网上搜 xx」，同时作废之前半句话；`turn.completed` / `error` → 收尾。
4. 权限：atomcode 没有按工具收权限的命令行参数，`-y` 就是全放开。权衡后先选择「全放开、能用为重」；`--append-system-prompt` 里只加一句「待在项目文件夹里」的软约束，不假装是硬限制。
5. **起子进程一律带 `windowsHide: true`**。服务本身没有控制台，再起一个控制台程序（atomcode、claude）会新建一个可见的黑窗口，用户看到的就是「每问一句弹一个 cmd」；带上这个参数走 `CREATE_NO_WINDOW`，连它自己拉起来的 MCP 服务（context7、playwright、pencil 那几个走 cmd/npx 的）也一起跟着不显示。
6. **切模型传 `--provider`，不传 `--model`**。AtomCode 的 `--model` 只改模型名、不动 provider，写 `AtomGit-Qwen4-35B-A3B` 会拿 glm 的 provider 去要 Qwen，直接被套餐挡成 403；`--provider <模型条目名>` 才对。所以 `settings.json` 的 `atomcodeModel` 写的是模型条目名（`AtomGit-glm5.3-flash` / `AtomGit-Qwen4-35B-A3B`）。
7. agy 的调用方式定为：
   `agy --output-format stream-json --dangerously-skip-permissions [--model <名>] [--effort <档>]`，提示词从 **stdin** 喂进去（不给 `-p` 时它读标准输入）；角色说明拼在提示词最前面（它没有 system prompt 参数）。
   - 流事件：`{event:"step_update", step_update:{step_type:"agent_response", text_delta}}` → 页面文字；`step_type:"tool"` 且 `state:"ACTIVE"` → 页面上的状态并作废之前半句话；`{event:"result", result:{status:"SUCCESS"|"ERROR", response, error}}` → 收尾。
   - 权限同样全放开（`--dangerously-skip-permissions`），没有按工具收权限的参数。
   - 可选 `agyModel` / `agyEffort`，不写用 agy 自己的默认。
8. 豆包 CLI（`@bytedance/doubao-cli`，2026-12-16 接入）的调用方式定为：
   `doubao -C <项目目录> -p - --output-format stream-json --dangerously-bypass-approvals-and-sandbox [--model <ID>] [--effort <档>]`
   - 提示词从 **stdin** 喂给 `-p -`（上限 26 万字符），角色说明拼在最前面（没有 system prompt 参数）；`windowsHide: true` 照旧，不弹黑框。
   - 流事件和 Claude Code 很像：`system(init)` / `assistant`（`message.content` 里的 `tool_use` → 状态提示并作废之前半句话）/ `stream_event` 的 `content_block_delta` + `text_delta` → 页面文字 / `result`（`is_error: false` 时 `result.content` 是全文）。
   - 权限全放开（`--dangerously-bypass-approvals-and-sandbox`），没有按工具收权限的参数；先优先用 `%LOCALAPPDATA%\doubao_cli\app\current\doubao.exe`，省掉经 cmd 包装转一层的引号麻烦。
   - 可选 `doubaoPath` / `doubaoModel` / `doubaoEffort`；不写用豆包 CLI 默认的 DeepSeek V4.1 Flash。
   - 登录是扫豆包账号的码（`doubao login --qr=png`）；CLI 与豆包客户端共用同一个豆包账号的额度，`doubao --list` 能直接列客户端里的历史会话。

## 后果

- 页面上的 AI 在 atomcode / agy / doubao 下**能执行命令、能写 `files/` 以外的文件**，和 `docs/design.md` 里「不能运行命令」的旧描述不一致；那句描述只在 `engine: "claude"` 下成立。
- 不加 `--ephemeral` 的代价：AtomCode 会在 `~/.atomcode/sessions/` 留会话记录，问答多了要清。agy 也会留会话。豆包 CLI 的会话会直接出现在豆包账号的历史会话列表里（和客户端共用账号）。
- 质量实测（2026-12-15 ~ 16，都用 `answer-spec.md` 真提示词、真实数据目录）：
  - atomcode glm5.3-flash：58 ~ 120 秒；JSON 合法；分步图能出，但 `data-say` 时有时无。
  - atomcode Qwen4：约 50 秒；JSON 合法；图的排版较毛躁（大圆出界、字压字），还出现过一次对象里混两套键。
  - agy（Gemini 4 Hydrogen）：约 70 ~ 90 秒；JSON 合法；分步图 `data-step` / `data-say` 都有（5 页、SVG 10KB），开题 90 秒出 1679 字底稿；页面渲染正常。
  - doubao（默认 DeepSeek V4.1 Flash）：真服务跑一条完整回答 164 秒（首次含运行时冷启动），6313 字、3 行 JSON 合法，分步图 6 页、`data-step` 11、`data-say` 6；调工具时能报「在找文件 **/*」状态，约 20 秒。

## 待办

- 图里的 `data-say` 能不能稳定产出，看几次真实使用再决定要不要在 `answer-spec.md` 里加一句强调。
- agy 的 `agyModel` / `agyEffort` 默认值还没挑过；现在用 agy 自己的默认。
- 豆包 CLI 的 `doubaoModel` / `doubaoEffort` 也还没固定，现在用豆包 CLI 默认（DeepSeek V4.1 Flash）。