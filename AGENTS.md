# AGENTS.md

> 面向在本仓库工作的 AI Agent / 贡献者。**动手前先读完本文件**，尤其是「架构约束」与「常见陷阱」两节。
> 开发留痕（改了什么、为什么、怎么验证）见 [`docs/development-log.md`](docs/development-log.md)。

## 项目概览

Kemono / Pawchive 的下载器用户脚本（Violentmonkey / Tampermonkey）。技术栈：

- Vue 3（`<script setup>`）+ PrimeVue 4（`unstyled` + Tailwind PT） + Tailwind CSS 4
- Vite + `vite-plugin-monkey` 构建为单文件 `.user.js`
- 状态只靠 Vue 响应式（`reactive` / `computed`），无 Pinia
- 测试：Vitest（`src/**/*.test.ts`，Node 环境）

## 常用命令

```bash
npm ci                 # 安装依赖
npm run dev            # 开发模式
npm run typecheck      # vue-tsc -b
npm run lint           # eslint .
npm test               # vitest run
npm run build          # typecheck + vite build + 压缩后处理（产物在 dist/）
npm run readme         # 由 README.src.md 生成 README 与 readme/ 下的多语言版本
```

> **沙箱/受限环境构建**：若 `npm run build` 因临时目录不可写而失败（`Access is denied` / `spawn EPERM`），
> 把临时目录指向仓库内再执行：
> `New-Item -ItemType Directory -Force .tmp; $env:TEMP=(Resolve-Path .tmp).Path; $env:TMP=$env:TEMP; npm run build`
> 构建后清掉 `.tmp/`（已在 `.gitignore` 中）。

> **Node 版本**：需要 **Node ≥ 22**（代码与测试用到 `Promise.withResolvers`）。CI 同时跑 Node 22（下限）与 24（本地开发版本）；
> 用 Node 20 跑测试会直接报 `Promise.withResolvers is not a function`——构建能过，测试必挂。

## 目录结构

```
src/
  modules/downloader/        # 下载器核心
    types/base/              # 任务模型、状态派生、错误分类、重试策略、批量重试
    providers/               # fsa / browser / aria2 三个下载实现
    gui/                     # 下载器弹窗、任务行、菜单、确认框、组合式函数
  sites/                     # 站点适配器（kemono / pawchive + kemono-family 共享逻辑）
  components/, volt/         # 通用组件与 PrimeVue 封装
  utils/                     # 请求层、Shadow App 挂载、通用工具
docs/                        # 设计说明与开发留痕（见 docs/README.md）
.continue/rules/             # 编码规范（i18n、logger、Vue 结构、测试）
```

## 架构约束（改代码前必须知道）

1. **整个 UI 在 Shadow DOM 里**
   `createShadowApp()` 把应用挂进 `host.attachShadow()`；项目 CSS 只通过 `styling.applyTo(shadow)` 注入到各个 shadow root，**不会注入 `document`**。
   因此任何 PrimeVue 弹层（Dialog / Menu / Popover / Toast）都必须 `append-to` 到 **shadow 内的元素**，否则会脱离样式作用域（表现为透明背景、原生列表样式、hover 变蓝）。

2. **容器状态是派生的，不要手写**
   叶子自己写 `progress.status`；容器状态一律由 `deriveContainerStatus(state, children)` 计算（`types/base/state.ts`），优先级：取消 > 自身展开失败 > 收尾中（`state.finalizing`）> init/expanding > 暂停 > 未开始 > 有活动子任务 > 有错误 > 全部完成。不要在别处给容器写状态。

3. **错误只有一个形状**
   所有异常先经 `classifyError()` 变成 `TaskError { kind, retryable, httpStatus, retryAfterMs, message }`。判断“能不能重试”只看 `retryable`；`kind` 只用于文案与退避延迟。

4. **重试分两条路**
   - 下载阶段：`runLoop` 按 `autoRetry` 指数退避，`autoRetry < 0` 表示无限；
   - 一键重试：`retryFailed()` 默认 `oneShot: true`，每个单元只试一次，失败即停，**不会**后台续命。

5. **一键重试的报告只有一个口径**
   `BulkRetryReport.counts` 按“下载单元”统计：错误文件 = 1 个单元；展开失败且没有文件的容器/任务 = 1 个单元；展开成功后按新长出的文件逐个计。进度用 `tasksDone` / `tasksTotal`。**不要再拆 `roots` / `files` 两个维度**。

6. **取消 = 中断在途操作，不是 abort 任务**
   `task.interrupt()` 会中断正在进行的传输/展开，但**不改变** `state.intent`，任务仍停在原来的错误状态、可以再次重试。真正的“取消任务”用 `task.abort()`。

