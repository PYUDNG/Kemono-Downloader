# 三份方案审计与最终实施方案

> 审计对象：`UI_RETRY_ARCHITECTURE_PROPOSAL.md`、`UI_RETRY_ARCHITECTURE_REVIEW.md`、`DOWNLOADER_STATE_AND_RETRY_ANALYSIS.md`
>
> 代码基线：当前工作区（`1.11.5`，与三份文档引用的 `12a3656` 一致）
>
> 审计方式：逐文件核对源码 + 运行现有测试 + 写临时探针复现 4 个 P0 后删除探针
>
> 结论一句话：**方向以 PROPOSAL 为准，实施细节以 REVIEW 为准，故障清单以 ANALYSIS 为准；但三份都不能直接照抄，必须按本文的裁定合并。**

---

## 0. 结论摘要

### 0.1 三份文档的定位

| 文档 | 最强的地方 | 不能直接用的地方 | 定位 |
|---|---|---|---|
| `DOWNLOADER_STATE_AND_RETRY_ANALYSIS.md` | P0 复现、证据分级、行号准确、最小补丁清晰 | 把 `refreshFromChildren()` 的 push 聚合当推荐方案；一键重试是 fire-and-forget；几乎没回答 UI 结构问题 | **故障手册 + 回归用例源** |
| `UI_RETRY_ARCHITECTURE_PROPOSAL.md` | 目标形态正确：派生聚合、状态机、错误模型、重试引擎、状态注册表、UI store、详情复用 | 4 个会直接导致返工的实现级硬伤；错误采集链路想当然；批量报告语义不完整 | **目标架构蓝本** |
| `UI_RETRY_ARCHITECTURE_REVIEW.md` | 代码级核对最扎实；纠正 4 个硬伤；补了 10 个真实缺陷（FSA 404、aria2 路径、API 错误缓存等） | 合并路线仍保留 `refreshFromChildren()` shim；漏了 aria2 轮询异常、`saveAs` 异常，且没有把默认 `dir=''` 的影响说透 | **实施规格的主要来源** |

### 0.2 我的六条裁定

1. **容器状态必须派生，push 补丁只能作为过渡。** 父任务不再 `finished++`，也不再由子任务写祖先。
2. **重试的执行单元只有两个：叶子的“一次传输”和容器的“一次 expand”。** 容器 `run()` 只做编排，绝不能被 `RetryEngine.run(root)` 整体重跑，否则会重下已完成的兄弟文件。
3. **`autoRetry` 保持“首次 + N 次重试”的语义，按失败叶子独立计数**；`attempt` 进入状态，UI 显示“重试 2/3”。
4. **错误对象放进独立的 `state.error`，不塞进 `Progress`。** 容器自身错误（expand）与子任务错误分离，UI 用 `firstError` 派生展示。
5. **一键重试 = 首轮立即尝试 + 后台按策略继续 + 双视角报告 + 可取消。** 不能只“发起即返回”，也不能在 `autoRetry=-1` 下等策略结束。
6. **UI 用“状态注册表 + bucket 列表 + 组合式函数 + UI store + 详情复用”重构；不引入 Pinia，也不急着上虚拟列表。**

### 0.3 必须修正的 8 个实现级问题

| # | 问题 | 出处 | 后果 |
|---|---|---|---|
| 1 | 派生规则没有表达“容器 expand 失败” | PROPOSAL §4.3 | 展开失败会从 `error` 变成“已完成 0 项” |
| 2 | Vue 会解包类实例上的 `ref` 字段 | REVIEW §3.2 | `phase`/`computed` 通过 Proxy 访问变成 `undefined` |
| 3 | 根级 `engine.run(task)` 重跑整棵子树 | REVIEW §3.3 | 已成功的 99 个文件全部重下 |
| 4 | `maxAttempts = autoRetry` 少一次尝试 | REVIEW §3.4 | “重试 3 次”变“总共 3 次” |
| 5 | 缺少 `started`，展开完成但未 `run` 会判 `complete` | REVIEW §3.1 | 空帖子/慢启动误报完成 |
| 6 | `requested='pause'` 未参与派生 | REVIEW §3.6 | 现有 pause 测试红；暂停后父任务仍 ongoing |
| 7 | 错误采集链路拿不到 HTTP status / errorCode | REVIEW §3.8 | 404/403 被当可重试，或错误页被写成文件 |
| 8 | `BulkReport` 没有 `done`、无限重试不结束、cancel 不中止 in-flight | REVIEW §3.7 | 一键重试按钮永远 loading，报告不可信 |

---

## 1. 事实核查

### 1.1 我实际复现的 4 个 P0

我在当前工作区用 4 个临时 vitest 探针驱动真实的 `BaseResourceTask` / `BaseFileTask`，结果与 ANALYSIS 的复现一致；探针已删除。

| 探针 | 结果 | 说明 |
|---|---|---|
| 2 文件、1 个永远失败，首次 `run()` 后 `retry()` | 父任务 `complete 2/2`，子任务 `[complete, error]` | 重试失败反而“洗白” |
| `autoRetry=3` 的循环 | 只跑 **1** 轮 | 循环条件在 `retry()` 之后被 `complete` 破坏 |
| 子资源首次 expand 失败、第二次成功 | 根任务 `ongoing 0/1`，子资源 `complete 1/1` | 重试成功但父任务永远下载中 |
| 类实例的 `ref` 字段放进 `reactive([])` | `list[0].phase === 'init'`，`list[0].phase.value === undefined`，getter 返回 `undefined` | REVIEW §3.2 的推断成立 |

另外跑了基线测试：`task.test.ts` 8/8 通过。REVIEW 提到的“沙箱里 vitest 起不来”在本会话不成立，不影响其代码结论。

### 1.2 代码核对为真的缺陷

