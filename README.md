# <img src="web/logo.svg" width="36" height="36" alt=""> AI Flow

AI Flow 是一个本地 AI 多任务工作台。把常用提示词存成标签，勾选多个任务一起运行，回复会按 ID 自动回到各自的结果页。

例如，你可以同时整理会议纪要、翻译产品介绍、润色发布文案。下一轮只打开「英文翻译」继续修改，另外两个标签的提示词和历史会保持原样。

| 你想做什么 | 怎么用 |
| --- | --- |
| 在网页里处理一批任务 | 勾选标签，点「预览」检查内容，再选择合并或独立运行 |
| 让 Codex 处理勾选项 | 在项目目录告诉 Codex「执行我勾选的任务，并回填结果」 |
| 接入脚本或其他 AI | 用 `pack --selected` 导出请求，用 `import` 回填结果 |

网页和 CLI 共享本机的 SQLite 数据库。即使关闭网页服务，CLI 也能读取已经保存的勾选、提示词和历史。

## 快速开始

**Windows 一键启动**　安装 Node.js 24 或更高版本和 npm 后，双击仓库根目录的 [`start.bat`](start.bat)。脚本会在缺少依赖时自动安装，构建前端，等服务就绪后打开默认浏览器。使用期间请保留终端窗口，按 Ctrl+C 停止服务。

脚本会读取 `.env` 中的 `AI_FLOW_PORT`。如果默认端口已被占用，可以在 PowerShell 中运行 `.\start.bat --port 0`，让系统选择可用端口。

### 命令行启动

需要 Git、Node.js 24 或更高版本和 npm。以下命令使用 GitHub SSH 地址，未配置 SSH 时也可以用 `https://github.com/ImAlien/AI-flow.git` 克隆。

```sh
git clone git@github.com:ImAlien/AI-flow.git
cd AI-flow
npm ci
npm start
```

如果 Windows PowerShell 限制运行 `npm.ps1`，请在项目目录使用下面的命令。

```powershell
npm.cmd ci
npm.cmd start
```

