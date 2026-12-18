# AI Flow 勾选任务

当用户要求查看或处理工作台勾选项时，直接在项目目录调用 CLI。SQLite 保存了勾选状态，无需打开或操作浏览器。

- 查看勾选用 `node bin/ai-flow.mjs list --selected`。仅询问状态时不执行任务。
- 用户要求由 Codex 执行并回填时，运行 `node bin/ai-flow.mjs pack --selected`，保留返回的原始 `batch`。解析 `user` 中的任务，每项只使用自己的提示词和历史。空勾选时不扩大到其他任务。
- 完成后，从标准输入向 `node bin/ai-flow.mjs import --json` 传入 UTF-8 JSON 对象。顶层包含原始 `batch` 对象和 `results` 数组。每项的 `id` 使用 `user` 中带版本的任务 ID，`result` 填写实际结果。核对返回标签和批次。即使勾选改变，也按原批次回填。若版本冲突，不要将旧答案套用到新版本。
- 用户指定由已配置的模型运行时，`node bin/ai-flow.mjs run --selected` 可直接请求模型并回填。追加 `--mode isolated` 可按标签分别请求。