| 缺陷 | 证据 | 影响 |
|---|---|---|
| 父计数由子任务远程 `++` | [task.ts:145-158](src/modules/downloader/types/base/task.ts#L145-L158)、[browser/main.ts:172-178](src/modules/downloader/providers/browser/main.ts#L172-L178)、[fsa/main.ts:337-343](src/modules/downloader/providers/fsa/main.ts#L337-L343)、[aria2/main.ts:357-363](src/modules/downloader/providers/aria2/main.ts#L357-L363) | 重试失败也 +1，父状态不可信 |
| 容器 `run()` 只在末尾算一次状态 | [task.ts:142-158](src/modules/downloader/types/base/task.ts#L142-L158) | `retry()` 后不再重算 |
| `run()` 展开失败提前 `return`，`runPromise` 永远 pending | [task.ts:134-139](src/modules/downloader/types/base/task.ts#L134-L139) | `abort()` 可能永久挂起 |
| `run()` 守卫含 `error`，`abort()` 只处理 `queue/ongoing` | [task.ts:132](src/modules/downloader/types/base/task.ts#L132)、[task.ts:193](src/modules/downloader/types/base/task.ts#L193) | error 资源无法 restart；paused/init 无法 abort |
| `retry()` 把“无直接 error 子任务”当展开失败，清空子树重下 | [task.ts:213-222](src/modules/downloader/types/base/task.ts#L213-L222) | 计数错乱时可能重下已完成文件 |
| 展开失败 / 子资源重展开成功都不重算父级 | [task.ts:219](src/modules/downloader/types/base/task.ts#L219)、[task.ts:229-234](src/modules/downloader/types/base/task.ts#L229-L234) | 根任务永久 ongoing |
| `name` 是普通字段，异步赋值不触发更新 | [task.ts:48](src/modules/downloader/types/base/task.ts#L48)、[task.ts:88](src/modules/downloader/types/base/task.ts#L88) | 靠 `progress` 顺带刷新，新增字段会踩坑 |
| `retry()` 不重置 `attempt`、不清理定时器/gid | 三个 provider 的 `retry()` | 没有退避/计数/单飞的基础 |
| `autoRetry` 循环零延迟，`-1` 紧循环 | [provider.ts:62-69](src/modules/downloader/types/base/provider.ts#L62-L69) | 请求风暴 |
| aria2 重试不幂等 | [aria2/main.ts:243-247](src/modules/downloader/providers/aria2/main.ts#L243-L247) | 生成 `file.1.jpg` 或续传不可预期 |
| aria2 未连接时 `run()` 直接 `return` | [aria2/main.ts:226-229](src/modules/downloader/providers/aria2/main.ts#L226-L229) | 永远卡 `queue` |
| aria2 `abort()` 无 gid 直接 `return` | [aria2/main.ts:323-343](src/modules/downloader/providers/aria2/main.ts#L323-L343) | paused/排队中任务无法真正取消 |
| FSA 把 404/500 错误页写进文件并标 `complete` | [fsa/utils.ts:250-253](src/modules/downloader/providers/fsa/utils.ts#L250-L253)、[fsa/main.ts:219-268](src/modules/downloader/providers/fsa/main.ts#L219-L268)、[network-utils.ts:19-21](src/utils/helpers/network-utils.ts#L19-L21) | 显示完成，内容是错误页，重试永不触发 |
| FSA `ensurePermission` 返回 false 被忽略 | [fsa/main.ts:185-186](src/modules/downloader/providers/fsa/main.ts#L185-L186)、[fsa/utils.ts:98-130](src/modules/downloader/providers/fsa/utils.ts#L98-L130) | 后续抛原始 `NotAllowedError`，分类丢失 |
| API 错误响应被缓存 60 分钟 | [api/main.ts:42-51](src/modules/api/main.ts#L42-L51)、[api/main.ts:65](src/modules/api/main.ts#L65) | expand 重试一直命中 `{error}` 缓存，按钮“看起来没生效” |
| `GM_download` 的 `onload` status 被丢掉 | [network-utils.ts:117-126](src/utils/helpers/network-utils.ts#L117-L126) | 404 无法分类；重试无意义 |
| 浏览器重试没有 `conflictAction` | [browser/main.ts:103-111](src/modules/downloader/providers/browser/main.ts#L103-L111) | 生成 `a (1).jpg` |
| `save` 分支不可取消，也没有 try/catch | [browser/main.ts:72-82](src/modules/downloader/providers/browser/main.ts#L72-L82)、[aria2/main.ts:213-224](src/modules/downloader/providers/aria2/main.ts#L213-L224) | abort 后仍标 complete；异常时永久 ongoing |
| `removeTask()` 不 await `abort()`，不通知 `runWithRetry` | [provider.ts:26-37](src/modules/downloader/types/base/provider.ts#L26-L37) | 移除后仍下载/重试 |
| 详情每次点击新建 Vue App + Shadow DOM | [ResourceTaskItem.vue:116-140](src/modules/downloader/gui/components/ResourceTaskItem.vue#L116-L140) | 重复挂载样式/插件；deep watch 遍历整棵树 |
| 常驻详情实例与 injection key 未被使用 | [main.ts:201-219](src/modules/downloader/main.ts#L201-L219)、[gui/utils.ts:5](src/modules/downloader/gui/utils.ts#L5) | 死代码 + 多挂一个 App |
| 7 个 TabPanel 全部挂载，仅 CSS `hidden` | [TabPanel.vue:24](src/components/TabLayout/TabPanel.vue#L24)、[app.vue:95-155](src/modules/downloader/gui/app.vue#L95-L155) | DOM = 全部任务 × 行内控件 |
| 每行一个 `ConfirmDialog` + `Menu` + `uuid()` | [BaseTaskItem.vue:159](src/modules/downloader/gui/components/BaseTaskItem.vue#L159)、[BaseTaskItem.vue:378-394](src/modules/downloader/gui/components/BaseTaskItem.vue#L378-L394)、[BaseTaskItem.vue:506-516](src/modules/downloader/gui/components/BaseTaskItem.vue#L506-L516) | 节点数翻倍 |
| 操作逻辑在 File/Resource 两份复制，且无 `try/finally` | [FileTaskItem.vue:52-113](src/modules/downloader/gui/components/FileTaskItem.vue#L52-L113)、[ResourceTaskItem.vue:48-109](src/modules/downloader/gui/components/ResourceTaskItem.vue#L48-L109) | 抛错后永久 loading；行为漂移 |
| 状态→颜色/进度条模式是两份手写 Record | [BaseTaskItem.vue:123-147](src/modules/downloader/gui/components/BaseTaskItem.vue#L123-L147) | 加状态要改 6 处 |
| `>2GB` 百分比位运算溢出 | [FileTaskItem.vue:146](src/modules/downloader/gui/components/FileTaskItem.vue#L146) | 3GB 文件显示 0% |
| `bg-grey-700` 不是 Tailwind 默认色板 | [BaseTaskItem.vue:125](src/modules/downloader/gui/components/BaseTaskItem.vue#L125)、[style.css:1-2](src/style.css#L1-L2) | 该类不会生成 |
| 详情 props 快照 + 两层 deep watch | [app-taskdetail.vue:43-66](src/modules/downloader/gui/app-taskdetail.vue#L43-L66)、[ResourceTaskItem.vue:127-129](src/modules/downloader/gui/components/ResourceTaskItem.vue#L127-L129) | 进度每变一次遍历整棵树 |
| 默认 tab 设为任务创建时的 `init` | [main.ts:231-238](src/modules/downloader/main.ts#L231-L238) | 任务转 ongoing 后 tab 空白 |
| `downloadState` 只看根任务状态 | [main.ts:251-256](src/modules/downloader/main.ts#L251-L256) | 根任务卡 ongoing 时标题一直 `[↓]` |
| 一键重试入口缺失 | [app.vue:157](src/modules/downloader/gui/app.vue#L157)、[TODO.md:131-138](TODO.md#L131-L138) | 只能逐条点 |

### 1.3 三份报告中的错误或不精确之处

| 文档 | 条目 | 原文/倾向 | 我的裁定 | 证据 |
|---|---|---|---|---|
| ANALYSIS | A2 | “任一子任务 paused → 父 paused” | **不准确**：暂停 1 个文件会让整篇帖子显示已暂停；应是“无 active 且存在 paused → paused” | [task.ts:168-174](src/modules/downloader/types/base/task.ts#L168-L174)；详情里可单独暂停 aria2 文件 |
| ANALYSIS | A6 | `sleep` 后再检查状态即可取消 | **不够**：退避期间 `abort()` 对 error 状态是 no-op，最长要等一轮 sleep；必须可唤醒的等待 | [task.ts:193](src/modules/downloader/types/base/task.ts#L193) |
| ANALYSIS | 3.5 | 一键重试 UI 约 30 行；`retryAllFailed` 发起即返回 | **低估**：报告/取消/去重/计数/三语/测试约 1 人日；发起即返回丢掉“哪些好了、哪些还失败”的核心价值 | 本文 §2.7 |
| ANALYSIS | R6 | 把 `error` 塞进 `Progress` | **只能短期**：`Progress` 的文档语义是 `status/total/finished`，塞错误会让 `finished/total` 推理更难；应独立 `state.error` | [model.ts:36-55](src/modules/downloader/types/model.ts#L36-L55) |
| PROPOSAL | §4.3 | `deriveStatus` 无 `phase='failed'` / 不读 `state.error` | **硬伤**：expand 失败且 0 子任务 → `complete` | 本文 §1.1 探针 3 的机制 |
| PROPOSAL | §4.3 | `phase = ref(...)` + `get _progress()` | **硬伤**：Proxy 解包 ref；getter 每次新建 computed | 本文 §1.1 探针 4 |
| PROPOSAL | §4.5 | `runWithRetry` 对根任务 `engine.run(task)` | **硬伤**：根级重试会重跑整棵子树 | 叶子 `run()` 只挡 ongoing，不挡 complete（[browser/main.ts:65-70](src/modules/downloader/providers/browser/main.ts#L65-L70)） |
| PROPOSAL | §4.5 | `maxAttempts = autoRetry` | **少一次**：现有是首次 + N 次重试 | [provider.ts:62-69](src/modules/downloader/types/base/provider.ts#L62-L69)、[zh-Hans.ts:322-325](src/i18n/zh/zh-Hans.ts#L322-L325) |
| PROPOSAL | §4.2 | `TaskState.progress` 只有 `total/finished`，却当 `Progress` 用 | 类型不成立；且它批评 ANALYSIS 把 error 塞 Progress，自己又把 progress 塞 TaskState，同样是语义重载 | 本文 §2.2 |
| PROPOSAL | §4.7 | `useTaskActions` 的 `pending = ref(false)` | **只在单个组件内单飞**；主列表与详情窗各一份，仍可并发 | [FileTaskItem.vue:35](src/modules/downloader/gui/components/FileTaskItem.vue#L35)、[ResourceTaskItem.vue:35](src/modules/downloader/gui/components/ResourceTaskItem.vue#L35) |
| PROPOSAL | §4.7 | `STATUS_VIEW.init.color = 'bg-grey-700'` | Tailwind 默认无 `grey`，应 `bg-gray-700` | [BaseTaskItem.vue:125](src/modules/downloader/gui/components/BaseTaskItem.vue#L125) |
| PROPOSAL | P1 验收 | “现有 227 行 task.test.ts 全绿” | **不会**：测试直接写 `this.progress.status`、pause 用例依赖父级立即 paused；按 README 的 §3.5 保留叶子可写 progress 才能少改 | [task.test.ts:27-37](src/modules/downloader/types/base/task.test.ts#L27-L37)、[task.test.ts:191-196](src/modules/downloader/types/base/task.test.ts#L191-L196) |
| PROPOSAL | §4.6 | aria2 `13→fs`、`22→http(4xx)` | **不准确**：13 是 file already exists（allow-overwrite 下可重试）；22 是 HTTP response header bad；权威映射见 §2.6 | aria2 官方错误码 |
| PROPOSAL | §8 | “现在部分取消会整棵树 aborted” | **与代码不符**：单个子任务 abort 后父级会 `complete`，不是 `aborted` | [task.ts:153-158](src/modules/downloader/types/base/task.ts#L153-L158) |
| REVIEW | §10.11 | 合并路线保留 `refreshFromChildren()` 作为 no-op shim | **不建议**：派生模型下它是死方法，留着会让接手者以为还有 push 聚合；直接删，迁移期用测试锁行为 | 本文 §2.3 |
| REVIEW | D 清单 | 未提 aria2 轮询 `sendRequest` rejection | **新缺陷**：`setInterval(async …)` 无 catch，`run()` 的 promise 永不 resolve，叶子永久 ongoing | [utils/main.ts:213-239](src/modules/downloader/utils/main.ts#L213-L239)、[aria2/main.ts:252-278](src/modules/downloader/providers/aria2/main.ts#L252-L278) |
| REVIEW | D6 | 只提 `save` 分支不可取消 | 还有 **异常路径**：`saveAs`/`getFile()` 抛错时没有 catch，状态留在 ongoing | [browser/main.ts:72-82](src/modules/downloader/providers/browser/main.ts#L72-L82)、[misc-utils.ts:233-271](src/utils/helpers/misc-utils.ts#L233-L271) |
| REVIEW | D2 | 提了 `dir` 为空 + 文件名无分隔符时 `buildPath` 会抛错 | 条件正确，但没有把 **默认配置必现** 说透：`dir` 默认 `''`、`filename` 默认 `{Name}`，`buildPath('', 'a.jpg')` 首次下载就抛 `no seperator found` | [storage.ts:29](src/storage.ts#L29)、[storage.ts:75](src/storage.ts#L75)、[aria2/utils.ts:10-20](src/modules/downloader/providers/aria2/utils.ts#L10-L20) |
| REVIEW | 工作量 | 10–14 人日 | 我认为 **9–13 人日**（P0 0.5 + P1 2.5–3.5 + P2 1.5–2 + P3 2 + P4 1.5 + P5 2–3 + P6 1），差异主要在 UI 重构深度 | 本文 §4 |

### 1.4 三份报告都漏掉的缺陷（我补充）

1. **aria2 轮询异常会导致永久 ongoing。** `Aria2IntervalCallsManager.run()` 用 `setInterval(async () => { … await this.aria2.sendRequest(…) … })`，没有 try/catch；`aria2/main.ts` 的 `run()` 返回的 promise 只在回调看到终态或 abort 时 resolve。服务端重启/RPC 断连时，promise 永不 resolve，叶子永远 `ongoing`，父级也永远不收敛。这是比 `buildPath` 更常见的“卡下载中”。修复：轮询回调 try/catch，连续失败 N 次后 `stop` + `state.error = classify`，并让 `run()` 的 promise 以失败 resolve/reject。
2. **`save` 分支的异常没有落终态。** 浏览器/aria2 的 `save` 分支只 `await saveAs(...)` 然后置 complete；`saveAs` 内部 `getFile()`/`createObjectURL` 抛错时，状态停在 `ongoing`。修复：`doRun` 统一 try/catch，`save` 分支也走同一错误出口。
3. **aria2 默认设置首次下载必失败。** `providerSettings.aria2.dir` 默认 `''`，`filename` 默认 `{Name}`，`buildPath('', 'a.jpg')` 直接抛 `no seperator found`；`run()` 已经先把状态置 `ongoing`，异常没有 catch，`gid` 为空，`abort()` 又在 `!this.gid` 处 return → 永久 ongoing。修复：`dir` 为空时不要调用 `buildPath`，直接 `path2DirFile(target.path)`；并把 `run()` 全包 try/catch。
4. **`removeTask()` 对 `complete` 任务不会删除文件。** UI 的删除文件复选框只对支持 `abortFiles` 的 provider 显示，但 `abort()` 在 `complete` 状态直接 return；FSA 用户勾选“删除文件”后移除已完成任务，文件仍在。修复：删除文件不应复用 `abort()`，另设 `remove(taskId, deleteFiles)`，由 provider 决定能否删除已完成文件。
5. **`downloadState` 不识别“正在退避重试”。** 任务状态是 `error`、但 `retryAt` 已排定时器时，`downloadState` 返回 `none`，关闭页面不再确认、标题标记消失。修复：`downloadState`/标题标记递归检查 `state.retrying || retryAt != null`。
6. **`run()` 对 `aborted` 容器的行为仍是“重跑”而不是“重置后重跑”。** `run()` 只挡 ongoing/error；aborted 容器会把状态改回 ongoing 再跑子任务。browser/fsa 叶子在队列回调里看到 aborted 会跳过，于是父级 `complete`、0 文件；aria2 叶子没有这个 guard，又会真的重下。修复：`run()` 只负责“首次启动”，`restart()` 负责重置；`run()` 遇到 aborted/paused 应直接返回或要求先 restart。

---

## 2. 最终架构

### 2.1 分层与依赖方向

```
view
  STATUS_VIEW / TAB_VIEW 注册表
  useTaskBuckets / useTaskView / useTaskActions / useTaskConfirm
  TaskList（仅挂载当前 bucket）· TaskRow · 共享 Menu/Confirm
  downloaderUI store（visible/tab/detailStack/bulk/now）
        │ 只读状态、只发意图
        ▼
application
  BaseDownloadProvider（tasks / download / retryFailed / retryTask / removeTask）
  RetryScheduler（策略 / 退避 / 可取消等待 / 单飞 / 批量）
        │
        ▼
domain
  BaseTask.state（唯一可写运行时状态）
  BaseResourceTask（派生 progress / expand 生命周期 / 编排）
  BaseFileTask（一次传输 / 叶子 progress）
  classifyError / RetryPolicy / deriveContainerStatus
        │
        ▼
infrastructure
  browser / fsa / aria2 provider（doRun / pause / abort / 删除文件）
  apiRequest / request / download / aria2 RPC
```

三条硬规则：

1. **只有 `state`、叶子 `progress`、`subTasks` 是可写的响应式对象；容器 `progress` 是派生只读。**
2. **父子不互相写状态。** 子任务只改自己的 `progress/state`；父状态由 `computed` 派生。
3. **UI 不拼状态机。** 行内按钮只发 `retry/restart/abort/pause/unpause/remove` 意图，由 domain 决定合法性。

### 2.2 唯一可写状态：`TaskRuntimeState`

我**不**把 `progress` 放进 `state`，而是让二者职责分离：

- `state`：运行时元数据（名称、生命周期、尝试次数、错误、重试计划、用户意图）。
- `progress`：给 UI 的 `status/total/finished` 视图；叶子可写，容器派生。

这样既避免 PROPOSAL §4.2 的类型拼接问题，也避免 ANALYSIS R6 把错误塞进 `Progress` 的语义污染。

```ts
// domain/task-state.ts
export type TaskPhase = 'init' | 'expanding' | 'ready' | 'failed';
export type TaskIntent = 'none' | 'abort' | 'pause';

export interface TaskRuntimeState {
    name: string | null;

    /** 容器 expand 生命周期；叶子恒为 'ready' */
    phase: TaskPhase;

    /** 是否已经进入过 run；用于区分“展开完成但未开始”和“0 文件已完成” */
    started: boolean;

    /** 用户意图；abort 粘性到 restart，pause 到 unpause/restart */
    intent: TaskIntent;

    /** 已经开始的尝试次数（从 0 开始，每次执行前 +1） */
    attempt: number;

    /** 本次运行的最大重试次数快照：-1 无限，0 不自动重试 */
    maxRetries: number;

    /** 本任务自身错误（容器=expand，叶子=传输）；子任务错误用 firstError 派生 */
    error: TaskError | null;

    /** 下一次自动重试的计划时间；null 表示无计划 */
    retryAt: number | null;

    /** 正在执行一次尝试或等待退避 */
    retrying: boolean;

    /** 被 remove；所有循环在下一个检查点退出 */
    disposed: boolean;
}

export interface TaskError {
    kind: 'network' | 'timeout' | 'http' | 'rate-limit' | 'auth' | 'not-found'
        | 'fs' | 'quota' | 'permission' | 'unsupported' | 'aborted' | 'unknown';
    retryable: boolean;
    httpStatus?: number;
    retryAfterMs?: number;
    /** 面向用户的简短原因；UI 可优先按 kind/status 查 i18n */
    message: string;
    /** 原始错误，仅日志/调试用；markRaw 包裹 */
    cause?: unknown;
    at: number;
}
```

任务基类：

```ts
export abstract class BaseTask {
    readonly id = uuid();
    abstract readonly type: 'resource' | 'file';
    readonly state: TaskRuntimeState = reactive({
        name: null,
        phase: 'init',
        started: false,
        intent: 'none',
        attempt: 0,
        maxRetries: 0,
        error: null,
        retryAt: null,
        retrying: false,
        disposed: false,
    });

    abstract get progress(): Readonly<Progress>;

    get status(): Status { return this.progress.status; }
    get name(): string | null { return this.state.name; }
    set name(value: string | null) { this.state.name = value; }

    constructor() {
        // 关键：任务实例本身不进 Vue 代理；响应式只来自 state/progress/subTasks
        markRaw(this);
    }
}
```

> `markRaw(this)` 同时解决三件事：REVIEW §3.2 的 ref 解包、C9 的 `resource/target` 深代理、以及“方法里的 `this` 是裸实例还是 Proxy”的不确定性。`task.state` 本身是 `reactive`，所以 UI 仍然更新。

叶子：

```ts
export abstract class BaseFileTask extends BaseTask {
    public readonly type = 'file';
    /** 叶子进度是唯一可写状态；保留 `task.progress.status = ...` 的既有写法 */
    private readonly _progress = reactive<Progress>({ status: 'queue', total: -1, finished: -1 });
    private _running: Promise<void> | null = null;

    get progress(): Progress { return this._progress; }

    /** 一次传输；失败必须 throw，由 run() 统一分类/落态 */
    protected abstract doRun(): Promise<void>;

    async run(): Promise<void> {
        if (this.state.disposed || this.state.intent === 'abort') return;
        return this._running ??= this.runWithPolicy().finally(() => { this._running = null; });
    }

    protected async runWithPolicy(): Promise<void> { /* 见 §2.5 */ }

    /** 手动重试：取消退避、重置 attempt、立即执行首轮；之后仍按策略继续 */
    async retry(): Promise<void> { /* 见 §2.4 */ }

    /** 重置并从头执行（叶子没有子树，deleteFiles 由 provider 处理） */
    async restart(deleteFiles = false): Promise<void> { /* abort -> reset -> run */ }
}
```

容器：

```ts
export abstract class BaseResourceTask extends BaseTask {
    public readonly type = 'resource';
    public readonly subTasks: TaskLike[] = reactive([]);
    public parent: BaseResourceTask | null = null;
    public readonly resource: Resource;

    private readonly _progress = computed<Progress>(() => {
        const status = deriveContainerStatus(this.state, this.subTasks);
        const ready = this.state.phase === 'ready';
        return {
            status,
            total: ready ? this.subTasks.length : -1,
            finished: ready
                ? this.subTasks.filter(t => t.progress.status === 'complete').length
                : -1,
        };
    });

    get progress(): Readonly<Progress> {
        // 即使未来有人把任务塞进别的 reactive 容器，这里也不会踩 ref 解包
        return (toRaw(this) as this)._progress.value;
    }

    private _running: Promise<void> | null = null;

    async run(): Promise<void> {
        if (this.state.disposed || this.state.intent === 'abort') return;
        return this._running ??= this.runInternal().finally(() => { this._running = null; });
    }

    protected async runInternal(): Promise<void> {
        await this.ensureExpanded();
        if (this.state.phase !== 'ready' || this.state.intent === 'abort' || this.state.disposed) return;

        this.state.started = true;
        await Promise.allSettled(this.subTasks.map(t =>
            isSettled(t) ? undefined : t.run()
        ));
    }
}
```

### 2.3 容器派生规则

```ts
const ACTIVE = new Set<Status>(['init', 'queue', 'ongoing']);

export function deriveContainerStatus(
    state: TaskRuntimeState,
    children: readonly TaskLike[],
): Status {
    if (state.intent === 'abort') return 'aborted';           // 根级取消：粘性
    if (state.phase === 'failed' || state.error) return 'error'; // 容器自身 expand 失败
    if (state.phase === 'init') return 'init';
    if (state.phase === 'expanding') return 'ongoing';
    if (!state.started) return 'queue';                       // 展开完成但未 run

    // 用户点了暂停：立即反馈；但全已完成时不应显示暂停，子任务已出错时错误优先
    const hasPausable = children.some(c =>
        c.progress.status === 'paused' || ACTIVE.has(c.progress.status));
    if (state.intent === 'pause' && hasPausable && !children.some(c => c.progress.status === 'error'))
        return 'paused';

    if (children.some(c => ACTIVE.has(c.progress.status))) return 'ongoing';
    if (children.some(c => c.progress.status === 'error')) return 'error';
    if (children.some(c => c.progress.status === 'paused')) return 'paused';

    return 'complete';                                        // 含空子树、全 complete/aborted
}
```

派生矩阵（实现时逐行写测试）：

| 条件（按顺序） | 结果 | 说明 |
|---|---|---|
| `intent === 'abort'` | `aborted` | 根级取消粘性，直到 `restart` |
| `phase === 'failed'` 或 `state.error` | `error` | **PROPOSAL 漏掉** |
| `phase === 'init'` | `init` | 尚未开始 expand |
| `phase === 'expanding'` | `ongoing` | 展开中 |
| `!started` | `queue` | **REVIEW 补充**：展开完成未 run，不能 complete |
| `intent === 'pause'` 且存在 paused/active 子任务、无子 error | `paused` | **REVIEW 补充 + 微调**：暂停立即反馈；全已完成时不误显示暂停 |
| 任一子 `init/queue/ongoing` | `ongoing` | 活动优先于 error，避免提前跳 error tab |
| 任一子 `error` | `error` | 全部 settle 后才 error |
| 任一子 `paused` | `paused` | 无活动、有暂停 |
| 其余 | `complete` | 子级 aborted 只计数、不上卷 |

`finished` 用“直接子任务中 complete 的数量”，`total` 用直接子任务数；容器 `complete` 时可能出现 `finished < total`（有子任务被单独取消），UI 必须额外显示“已取消 N”，不能只看百分比。失败的子任务数用 `failed`，被取消数用 `cancelled`，作为独立 computed，不塞进 `Progress`。

### 2.4 生命周期与命令契约

| 命令 | 叶子 | 容器 | 备注 |
|---|---|---|---|
| `run()` | 单飞；首轮 + 按策略自动重试 | `ensureExpanded()`（含 expand 重试）+ 并发 `run()` 子任务 | 单飞：重复调用返回同一 promise |
| `retry()` | 若 `error`：取消退避、重置 attempt、立即重试 | 若 `phase='failed'`：重新 expand；否则递归重试 error 子任务 | 不清空 complete 子任务、不写父级 |
| `retryOnce()` | 只执行一次尝试，失败后按策略排定时器 | 递归到 error 叶子/expand | 一键重试用，保证“首轮报告”能结束 |
| `restart(deleteFiles)` | `abort` → 重置 → `run` | 递归重置子树；expand 失败则清空子任务重展开 | 替代 UI 的 `abort + run` |
| `abort(deleteFiles)` | 取消退避、置 `intent='abort'`、abort 传输、await 单飞 | 递归子任务 + 取消子树定时器 | 对 init/expanding/paused/error 都生效 |
| `pause()/unpause()` | provider 实现 | 设/清 `intent='pause'`，转发子任务 | 不再直接写容器 `progress.status` |
| `removeTask(id, deleteFiles)` | provider：`disposed=true`、`cancelSubtree`、`await abort`、splice | 同左 | 返回 `Promise<boolean>`，UI await |

`run()` 的所有返回路径必须落终态或至少让 `_running` resolve；`abort()` 会在 `intent='abort'` 后 `await _running`。`restart` 必须递归重置：容器 `phase` 回到 `init`（若 expand 失败过则清空子任务）、叶子 `progress.status='queue'`、`attempt=0`、`error=null`、`retryAt=null`、`retrying=false`。

### 2.5 重试调度器

**核心边界：**

```ts
// 叶子：只包裹一次传输
await scheduler.runWithPolicy(leaf, () => leaf.doRun());

// 容器：只包裹一次 expand
await scheduler.runWithPolicy(container, () => container.expandOnce());
```

容器 `run()` **不**调用 `scheduler.runWithPolicy` 包裹“全部子任务”；否则根级重试会把已成功的兄弟文件全部重下。

**策略：**

```ts
export interface RetryPolicy {
    /** 每次读取设置，保证运行中修改生效 */
    maxRetries(): number;          // 0 关闭，-1 无限
    baseDelayMs: number;           // 800
    maxDelayMs: number;            // 30_000
    factor: number;                // 2
    jitter: number;                // 0.2
    random(): number;
    now(): number;
    isRetryable(error: TaskError): boolean;
    delayFor(attempt: number, error: TaskError | null): number;
}
```

- `attempt` 从 1 开始；`retriesUsed = attempt - 1`；`maxRetries >= 0 && retriesUsed >= maxRetries` 停止。
- 退避：`min(maxDelay, base * factor ** (attempt - 1))` 加 ±jitter；429 的 `retryAfterMs` 优先。
- `autoRetry=0`：只尝试一次；`-1`：无限，但退避上限仍为 `maxDelay`，且可取消。
- **每次 attempt 失败后**重新读取 `maxRetries()`，设置运行中修改对下一次失败生效。

**时序：**

```
runWithPolicy(task, once)
  loop:
    if (disposed || intent === 'abort') return
    task.state.attempt++
    task.state.retrying = true
    task.state.retryAt = null
    task.progress.status = 'ongoing'
    try:
      await once()
      task.progress.status = 'complete'
      task.state.error = null
      task.state.retrying = false
      return
    catch err:
      if (intent === 'abort') { progress='aborted'; retrying=false; return }
      e = classifyError(err)
      task.state.error = e
      task.progress.status = 'error'
      if (!e.retryable || exhausted) { retrying=false; return }
      delay = policy.delayFor(attempt, e)
      task.state.retryAt = now + delay
      cancelled = await scheduler.wait(task, delay)   // 可被 abort/retryNow 唤醒
      if (cancelled) { retrying=false; return }
```

**取消：**

- `scheduler.cancel(taskId)`：清定时器 + 唤醒等待 + 设置 cancelled；`abort`/`remove`/`restart` 调用。
- `scheduler.cancelSubtree(task)`：递归所有子任务。
- `scheduler.cancelAll()`：provider 切换/页面卸载。
- 手动 `retryNow(task)`：`cancel` 唤醒退避 → `await _running` → 重置 attempt → 立即 `run()`；若传输正在执行，返回同一 in-flight，不双跑。
- `-1` + abort：等待被唤醒，循环退出，不紧循环。

**单飞：**

- 每个任务一个 `_running`；`run()` 返回同一个 promise。
- `RetryScheduler` 另维护 `inflight: Map<taskId, Promise>` 作为跨入口保险（自动/手动/批量）。
- UI 的 `pending` 也按 `taskId` 模块级共享，而不是每个组件一个 `ref`。

**状态与父级的约定：**

- 退避期间叶子保持 `status='error'` + `retrying=true` + `retryAt`；父级按子任务 `status` 派生，所以父级仍是 `error`。
- 这样失败任务不会在 error tab 中消失，一键重试的目标集合稳定；`downloadState`/标题标记递归检查 `retrying`，避免“正在重试却像没在下载”。
- 如果你更希望父级在退避期间显示 ongoing，只需把 `retrying` 计入 `ACTIVE`；但我不推荐，因为它会让 error tab 抖动。

### 2.6 错误模型与采集矩阵

```ts
export function classifyError(err: unknown, context: 'transfer' | 'expand'): TaskError {
    // 1. 已是 TaskError：直接返回（保留 retryAfter/httpStatus）
    // 2. HttpError / TransportError：按 status 分类
    // 3. DOMException：AbortError/NotAllowedError/QuotaExceededError…
    // 4. FeatureNotSupportedError：unsupported
    // 5. TypeError：network
    // 6. 其他：unknown（默认 retryable=true，避免网络抖动直接判死）
}
```

| 来源 | 现状 | 需要改成 |
|---|---|---|
| `GM_download` | `onload` status 被丢弃；`onerror` 只有 `{error, details:string}` | `onload` status>=400 → `TransportError('http', status)`；`not_permitted/not_enabled/not_supported` → permission/unsupported（不可重试）；`not_succeeded` → network（可重试） |
| browser 重试 | 没有 `conflictAction` | `conflictAction: 'overwrite'`（或首轮 `uniquify`、重试 `overwrite`，需文案提示覆盖风险） |
| FSA 原生 fetch | `!response.ok` 抛普通 `Error` | 抛 `HttpError(status, retryAfterMs)`；4xx 不兜底，只有 `TypeError`（CORS/网络）才走 GM_xhr |
| FSA GM_xhr 兜底 | 4xx 也 resolve，错误页写文件 | `request` 暴露 status；非 2xx 抛 `HttpError`，不要把错误页写进文件 |
| FSA 权限 | `ensurePermission` 返回 false 被忽略 | false → `TaskError('permission', retryable=false)`，提示重新授权 |
| aria2 轮询 | 只取 `status/totalLength/completedLength` | 加 `errorCode/errorMessage`；轮询 `sendRequest` try/catch；连续失败标 error |
| aria2 `addUri` | 只传 `{dir,out}` | `{dir, out, 'max-tries':1, 'allow-overwrite':'true', 'auto-file-renaming':'false', 'continue':'true'}`；`dir=''` 时不要 `buildPath` |
| aria2 错误码 | 未取 | 2/5/6/19/21/22/23 可重试（network/http）；3/4/24/28 不可重试；9/15/16/17/18 归 fs（不可重试）；13 file already exists 在 allow-overwrite 下可重试一次；11 先 remove 旧 gid |
| expand / API | `throw new Error(data.error)`，无 status；错误响应被缓存 | `apiRequest` 暴露 status，`isErrorResponse` 不缓存；抛 `ApiError(status, message)`；旧缓存版本化/清理 |
| `save` | 无 try/catch、不可取消 | 包 `doRun` 的统一 try/catch；`saveAs` 后检查 `intent='abort'`；无法真正取消时至少不误标 complete |

`retryable` 规则：

- 可重试：`network`、`timeout`、`rate-limit`、5xx、408/425/429、aria2 2/5/6/19/22。
- 不可重试：`auth`（401/403）、`not-found`（404）、`permission`、`unsupported`、`aborted`、aria2 3/4/24/28。
- `fs`/`quota`：默认不可重试（磁盘满继续重试无意义），但提供“强制重试”入口；如果 13 是文件已存在，在 `allow-overwrite` 下允许一次。
- `unknown`：默认可重试，但受 `autoRetry` 上限约束；`-1` 时用户要能取消。

### 2.7 一键重试

**领域 API：**

```ts
export interface BulkCounts {
    total: number;
    retried: number;
    succeeded: number;
    failed: number;
    skipped: number;      // 不可重试且未强制
    cancelled: number;
    pending: number;
}

export interface BulkRetryReport {
    status: 'running' | 'done' | 'cancelled';
    roots: BulkCounts;    // 根任务视角
    files: BulkCounts;    // 失败叶子视角
    startedAt: number;
    finishedAt: number | null;
}

export interface BulkRetryHandle {
    readonly report: Reactive<BulkRetryReport>;
    readonly done: Promise<BulkRetryReport>;
    cancel(): void;
}

export abstract class BaseDownloadProvider {
    retryTask(taskId: string): Promise<void>;
    retryFailed(opts?: {
        includeNonRetryable?: boolean;
        concurrency?: number;      // 默认 3，独立于文件下载 concurrent
    }): BulkRetryHandle;
}
```

**语义：**

1. **目标集合**：根任务中“子树存在 error 叶子”或“容器自身 expand 失败”的任务；默认跳过 `retryable=false` 的叶子并计入 `skipped`。
2. **最小根**：根列表本身就是最小根；将来详情窗支持“本子树重试”时再在子树内收集“最小 error 根”。
3. **首轮**：每个目标调用 `retryOnce()`（重置该子树 error 叶子的 attempt、取消定时器、立即尝试一次）；`done` 在“所有目标的首轮尝试都落终态”时 resolve，**不等** `autoRetry=-1` 的后续自动重试。expand 失败的目标先重试一次 expand；若展开成功产生了新叶子，把这些新叶子也纳入本轮首轮尝试，`files` 以展开后的失败叶子为基准。
4. **后台**：首轮失败后仍按策略排定时器继续；报告写“已重试 X：成功 Y，仍失败 Z（将继续自动重试）”。
5. **取消**：`cancel()` 清所有目标子树的定时器 + 中止 in-flight；被取消叶子保留 `error`（不要改成 `aborted`，否则会跑到“已取消”tab），报告 `cancelled`。
6. **单飞**：运行期间重复点击返回同一个 handle。
7. **并发**：根间默认 3；叶子传输仍由 provider `Queue` 限流；不要复用 `concurrent`（那是文件传输队列配置）。

**UI：**

- 错误 tab 底部工具条（`Dialog` 的 `footer` 插槽现成）：
  - 静态：`失败任务 N · 失败文件 M（可重试 K）` `[一键重试]` `[强制重试不可重试项]` `[全部移除]`
  - 运行中：`重试中 3/12 …` `[取消]`
  - 结束 toast：成功/仍失败/跳过/取消
- 错误 tab 红色计数 badge；无失败时按钮隐藏。
- 菜单命令 `kd-retry-failed`：无失败任务时 toast “没有失败任务”。
- 行内保留单条重试；不可重试行显示灰色“不可重试”徽标，重试按钮变菜单项“强制重试”。
- 控制台 API：当前模块 `export` 不会挂到 `window`；若要控制台调用，需显式挂到 `unsafeWindow`，否则只通过菜单/内部模块。

### 2.8 UI 架构

**状态注册表**（唯一事实源）：

```ts
export type TaskAction = 'retry' | 'forceRetry' | 'restart' | 'abort' | 'pause'
    | 'unpause' | 'remove';
export type TabBucket = 'active' | 'paused' | 'complete' | 'aborted' | 'error';

export const STATUS_VIEW: Record<Status, {
    i18n: string;
    color: string;
    bar: 'determinate' | 'indeterminate' | 'auto';
    bucket: TabBucket;
    rank: number;
    actions: readonly TaskAction[];
}> = {
    init:     { i18n: 'init',     color: 'bg-gray-700',  bar: 'indeterminate', bucket: 'active',   rank: 0, actions: ['abort', 'remove'] },
    queue:    { i18n: 'queue',    color: 'bg-primary',   bar: 'determinate',   bucket: 'active',   rank: 1, actions: ['abort', 'remove'] },
    ongoing:  { i18n: 'ongoing',  color: 'bg-primary',   bar: 'auto',          bucket: 'active',   rank: 2, actions: ['pause', 'abort', 'restart', 'remove'] },
    paused:   { i18n: 'paused',   color: 'bg-gray-400',  bar: 'determinate',   bucket: 'paused',   rank: 3, actions: ['unpause', 'abort', 'restart', 'remove'] },
    complete: { i18n: 'complete', color: 'bg-green-600', bar: 'determinate',   bucket: 'complete', rank: 4, actions: ['restart', 'remove'] },
    aborted:  { i18n: 'aborted',  color: 'bg-gray-400',  bar: 'determinate',   bucket: 'aborted',  rank: 5, actions: ['restart', 'remove'] },
    error:    { i18n: 'error',    color: 'bg-red-600',   bar: 'determinate',   bucket: 'error',    rank: 6, actions: ['retry', 'restart', 'remove'] },
};
```

`actions` 还要按能力收窄：

- `pause` 需要 provider features 包含 `pause`；
- `retry` 只在 `firstError.retryable` 时显示，否则换成 `forceRetry` 菜单项；
- `abort` 现在覆盖 `init/paused/error`，不再只限 `queue/ongoing`；
- `remove` 只对根任务显示。

**Tab 分组**（解决 init/queue 空白）：

- `active`（init/queue/ongoing）、`paused`、`complete`、`aborted`、`error`，可选 `all`。
- 默认 `active`；不再单列 `init`/`queue`。
- 每个 tab 带计数；`error` 用红色 badge。

**组合式函数：**

```ts
useTaskBuckets(provider)  // 一次遍历 -> Record<TabBucket, TaskLike[]> + counts
useTaskView(task)         // percent/caption/statusText/errorText/retryLabel/busy
useTaskActions(task)      // 模块级 pending Map + try/finally + 领域方法
useTaskConfirm()          // 共享 ConfirmDialog + 删除文件复选框
useRetryCountdown()       // 全局 1s ticker，只有存在 retrying 时运行
```

- `percent` 统一：`total > 0 ? min(100, finished/total*100) : (status==='complete' ? 100 : 0)`；删除位运算。
- `caption`：文件用字节格式化，容器用“已完成/失败/已取消”计数；不要在 3 个组件里各写一遍。
- `errorText`：容器递归 `firstError`；叶子 `state.error.message`；截断 + tooltip。
- `retryLabel`：`重试 2/3`；`-1` 显示“无限重试中”。
- `useTaskActions` 的 `pending` 用模块级 `Map<taskId, Set<action>>`，主列表和详情共享单飞。

**列表：**

- `app.vue` 只挂载当前 bucket 的行：`<div v-if="tab === bucket">` 包住 `v-for`；`TabPanel` 仍保留（settings 也在用），不要把 `TabPanel.vue` 的 `hidden` 逻辑改掉。
- 行根加 `content-visibility: auto; contain-intrinsic-size: auto 64px;`；它省绘制/布局，不省 DOM 创建，所以先做“仅挂载当前 bucket”。
- 共享一个 `ConfirmDialog` + 一个 `Menu` 放 `app.vue` 根部；行内只 `emit('action', { action, task, event })`。`ConfirmationOptions` 没有任意 `data` 字段，删除文件勾选状态放在模块级 `pendingConfirm` ref，不要塞进 `require()`。
- 空状态：每个 bucket 一段占位文案。

**详情：**

- 复用 `main.ts` 已创建的常驻 `rootTaskDetail`，或用 `downloaderUI.detailStack`；不再每次点击 `createShadowApp(AppTaskDetail)`。
- `AppTaskDetail` 直接渲染 `top.subTasks`，不做 props 快照/内部拷贝/`deep: true`；嵌套点击 `pushDetail`，面包屑 `popDetail`。
- 这样也修掉 TODO.md 第 44 行“详情打开后新增子任务不显示”的 bug。
- `rootTaskDetailInjectionKey` 可以删除，或只保留兼容；不要再用 root 实例当“详情控制器”。

**UI store：**

```ts
export const downloaderUI = reactive({
    visible: false,
    tab: 'active' as TabBucket,
    detailStack: [] as TaskLike[],
    bulk: null as BulkRetryHandle | null,
    now: Date.now(),
    open(tab?: TabBucket) { this.tab = tab ?? this.tab; this.visible = true; },
    showDetail(task: TaskLike) { this.detailStack = [task]; },
    pushDetail(task: TaskLike) { this.detailStack.push(task); },
    popDetail() { this.detailStack.pop(); },
});
```

- `main.ts` 的命令、`downloadResource`、`app.vue` 都读写它；`downloadResource` 改为 `downloaderUI.open('active')`，不再 `root.tab = status`。
- `createShadowApp` 的 `root` 只保留 `defineExpose` 兼容，不再承担状态职责；不要全局改 `ui-utils` 的 props workaround（settings/misc 也在用）。

### 2.9 响应式边界规范（写进贡献指南）

1. 任务实例 `markRaw(this)`；`resource`、`target`、`state.error.cause` 也 `markRaw`。
2. 会被 UI 读取且会变化的字段，必须位于 `reactive`/`ref`/`computed` 内：`state.*`、叶子 `progress`、`subTasks`。
3. 容器 `progress` 只读；叶子 `progress` 可写；`TaskLike.progress` 改成 `Readonly<Progress>`，写入点会变成类型错误，正好逐个清理。
4. 不要在类实例上放 `ref/computed` 字段再通过 `reactive` 容器访问；必须放时，用 `toRaw(this)` 访问（见 `_progress`）。
5. 不要 `watch(deep: true)` 监听含 `parent` 指针的任务树；监听 `subTasks.length` 或直接渲染响应式数组。
6. 异步 UI 操作必须 `try/finally`；错误要有用户可见反馈。
7. 进度事件节流（rAF 或 100ms），完成时强制 flush 最终值；aria2 已经是 1s 轮询，不需要再节流。

---

## 3. 与三份文档的逐项取舍

| 议题 | ANALYSIS | PROPOSAL | REVIEW | 我的裁定 |
|---|---|---|---|---|
| 聚合模型 | `refreshFromChildren()` push，最小改动 | 容器 `progress` 派生 | 同意派生，push 只作过渡 | **派生为终态**；不保留 shim，迁移期用测试锁行为 |
| 重试执行单元 | 根任务循环，失败叶子执行 | `engine.run(root)` 语义不清 | 叶子/expand 才 attempt，容器只编排 | **采纳 REVIEW** |
| `autoRetry` 语义 | 首次 + N 次（现有） | `maxAttempts=autoRetry` | 保留“重试次数” | **首次 + N 次；按文件** |
| 暂停聚合 | 任一子 paused → 父 paused | 全部 paused 才 paused，部分 paused → ongoing | 无活动 + 有 paused → paused | **采纳 REVIEW**（部分暂停且仍有活动 → ongoing；无活动 → paused） |
| aborted 上卷 | 父 complete（现状） | 子 aborted 只计数、不上卷；root 用 intent | 同意 | **不上卷；root 用 `intent='abort'`；UI 显示已取消 N** |
| 错误放哪 | 塞进 `Progress` | 独立 `state`，但 `state` 又含 progress | `state.error` + `firstError` | **独立 `state.error`；progress 不掺错误** |
| 一键重试 | fire-and-forget，30 行 | `BulkReport`，但缺 done/cancel/单位 | 首轮 + 后台 + 双视角报告 | **采纳 REVIEW，补 `done`/`cancel`/root+file 计数** |
| 重试取消 | sleep 后检查，不能及时取消 | 定时器可取消 | 可唤醒等待 | **可唤醒等待 + `cancelSubtree`** |
| UI 结构 | 小修 | 注册表/组合式/仅挂当前 tab/共享 overlay/UI store | 同意，细化 | **采纳，但先做注册表/组合式/仅挂当前 tab；共享 overlay 放 P5** |
| 详情 | 删快照/deep watch | 复用常驻实例 + 栈 | 同意 | **复用 `detailStack`，删 injection dead code** |
| Tab | 6.2 待评审 | 7 个 tab | 隐藏 init、默认 ongoing | **bucket：active/paused/complete/aborted/error，默认 active** |
| 新状态 `partial` | 待评审 | 不建议新增 | 不建议新增 | **不新增；用 badge/计数表达** |
| 引入 Pinia/虚拟列表 | 不引入 | 不引入，先 content-visibility | 同意 | **不引入** |
| 任务持久化 | 6.2 待评审 | 本次不做 | 本次不做 | **本次不做；后续 IndexedDB 失败快照** |

---

## 4. 实施计划

> 原则：先让状态可信，再让错误可分类，再谈策略，最后才谈批量与 UI。每一阶段可独立合并、可回滚。

| 阶段 | 内容 | 主要文件 | 验收 | 估时 |
|---|---|---|---|---|
| **P0** 回归测试 | 把 4 个探针转成正式用例（先按现状断言/`it.fails` 或反向断言），锁住 4 个 P0；补 `>2GB`、`bg-gray-700` | `types/base/task.test.ts`、新增 `task-state.test.ts` | 测试能稳定复现 4 个缺陷 | 0.5d |
| **P1** 状态/生命周期（止血） | `TaskRuntimeState` + `markRaw` + 容器派生 + `phase/started/failed/intent` + `name` getter/setter + `run` 单飞 + `abort` 全状态 + `restart` + `remove` + 删除父级写入 + `runPromise` 全路径 resolve | `types/base/task.ts`、`model.ts`、`provider.ts`、三个 provider 的 `run/retry/abort` 改造 | 4 个探针转绿；现有测试迁移后全绿；不再出现“重试后父 complete / 根 ongoing” | 2.5–3.5d |
| **P2** 错误采集 | `TaskError`/`classifyError`；`request` 暴露 status；`download()` 保留 status；FSA 404 不兜底 + 兜底检查 status；`ensurePermission` false；aria2 轮询 `errorCode/errorMessage` + try/catch；API 错误不缓存；`>2GB` 修复 | `network-utils.ts`、`api/main.ts`、`fsa/*`、`aria2/*`、`browser/*` | 失败原因可见；404/403/权限不被自动重试；错误页不再写成文件 | 1.5–2d |
| **P3** 重试引擎 | `RetryPolicy` + `RetryScheduler` + 每叶子 `attempt` + 退避/抖动/上限/Retry-After + 可取消等待 + 手动/自动单飞 + `autoRetry` 语义；`runWithRetry` 退化/删除；aria2 幂等参数 | `application/retry/*`、三个 provider、`provider.ts` | fake timers 覆盖退避、取消、`-1`+abort、手动重试、设置热更新；根级重试不重下兄弟 | 2d |
| **P4** 一键重试 | `retryFailed`/`BulkRetryHandle` + 首轮报告 + 根/文件计数 + 取消 + 根间并发 3 + `retryTask`；错误 tab 工具条、tab badge、toast、菜单命令、三语 | `provider.ts`、`gui/app.vue`、新增 `TaskToolbar.vue`、i18n×3 | 20 个失败任务一键重试：报告准确、可取消、重复点击无副作用 | 1.5d |
| **P5** UI 架构 | `STATUS_VIEW`/`TAB_VIEW` + `useTaskBuckets/useTaskView/useTaskActions` + 仅挂载当前 bucket + 共享 Menu/Confirm + `downloaderUI` store + 详情栈复用 + 空状态/计数 | `gui/status-view.ts`、`gui/app.vue`、`BaseTaskItem.vue`、`FileTaskItem.vue`、`ResourceTaskItem.vue`、`app-taskdetail.vue`、`main.ts` | 新增一个状态只改注册表；7 状态按钮/文案不变；1000 任务切 tab 不卡；详情无泄漏 | 2–3d |
| **P6** 收尾 | 进度节流、`markRaw(resource/target)` 清理、`downloadState`/标题 `[!]`、i18n 错误文案、文档、删除 dead code、`TODO.md` | 多个 | 回归清单全过 | 1d |

**顺序理由：**

- P1 修“状态可信”，P2 修“错误可分类”，P3 才谈“策略”，P4 才谈“批量”；P5/P6 可以在 P1 后并行，但**不要先做 UI 再做状态**。
- 如果只想先解决用户最痛的“失败显示完成/一直下载中/不能一键重试”，先做 P0 + P1 的止血版（2–3 人日），再 P3/P4。
- 三 provider 的 `doRun` 改造建议一起做；aria2 的 RPC 错误单独测，浏览器/FSA 用 mock 测。

---

## 5. 测试矩阵

### 5.1 派生/状态

| 用例 | 输入 | 期望 |
|---|---|---|
| 首次 run 有一个失败 | 2 文件、1 失败 | 父 `error`，`finished=1`，失败子 `error` |
| 重试仍失败 | 上例，子 retry 仍失败 | 父仍 `error`，`finished=1`（不能 complete） |
| 重试成功 | 上例，子 retry 成功 | 父 `complete`，`finished=2` |
| 多层嵌套失败 | root → child → 1 file 失败 | root/child 都 `error` |
| 子资源重展开成功 | child expand 第一次抛错、第二次成功 | root 最终 `complete`，`finished=1` |
| 子资源重展开失败 | child expand 两次都抛错 | root `error`（不是 ongoing） |
| 叶子 retry 抛错 | retry 抛异常 | root `error`（不是 ongoing） |
| 叶子 run 置 ongoing 后抛错 | 模拟 aria2 addUri 失败 | 叶子必须 `error`；root `error` |
| expand 失败 + 0 子任务 | API 404 | 容器 `error`，不能 `complete` |
| 展开完成但未 run | `phase='ready'`, `started=false` | `queue`，不能 `complete` |
| 空容器 + run 过 | 0 文件 | `complete` |
| 全 paused | 子任务都 paused | 父 `paused` |
| 部分 paused + 其余 complete | 1 paused + 1 complete | 父 `paused`（不是永远 ongoing） |
| 部分 paused + 其余 ongoing | 1 paused + 1 ongoing | 父 `ongoing` |
| 部分取消 | 1 aborted + 1 complete | 父 `complete`，`finished=1/2`，UI 显示已取消 1 |
| abort 根 | 子任务 hanging | 父/子都 `aborted` |
| abort 单子 | 父 running，子 abort | 父按聚合收敛（当前为 complete + 已取消） |

### 5.2 生命周期

- `run()` 单飞：连续调用两次返回同一 promise，只执行一次。
- `abort` 在 init/expanding/backoff/in-flight 四种时机都能退出。
- `remove` 在 expanding/backoff 时停止后续；`run` 不再写文件。
- `restart` 从 error/aborted/complete 都能真正重来；aborted 容器不能 0 文件 complete。
- `runPromise`/`_running` 在所有返回路径 resolve；`abort()` 不永久挂起。
- 叶子 `run()` 同步抛错/异步 reject 都落 `error`。

### 5.3 重试

- `autoRetry=3`：首次 + 3 次重试 = 4 次尝试（保留“重试次数”语义）。
- `autoRetry=0`：只 1 次；`-1`：无限，但 abort/remove 能退出。
- 退避单调、jitter 上下界、`maxDelay` 封顶、429 `Retry-After` 优先。
- 设置运行中修改对下一次失败生效。
- 不可重试错误不排定时器；强制重试可执行一次。
- 根级重试不重下 complete 兄弟。
- 手动重试在退避期间取消定时器并立即执行；在 in-flight 期间不双跑。

### 5.4 错误采集

- `GM_download` onload 404（TM）；VM 无 status 的降级。
- FSA 原生 404 不兜底；FSA 兜底 500 抛错；错误页不写文件。
- aria2 `errorCode` 3/6/9/13/19/22/24；轮询 RPC 断连落 error；`dir=''` 不抛错。
- expand 404/500 分类；API 错误响应不缓存；旧缓存清理。

### 5.5 一键重试

- 20 个失败根、嵌套失败、混合不可重试、重复点击、`-1` + cancel、移除中途。
- `roots`/`files` 计数准确；`done` 在首轮结束 resolve；后台仍继续。
- cancel 后任务保持 `error`，报告 `cancelled`；不跳到 aborted tab。

### 5.6 UI/手工

- 7 状态按钮/文案与现在一致（除新增 abort 可用状态）。
- 语言切换、1000 行切 tab、详情嵌套/返回、共享确认框的删除文件勾选。
- 3GB 文件百分比正常；`downloadState`/标题标记在退避期间仍显示下载中。
- 详情打开后新增子任务能实时显示（修 TODO.md #44）。

---

## 6. 风险与需要拍板的点

### 6.1 风险

- **`markRaw` 漏字段**：任务实例不再被代理，任何“以为会自动响应式”的普通字段都不会更新；用测试矩阵锁 `name/status/total/finished/error/attempt/retrying` 的响应性。
- **派生语义变化**：部分暂停/部分取消/空子树的显示会变；先按 §2.3 的表写测试，再改 UI 文案。
- **按文件重试**：`autoRetry=3` 从“根任务 3 轮”变成“每个失败文件 3 次”，失败文件多时请求量增加；靠 `Queue` 和退避上限控制，并在设置文案里写清“每个失败文件”。
- **aria2 覆盖**：`allow-overwrite` 会覆盖同名文件；在设置/确认文案里提示，或只在 `attempt>1` 时启用。
- **API 缓存版本**：修了“不缓存错误”后，旧错误缓存还在；需要 bump cache key/version 或提示清理。
- **批量无限策略**：坚持“等策略结束”在 `-1` 下不可用；按本文“首轮 + 后台”实现。
- **改造面大**：P1 同时动 3 个 provider；建议先 browser+fsa，aria2 单独一个 PR，但接口一次定好。

### 6.2 需要你拍板的 5 个点（我的建议已加粗）

1. `autoRetry` 是“重试次数”还是“总尝试次数”？**保持“重试次数”（首次 + N）**，只改文案为“每个失败文件最多自动重试几次”。
2. 一键重试是“首轮立即尝试 + 后台继续”还是“等策略结束”？**首轮 + 后台**；后者在 `-1` 下永远不结束。
3. tab 是否合并 `init/queue`？**合并为 `active`，默认 active，另加可选“全部”**。
4. “部分取消”的容器显示？**`complete` + “已取消 N” badge**，不新增 `Status`。
5. 本次是否做任务持久化？**不做**；后续用 IndexedDB 存“失败任务快照”，让一键重试跨刷新可用。

---

## 7. 对三份文档的最终评价

- **ANALYSIS：8.5/10。** 作为故障手册近乎满分：复现、行号、最小补丁、测试矩阵都能直接交接。扣分在“把 push 聚合当推荐终态”和“一键重试发起即返回”；它的 `A2` 可以原样作为 P1 的过渡补丁，但不应该成为最终架构。
- **PROPOSAL：8/10。** 目标形态是这个仓库应该走的路，尤其“派生聚合 + 状态机 + 注册表 + UI store + 详情复用”。扣分在 4 个实现级硬伤和错误采集链路的想当然；如果照原文写代码，大概率出现“展开失败显示完成”“phase 变 undefined”“根级重试重下全部文件”“重试少一次”。
- **REVIEW：9/10。** 三份里代码核对最扎实，4 个硬伤和 D1–D10 都成立；它把 PROPOSAL 从“设计稿”拉到了“可实施规格”。扣分在：仍保留 `refreshFromChildren()` shim、漏了 aria2 轮询异常/`saveAs` 异常/aria2 默认配置必现路径错误，以及个别排期偏保守。
- **合并后的路线**：以 REVIEW 的 §5 为骨架，吸收 PROPOSAL 的 UI 架构和 ANALYSIS 的测试/复现，按本文 §2 的裁定修正，再按 §4 的 P0–P6 执行。

---

**附：本次审计未修改任何源码或三份原文档；唯一新增的是本文件。** 临时探针已删除，工作区源码保持干净。

---

## 8. 实施进度（本轮已落地）

- **P0/P1 已完成**：`TaskRuntimeState`、`markRaw`、容器 `progress` 派生、`phase/started/failed/intent`、`name` 显式响应式、`run()` 单飞、`abort` 覆盖全状态、`restart()`、`removeTask()`、删除父级 `finished++`。
- **P2 已完成**：`TaskError`/`classifyError`/`TransportError`；`requestInfo`/`requestJsonWithStatus`；`GM_download` status 保留；FSA 404 不兜底 + 兜底检查 status；`ensurePermission` false；aria2 `errorCode/errorMessage`、轮询 `onError`、幂等参数、`dir=''` 兼容；API 错误响应不缓存，旧错误缓存命中时丢弃。
- **P3 已完成**：`RetryPolicy` + 可取消等待 + 每叶子/expand 独立 attempt + 指数退避/抖动/上限/`Retry-After` + 手动重试取消退避 + 单飞；`autoRetry` 保持“首次 + N 次重试”。
- **P4 已完成**：`BulkRetryHandle`（roots/files 双视角、`done`、`cancel`、重复点击同一句柄、首轮报告）、错误 tab 工具条、tab 计数、菜单命令 `kd-retry-failed`、三语 i18n、行内“强制重试/不可重试”。
- **P5 完成**：`STATUS_VIEW`/`TAB_VIEW` 注册表、bucket 分组（active/paused/complete/aborted/error）、仅挂载当前 bucket、`downloaderUI` store、`useTaskBuckets`/`useTaskView`/`useTaskActions` 组合式函数、详情栈复用常驻实例、详情不再 deep watch/快照、错误文案与“重试 n/m”行内展示、共享 `TaskConfirmDialog` 与共享 `TaskMenuHost`（主列表/详情各一个，按 host 区分）。
- **P6 完成（持久化按方案明确不做）**：标题 `[!]`、退避期间 `downloadState` 仍显示下载中、`autoRetry` 文案改为“每个失败文件/展开失败任务”、浏览器/FSA 进度节流、FSA 已完成/已失败任务移除时删除文件、dead code 清理（`rootTaskDetailInjectionKey` 等）。
- **验证**：`npm run typecheck` 通过；`vitest run` 15 个测试文件 / 113 个用例通过；`vite build` 通过（1.58 MB / gzip 289 KB）。另用 Playwright 在空页面注入 GM shim + 构建产物做了一次 UI 烟雾测试：菜单命令注册成功，点击“下载管理器”后下载器 UI 正常挂载，5 个 bucket tab 与计数渲染正常，控制台除 about:blank 导致的 URL 解析噪声外无组件错误。
- **构建环境说明**：本机构建需要把 `TEMP/TMP` 指向工作区临时目录，否则 esbuild 删除临时文件会被拒绝；这是环境问题，不是代码失败。