浏览器打开 [http://127.0.0.1:4317](http://127.0.0.1:4317)。服务只监听本机，按 Ctrl+C 停止。使用其他端口时，以终端打印的地址为准。

**无需密钥即可试用。** 在右上角选择「本地演示」，勾选「会议纪要」和「英文翻译」，点击「合并运行」。切换两个标签，分别查看中文纪要和英文译文。演示模式对原始示例返回预设答案，对其他输入回显当前和上轮提示词，不调用模型。切换到真实模型前，可以新建标签或清空演示历史。

## 在网页运行任务

1. 点击左侧标签打开编辑区，或新建标签。编辑提示词后自动保存。
2. 点击「单独运行」只处理当前标签。批量处理时，在左侧勾选任务，点击底部的「合并运行」，或展开菜单选择「独立运行」。
3. 切换标签查看各自的结果。历史记录保留每轮的提示词和回复。清空上下文只删除当前标签的历史，保留当前提示词。
4. 使用预览检查合并内容，也可以导入外部 AI 的回复。网页中的 CLI 指南提供命令行示例。

### 选择上下文隔离方式

每次只发送选中标签的 ID、标题、当前提示词和**全部历史问答**。历史按标签分别存储。两种运行方式在模型能看到的内容上有差异。

| 运行方式 | 模型收到的内容 | 适用场景 |
| --- | --- | --- |
| 合并运行 `merged` | 一次请求包含所有选中任务。模型会收到分开作答的指令，仍能看见同批的全部内容 | 可以共享信息的任务，CLI 默认使用此模式 |
| 独立运行 `isolated` | 按标签逐个请求，每次只发送一个标签及其历史 | 敏感内容、不同客户或需要避免任务间相互影响的场景 |

使用真实模型时，两种模式都会将内容发给所选的服务。请先确认服务地址和数据范围。多标签 `pack` 生成的是合并请求，需要隔离时请分别打包并在独立会话中处理。

## 用 Codex 或 CLI 处理勾选项

网页和 CLI 共用 SQLite 中的一组勾选。升级前已经打开的页面需要刷新一次以加载新脚本。数据库还没有勾选记录时，首次加载会迁移该浏览器保存的勾选。数据库已有记录时以数据库为准，包括主动清空的情况。勾选变动即时写入，其他窗口在重新聚焦或轮询时更新。

### 交给 Codex

在本项目中打开 Codex，发送以下消息。

> 执行我勾选的任务，并回填结果。

[项目指引](AGENTS.md) 描述了 Codex 如何通过 CLI 读取每项任务的上下文、完成任务并回填。这个流程无需操作浏览器，也无需通过 AI Flow 再调用一次模型。

### 直接使用 CLI

在项目目录查看勾选项，并用本地演示验证结果回填。以下命令会给每个已选标签新增一轮演示历史。

```powershell
node bin/ai-flow.mjs list --selected
node bin/ai-flow.mjs run --selected --provider demo
```

如需调用已配置的模型，执行 `node bin/ai-flow.mjs run --selected`。严格隔离时追加 `--mode isolated`。命令行默认服务由环境配置决定，网页手动切换的模型不影响 CLI。

用 `select ID1 ID2` 替换勾选，或用 `select --clear` 清空勾选。没有勾选时，`pack --selected` 和 `run --selected` 会停止。改选不影响已经生成的批次，结果仍按原标签和版本回填。若原标签已更新或删除，整批拒绝写入。

## 配置模型和存储

将项目根目录的 [`.env.example`](.env.example) 复制为 `.env`，按需取消注释并填写配置。系统环境变量优先。修改后重启网页服务，刷新页面。密钥只在本地服务和 CLI 中读取，请勿提交到仓库。

| 服务 | 凭据 | 模型与接口 |
| --- | --- | --- |
| `anthropic` | `ANTHROPIC_API_KEY`，也支持优先使用 `ANTHROPIC_AUTH_TOKEN` | `ANTHROPIC_MODEL` 默认 `claude-sonnet-4-6`，`ANTHROPIC_BASE_URL` 默认 `https://api.anthropic.com`，调用 Messages 的 `/v1/messages` |
| `openai` | `OPENAI_API_KEY`，兼容服务允许免密时可只配地址 | `OPENAI_MODEL` 默认 `gpt-4o-mini`，`OPENAI_BASE_URL` 默认 `https://api.openai.com/v1`，调用 Chat Completions 的 `/chat/completions` |

| 变量 | 用途 |
| --- | --- |
| `AI_FLOW_PROVIDER` | 默认服务，可选 `anthropic`、`openai`、`demo`。未设置时按此顺序选取已配置的服务。网页会记住手动选择 |
| `AI_FLOW_PORT` | 网页端口，默认 `4317` |
| `AI_FLOW_DB` | 默认位于项目目录的 `.data/workspace.sqlite`。如从多个目录运行 CLI，建议配置绝对路径 |
| `AI_FLOW_NO_SEED` | 在首次打开新数据库前设为 `1` 可跳过示例。已有标签不会因此删除 |

运行 `node bin/ai-flow.mjs providers` 查看服务配置和默认模型。这条命令不会发起网络请求或验证密钥。数据库、导出的请求和回复都包含明文内容，请妥善保管。

## 命令行示例

在同一个 PowerShell 窗口创建两个标签，自动获取各自的 ID，使用本地演示运行。

```powershell
$a = node bin/ai-flow.mjs create --title "翻译" --prompt "把早上好译成英文" --json | ConvertFrom-Json
$b = node bin/ai-flow.mjs create --title "计算" --prompt "计算 6 乘以 7" --json | ConvertFrom-Json
node bin/ai-flow.mjs list
node bin/ai-flow.mjs run $a.id $b.id --provider demo
node bin/ai-flow.mjs show $a.id
```

配置真实服务后，可用 `--provider openai` 或 `--provider anthropic` 指定模型服务。以下示例会先清空两个示例标签的演示历史，再独立请求已配置的 OpenAI 兼容服务。

```powershell
node bin/ai-flow.mjs clear $a.id
node bin/ai-flow.mjs clear $b.id
node bin/ai-flow.mjs run $a.id $b.id --provider openai --mode isolated
```

用 `update ID --prompt "新提示词"` 继续对话。`create` 和 `update` 也可用 `--file .\prompt.txt` 读取 UTF-8 多行文本，或用 `--file -` 读取标准输入。数据命令支持 `--json`。完整用法见 `node bin/ai-flow.mjs help`。

### 交给外部 AI，再导入回复

导出网页勾选的任务，或沿用上例的 `$a` 和 `$b` 直接指定标签。两种方式选一种即可。打包不调用模型，`--out` 只新建文件。

```powershell
node bin/ai-flow.mjs pack --selected --out .\packet.json
# 若使用上例的两个标签，改用以下命令
# node bin/ai-flow.mjs pack $a.id $b.id --out .\packet.json
```

将 `packet.json` 中的 `system` 和 `user` 字符串分别作为系统消息和用户消息交给外部 AI。保留原文件中的 `batch`，用于核对标签和版本。在导入前避免改动这两个标签。

把 AI 返回的 JSON 保存为 UTF-8 编码的 `reply.json`。以下示例特意调换了结果顺序。模型应原样返回 `user` 中的任务 ID，也就是 `batch.tasks` 中的 `replyId`。这个 ID 带有版本号，防止把旧回复写入新的上下文。

```json
{
  "results": [
    { "id": "替换为计算标签的replyId", "result": "42" },
    { "id": "替换为翻译标签的replyId", "result": "Good morning." }
  ]
}
```

```powershell
node bin/ai-flow.mjs import --batch .\packet.json --file .\reply.json
node bin/ai-flow.mjs list
```

省略 `--file` 时从标准输入读取回复。省略 `--batch` 时，输入 JSON 必须同时包含原始 `batch` 和 `results`。

如果回复漏掉、重复或包含未知 ID，出现空结果，或任一标签发生版本冲突，整批结果都不会写入。请保留未保存的编辑，刷新确认最新内容后重新运行或打包。已经发送的模型请求无法通过本地回滚撤销。

## 开发与测试

| 路径 | 作用 |
| --- | --- |
| [web/](web/) | React 工作台、自动保存、勾选同步和 Markdown 结果页 |
| [bin/ai-flow.mjs](bin/ai-flow.mjs) | CLI 命令入口 |
| [src/workspace.mjs](src/workspace.mjs) | 任务快照、合并、独立运行和外部结果导入 |
| [src/ai.mjs](src/ai.mjs) | 模型适配、演示模式和回复校验 |
| [src/store.mjs](src/store.mjs) | SQLite 持久化和批次事务 |
| [test/](test/) | 存储、CLI、网页接口与模拟模型测试 |

`npm run build` 生成前端静态文件。运行 `npm test` 执行测试，Windows PowerShell 也可使用 `npm.cmd test`。测试使用临时数据库、本地演示和模拟模型，不需要真实 API 密钥。