7. **文件选择只有策略层说了算**
   站点适配器只产出候选 `FileCandidate { role, kind, variants }`（“有什么、有哪些版本”），由 `policy.resolveFiles` 决定：要不要（偏好）→ 能不能（引擎能力）→ 要哪个版本（`txt`/`html`、`thumbnail`/`original`）。适配器**不读偏好**，`ExpandFn` 也没有 `preferences` 参数；不要在任何站点代码里按偏好裁剪产出（例如“用户不要封面就不产生封面候选”），否则策略层会被绕过。`FileVariant.create()` 是惰性的，只有被选中的版本会构造。
   引擎做不到的偏好按“不要”处理（`effectivePreferences`）：设置页已把该选项禁用并显示为“不下载”，所以这类丢弃记 `preference`、不弹「已跳过」；任务行的「已跳过 N 项（当前下载器不支持）」只留给偏好解释不了的能力缺口。

8. **“能不能修”只有传输层说了算**
   传输失败后，如果用户能就地修好环境（例如 FSA 重新选一次下载目录），由 `Transport.recover(task, error)` 返回 `TaskRecovery`；文件任务落定为最终失败时 `taskEvents` 广播，GUI（`TaskRecoveryDialog`）据此提示并提供「修复后重试」，右键菜单复用同一个动作。**不要**在 GUI 里写“如果是 fsa 且错误是 permission 就……”，也不要拿 `retryFailed()` 当修复后的重试入口——权限/文件系统错误本身是 `retryable: false`，一键重试默认会跳过它们。

9. **「打包成 zip」只属于浏览器内置下载器**
   zip 是 browser provider 内部的功能（设置项 `providerSettings.browser.zip`，默认关），**不是**跨引擎能力：`fsa` 本来就能建目录、`aria2` 在服务端下载拿不到字节。不要把它提升成 `EngineCapability` / `Feature`，也不要往 `Transport` 上加通用方法。
   - 框架侧只有**通用**的收尾阶段：`TaskRuntimeState.finalizing = { label, total, finished }`，非空时容器状态派生为 `'finalizing'`（`deriveContainerStatus`），根任务的派生 `progress` 直接透出它的字节进度。语义与文案由下载器决定（zip 的文案是「正在生成压缩包」），`packing` 这个词只出现在浏览器下载器内部。
   - 交付只发生在**整棵树全部成功**时；有文件失败时不自动产出，改由任务的「更多」(⋯) 菜单手动打包已成功的部分（部分包）。手动入口在「下载中（部分已完成）」时可用；**取消/移除后不提供入口，并会 `abandon()` 丢弃暂存**（传输层 `abort` 里按「根任务 `intent === 'abort'`」判断，单个文件停止不影响）；全部成功交付后入口消失（条目已清空，这是设计）。重新下载会通过 `createWriter` 重新启用打包并取消该条目的清理计时。
   - 改绑策略：**根任务可以整棵树改绑**（确认框已提示进度会丢失；`rebindTask` 会调用该下载器注册的 `release` 钩子——浏览器实现里 `packager.abandon()` 丢弃暂存并清掉 `state.bundled`——之后按新下载器逐个下载）；**子任务不提供改绑入口**（单独换掉一个文件会让交付物悄悄缺内容）。
   - **改绑时的交付方式由下载器自己声明**：`providers/rebind-hooks.ts` 提供 `registerRebindHooks(engine, { release?, prepare? })`，browser 在 `main.ts` 里注册（`prepare` 按 zip 开关返回打包传输器）。`engine.rebindTask()` 只按引擎 id 查钩子，**禁止在 engine 里写 `if (engine === 'browser')`** 这类分支。同理，主框架里"产物作为单个文件交付"用中性名 `state.bundled` / `isBundledDelivery()`，不要叫 zipping。

## 常见陷阱

| 陷阱 | 说明 |
| --- | --- |
| 在首渲染期间读 `instance.root.vnode.el` | 此时为 `null`；`computed` 会把这个 `undefined` 永久缓存，弹层于是挂到 `document.body`。正确做法：`onMounted` 后再解析容器，并 `v-if` 等容器就绪 |
| `run()` 是单飞 | `_running ??= ...`，重复调用安全；子任务调度用 `isRunnable()`，它必须接受 `ongoing`（父任务可能在子资源 expand 期间启动） |
| `queue.enqueue(fn, signal)` 被 abort 时 | 以**字符串** `'aborted'` reject，不是 Error；依赖 `interrupt` 标记在错误分类前拦截 |
| 展开函数（`ExpandFn`） | 必须把 `signal` 透传给底层请求（`apiRequest` → `requestJsonWithStatus`），否则“取消重试”打不断展开 |
| 在适配器里急切构造所有版本 | `formatContentText` 会往 `document.body` 插 div 读 `innerText`；`variant.create()` 只在被选中时调用，不要提前遍历 `variants` 去取数据 |
| 引擎改绑不要作废资源 | 容器改绑（`BaseResourceTask.rebind`）只换执行层：`engine`/`capabilities`/叶子工厂 + 按新能力重建本层文件任务。**不要**把 `phase` 打回 `init` 或用新 `fileTaskFactory` 重建整棵树——那会触发重新展开（每个子资源一次 API 请求），也会丢掉已展开的资源 |
| 改绑必须校验目标引擎能力 | 文件任务改绑前用 `canRebindWith(task, capabilities)` 校验写入通道（aria2 不能 `save`），不通过就**拒绝并提示**；不要用“换一条通道悄悄做完”的兜底（如把保存任务丢给浏览器下载），那会让能力表变成谎言 |
| 给任务加 UI 可见的可变字段 | 任务实例是 `markRaw` 的，普通字段改了 Vue 不会更新；要参与渲染的状态放进 `state`（如 `state.engine`），不要放在实例字段上 |
| 测试里的 `vi.mock` | 下载器相关单测需 mock `@/i18n/main.js`、`@/styling.js`、toast；见 `types/base/bulk.test.ts` 顶部 |
| 本地 Node 版本高于 CI | 代码与测试用了 `Promise.withResolvers`（Node 22+）。CI 曾配 Node 20，结果 `lint`/`typecheck` 全过、`test` 全挂。改 CI 的 `node-version` 时别低于 `package.json` 的 `engines` |
| `queryPermission` 是 `granted` 就以为能写 | 授权记录不等于磁盘可写（卷只读、目录被移走、系统授权被收回）。`fsaTransport.run` 在 `fetch` 之前用 `verifyDirectoryWritable()` 往目标目录写 1 字节探测文件再删除，失败即判本次任务不可写；不要退回“只查权限” |
| zip 暂存要用脚本专属命名空间 | OPFS 用 `kemono-downloader/zip-staging/<会话id>/`、IndexedDB 用 `kemono-downloader.provider.browser.zip`，不要用裸名字，避免和站点代码或其它脚本抢 |
| 打包成功后不清暂存 | 全部成功交付后清空条目表，但**延迟 10 分钟再逐条 `store.delete(key)`**——交给浏览器的 Blob 由暂存文件支撑、浏览器异步读取，删早了下载会以 `SERVER_BAD_CONTENT` 中断（0 字节）。`store.dispose()` 会清空**整个会话**，只能用于 `pagehide`/旧会话清理，不能按任务调用 |
| 用 `arrayBuffer()` 处理 zip 条目 | 条目内容可能来自 OPFS 文件，必须 `blob.stream()` 逐块算 CRC/写入，不要整体读进内存 |
| 打包进度用 toast 表达 | 进度写 `root.state.finalizing = { label, total, finished }`，由派生状态与进度条呈现；toast 只用于「已保存 / 失败 / 有文件未成功」这类结果通知 |
| 直接改 `README.md` / `readme/` | 这些是 `README.src.md` 的生成物，改源文件后跑 `npm run readme` |

## 编码规范

项目内已有规则文件，遵循它们，不要另起一套：

- `.continue/rules/read-before-edit.md`、`source-code-reading.md`：改任何文件前先读
- `.continue/rules/i18n.md`：以 `src/i18n/zh/zh-Hans.ts` 为唯一源，同步另外两套语言；只翻译字符串值。**面向用户的文案禁止内部术语**（改绑/绑定/引擎/子树/通道/Provider → 用“下载器 / 这个任务里的所有文件 / 保存文字内容”），细则见该文件末尾「用户文案用词规则」
- `.continue/rules/logger-usage-standards.md`、`logger-naming-convention.md`
- `.continue/rules/global-vue-compenent-file-structure.md`、`vue-definemodel-for-v-model.md`
- `.continue/rules/vue-testing.md`

## 发布

- 版本号在 `package.json` 的 `version`，发布前手动 bump；脚本 `@version` 由构建读取，**不 bump 老用户收不到更新**。
- 一条命令完成“改版本 + 提交 + 打 tag”：`npm version x.y.z -m "chore: bump version to %s"`（同时改 `package-lock.json`）。
- 发布顺序：推 `main` → 等 CI 绿 → 推 `v*` tag。**先 main 后 tag**，否则构建失败会留下坏 tag。
- `.github/workflows/ci.yml`：push `main` / PR 跑 `lint` + `typecheck` + `test`（发布工作流不跑这些）。
- `.github/workflows/build-and-release.yml`：推 `main` 只构建并上传 artifact（**不发 Release**）；推 `v*` tag 才构建 → 上传产物 → 先建草稿 Release → 发布（保证 GreasyFork webhook 触发时资产已就绪）。Release 正文由 `Compose release body` 步骤拼装：构建信息 + 产物说明 + 自上个 tag 以来的提交清单；`generate_release_notes` 只额外贡献 Full Changelog 链接——GitHub 的自动说明只统计 PR，本项目直接推 `main`，**不能指望它列出提交**。
- 构建产物：`dist/kemono-downloader.user.js`（原始）、`.greasyfork.user.js`（美化）、`.min.user.js`（压缩，支持自动更新）、`.meta.js`（检查更新）、`script.user.js`（webhook 同步）。

## 文档

- [`docs/README.md`](docs/README.md)：文档索引（权威 / 历史）
- [`docs/development-log.md`](docs/development-log.md)：改动、决策、验证、已知边界的唯一权威记录
- [`TODO.md`](TODO.md)：仍在维护的待办清单
- `docs/history/`：重构前的分析与方案，**接口已过时**，只用于追溯决策
