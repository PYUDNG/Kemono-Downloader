# Kemono-Downloader：下载任务状态、Vue 响应式与重试机制分析

> 本文是给其他 Agent 接手分析/实现用的技术文档，包含现状、可复现证据、问题分级、改造方案与验收标准。
>
> - 仓库：`Kemono-Downloader`
> - 基线 commit：`12a3656330a44a8004b3bc3afadf34e11043760a`（`1.11.5`，2026-11-09）
> - 分析日期：2026-11-30
> - 分析范围：`src/modules/downloader/**`、`src/i18n/**`、`src/modules/misc/main.ts`、`src/utils/helpers/ui-utils.ts`、`src/storage.ts`、`TODO.md`
> - 验证环境：Node v24.15.0 / vitest 4.1.10
> - 工作区状态：干净。分析期间创建的临时测试已全部删除，未修改任何源码。
> - 行号均相对上述 commit；如果代码已变化，请重新定位。

## 证据等级说明

| 标记 | 含义 |
|---|---|
| ✅ | 已用可执行测试/命令复现，输出见 3.2、3.3、5.2 |
| 🔍 | 静态代码阅读确认（调用链、守卫、类型） |
| ⚠️ | 基于代码的推断，尚未做运行时验证；建议接手方补测 |

## 目录

- 0. 一页结论
- 1. 现状架构
- 2. 任务一：Vue 响应式设计评估（R1–R13、最小改法、派生状态方案）
- 3. 任务二：重试逻辑与错误显示（能力矩阵、P0 bug、一键重试）
- 4. 建议的实施计划（Phase 0–5、文件清单）
- 5. 测试方案（单测矩阵、复现脚本、手工验收）
- 6. 风险、边界与待评审问题
- 7. 问题与代码位置速查

> 建议阅读顺序：0 → 2.2（问题清单）→ 3.2/3.3（两个 P0）→ 2.4（最小修复）→ 4（实施计划）。如果只想看结论，读第 0 节和第 4 节。

---

## 0. 一页结论

1. **响应式大方向是对的**：这是一个手写的“响应式外部 store”：
   `provider` 是 `reactive`，`tasks`/`progress`/`subTasks` 是响应式数据，UI 用 `computed` 按状态筛选任务。任务进度数字、状态文本、tab 归类、按钮显隐、i18n 都能自动更新。
2. **但状态所有权是混乱的**：容器任务（`BaseResourceTask`）的 `status/total/finished` 由 `run()` 命令式维护，叶子任务（`BaseFileTask`）还会反向修改父级。父状态因此有多个写入者，没有单一真源。
3. **两个 P0 级重试 bug 已实测**：
   - 重试仍失败时，父任务会被标记为 `complete`（默认 `autoRetry=3` 时几乎必现）；
   - 重试路径中只要子资源重新展开失败、或叶子 `retry()` 抛错，根任务会永久卡在 `ongoing`。
   - 另外，子资源“重新展开成功”时根任务也会卡在 `ongoing`（实测：root `ongoing 0/1`，child `complete 1/1`）。
4. **重试粒度**：自动重试只作用于根任务层级；手动重试可到单个文件/子树；没有退避、没有按文件的重试计数、没有断点续传、没有“失败任务一键重试”。
5. **一键重试可以补，但必须先把容器状态改成“派生/唯一聚合入口”**。UI 本身很好补（约 30 行 + i18n），domain 层修复约 100～150 行 + 测试；在状态聚合修好之前单独加按钮没有意义（根任务可能已经是 `complete`，`retry()` 会直接 return）。
6. **推荐路线**：
   - P0：修 `BaseResourceTask` 聚合 + 删除叶子/容器的父级写入 + 修 `runPromise`；
   - P1：错误进入响应式状态、失败可见（toast/计数）、修 restart；
   - P1：加 `retryAllFailed()` + 底栏按钮 + tab 数量；
   - P2：详情窗去掉快照/deep watch、`name` 显式响应式、默认 tab 改 `ongoing`；
   - P3：>2GB 百分比、颜色类名等小修。

---

## 1. 现状架构

### 1.1 任务模型

- `BaseResourceTask`：递归容器，持有 `Resource`，展开后构建 `subTasks`（文件任务或子资源任务）。见 [task.ts:44-243](src/modules/downloader/types/base/task.ts#L44-L243)。
- `BaseFileTask`：叶子，由 provider 子类实现 `run/pause/unpause/abort/retry`。见 [task.ts:270-319](src/modules/downloader/types/base/task.ts#L270-L319)。
- `TaskLike`：GUI 与执行层共用的结构类型，包含 `progress: Reactive<Progress>`、`subTasks`、`parent`、`retry()` 等。见 [model.ts:168-251](src/modules/downloader/types/model.ts#L168-L251)。
- `BaseDownloadProvider`：持有根任务列表 `tasks`，提供 `download()` 与自动重试循环 `runWithRetry()`。见 [provider.ts:22-98](src/modules/downloader/types/base/provider.ts#L22-L98)。

### 1.2 状态流转（当前）

```text
BaseResourceTask.progress.status:
  init --(expand 成功)--> init --(run)--> ongoing --(全部子任务结束)--> complete
                                              |                         └─ 有任意直接子任务 error --> error
                                              ├─ abort() --> aborted
                                              └─ pause() --> paused
  init --(expand 失败)--> error

BaseFileTask.progress.status:
  queue --(run)--> ongoing --(成功)--> complete
                     ├─(失败)--> error
                     ├─(abort)--> aborted
                     └─(pause)--> paused
```

关键问题：容器在 `run()` 结束后做一次性判断（[task.ts:153-158](src/modules/downloader/types/base/task.ts#L153-L158)），`retry()` 时则完全依赖叶子/父级互相写状态（[task.ts:208-235](src/modules/downloader/types/base/task.ts#L208-L235)）。

### 1.3 Vue 响应式数据流

```text
main.ts
  provider = reactive(new Provider())            [main.ts:198]
    └─ tasks = reactive([])                       [provider.ts:24]
         └─ BaseResourceTask 实例（原始对象入数组）
              ├─ progress = reactive({...})       [task.ts:49-53]
              ├─ subTasks = reactive([])          [task.ts:56]
              ├─ name: string | null   ← 普通字段，非响应式 [task.ts:48]
              └─ parent                ← 普通字段

GUI
  app.vue
    └─ filterTask(status) = computed(...)         [app.vue:45-73]
         └─ v-for TaskItem
              └─ BaseTaskItem 读取 task.progress.* [BaseTaskItem.vue:123-147]
  downloadState = computed(...)                   [main.ts:251-256]
    └─ misc 模块消费（标题标记/关闭确认）          [misc/main.ts:106-118]
```

读取任务时，任务实例会被响应式数组/对象“按需代理”。因此模板里的 `task.name` 虽然是普通字段，读取会经过代理；但 `expandAndBuild()` 内部是 `this.name = ...` 直接写原始对象，不会触发代理的 setter。详见 R4。

### 1.4 重试入口

- 自动：`BaseDownloadProvider.runWithRetry(task)`，根任务跑完后按 `autoRetry` 循环（[provider.ts:53-70](src/modules/downloader/types/base/provider.ts#L53-L70)）。
- 手动：`BaseTaskItem` 的重试按钮，仅 `status === 'error'` 时显示（[BaseTaskItem.vue:194](src/modules/downloader/gui/components/BaseTaskItem.vue#L194)、[BaseTaskItem.vue:465-476](src/modules/downloader/gui/components/BaseTaskItem.vue#L465-L476)）。
- 重新下载：更多菜单的 `restart` = `abort` + `run`（[ResourceTaskItem.vue:71-76](src/modules/downloader/gui/components/ResourceTaskItem.vue#L71-L76)、[FileTaskItem.vue:75-80](src/modules/downloader/gui/components/FileTaskItem.vue#L75-L80)）。
- 没有全局/批量重试入口；[TODO.md:131-138](TODO.md#L131-L138) 明确列了“一键重试所有失败任务”未完成，[app.vue:157](src/modules/downloader/gui/app.vue#L157) 的底栏是 `TODO`。

---

## 2. 任务一：Vue 响应式设计评估

### 2.1 做得好的部分

1. **外部 store 模式**：没有 Pinia，但 provider 单例 + 响应式数据结构承担了 store 的职责；所有 UI 都从同一份任务树读取。
2. **派生列表而不是手动维护**：七个 tab 都是 `computed(() => provider.tasks.filter(...))`，任务新增/状态迁移会自动进出 tab，不需要手动 push/splice UI 列表。
3. **细粒度响应式**：`progress` 是 reactive 对象，进度数字变化只影响读取它的组件；不需要整棵树刷新。
4. **provide/inject 下发 provider**：避免多层 prop drilling；`TaskItem` 根据 `task.type` 选择文件/资源组件也是清晰的组合式设计。
5. **i18n 响应式**：文案用 `computed(() => t(key))`，切语言无需重载（如 [app.vue:31-34](src/modules/downloader/gui/app.vue#L31-L34)）。
6. **跨模块聚合**：`downloadState` 把“是否有下载中/暂停任务”收敛成 computed，供标题标记、关闭确认复用（[main.ts:251-256](src/modules/downloader/main.ts#L251-L256)）。
7. **配置响应式**：`concurrent` 变化通过 `storage.watch` 实时更新下载队列（[browser/main.ts:19-23](src/modules/downloader/providers/browser/main.ts#L19-L23)）。

### 2.2 问题清单

| ID | 优先级 | 问题 | 证据 | 相关位置 |
|---|---|---|---|---|
| R1 | P0 | 容器状态命令式维护，叶子反向写祖先，无单一真源 | ✅ | [task.ts:142-158](src/modules/downloader/types/base/task.ts#L142-L158)、[task.ts:229-234](src/modules/downloader/types/base/task.ts#L229-L234)、[browser/main.ts:172-178](src/modules/downloader/providers/browser/main.ts#L172-L178) |
| R2 | P0 | 重试失败仍把父任务标 `complete`（详见任务二） | ✅ | 同上 |
| R3 | P0 | 重试路径异常/重新展开时把根任务卡在 `ongoing`（详见任务二） | ✅ | [task.ts:213-234](src/modules/downloader/types/base/task.ts#L213-L234) |
| R4 | P1 | `name` 是普通字段，异步赋值不触发更新；界面靠 `progress` 更新“顺带”刷新 | ✅ | [task.ts:48](src/modules/downloader/types/base/task.ts#L48)、[task.ts:88](src/modules/downloader/types/base/task.ts#L88) |
| R5 | P1 | 详情窗是 props 快照 + 内部拷贝 + 两层 deep watch，三条同步路径；deep watch 会遍历整棵子树 | 🔍 | [app-taskdetail.vue:43-66](src/modules/downloader/gui/app-taskdetail.vue#L43-L66)、[ResourceTaskItem.vue:116-139](src/modules/downloader/gui/components/ResourceTaskItem.vue#L116-L139) |
| R6 | P1 | 错误信息没有进入响应式模型，只 console/logger；UI 无法展示原因 | 🔍 | [model.ts:36-55](src/modules/downloader/types/model.ts#L36-L55)、[task.ts:107-111](src/modules/downloader/types/base/task.ts#L107-L111)、[browser/main.ts:120-125](src/modules/downloader/providers/browser/main.ts#L120-L125) |
| R7 | P1 | 异步按钮 `loading` 没有 `try/finally`，抛错后永久转圈 | 🔍 | [ResourceTaskItem.vue:48-109](src/modules/downloader/gui/components/ResourceTaskItem.vue#L48-L109)、[FileTaskItem.vue:52-113](src/modules/downloader/gui/components/FileTaskItem.vue#L52-L113) |
| R8 | P1 | >2GB 文件百分比因 32 位位运算溢出显示 0% | ✅ | [FileTaskItem.vue:146](src/modules/downloader/gui/components/FileTaskItem.vue#L146) |
| R9 | P2 | 打开下载器默认选中创建时的 `init` tab，任务转 ongoing 后该 tab 变空白 | ⚠️ | [main.ts:231-238](src/modules/downloader/main.ts#L231-L238)、[app.vue:39](src/modules/downloader/gui/app.vue#L39) |
| R10 | P2 | 每次点详情都新建 Vue App/Shadow DOM；常驻 `rootTaskDetail` 与 injection key 是死代码 | 🔍（grep 确认无 inject） | [main.ts:201-220](src/modules/downloader/main.ts#L201-L220)、[ResourceTaskItem.vue:116-139](src/modules/downloader/gui/components/ResourceTaskItem.vue#L116-L139) |
| R11 | P2 | 展开失败时 `runPromise` 永不 resolve，`abort()` 可能永久挂起 | 🔍 | [task.ts:134-139](src/modules/downloader/types/base/task.ts#L134-L139)、[task.ts:200](src/modules/downloader/types/base/task.ts#L200) |
| R12 | P2 | “重新下载”对 error 的资源任务无效；对 aborted 的容器会 0 文件误报完成 | 🔍 | [task.ts:132](src/modules/downloader/types/base/task.ts#L132)、[browser/main.ts:96](src/modules/downloader/providers/browser/main.ts#L96)、[fsa/main.ts:175](src/modules/downloader/providers/fsa/main.ts#L175) |
| R13 | P3 | 进度格式化逻辑重复、`bg-grey-700` 非 Tailwind 默认色板、`BaseFileTask.subTasks` 非响应式、tab 无数量 | 🔍 | [BaseTaskItem.vue:123-138](src/modules/downloader/gui/components/BaseTaskItem.vue#L123-L138)、[BaseTaskItem.vue:125](src/modules/downloader/gui/components/BaseTaskItem.vue#L125)、[task.ts:282](src/modules/downloader/types/base/task.ts#L282) |

### 2.3 详细分析

#### R1：容器的聚合状态不是派生的（P0）

当前 `run()` 的结尾：

```ts
// task.ts:145-158
await Promise.allSettled(this.subTasks.map(subTask =>
    Promise.resolve(subTask.run()).then(
        () => subTask.progress.status === 'complete' && this.progress.finished++
    )
));

this.progress.status =
    this.progress.status === 'aborted' ? 'aborted' :
    this.hasTaskStatus('error') ? 'error' :
    'complete';
```

问题不在“一次 run 结束后判断”本身，而在于：

- `progress.finished` 是**累加**出来的，而不是“当前 complete 子任务数”；
- `status` 有多个写入者：`run()`、`pause()`、`abort()`、`retry()`，以及**叶子任务**；
- 叶子的 `retry()` 直接写 `parent.progress.finished` 和 `parent.status`；
- 容器的 `retry()` 又写自己的 `parent`，但**不重算自己**。

这导致任何一条路径漏写/写错，父状态就和子状态脱节。R2/R3 是它的两个直接后果。

#### R4：`name` 的“伪响应式”（P1）

`name` 声明为普通字段（[task.ts:48](src/modules/downloader/types/base/task.ts#L48)），由异步展开赋值（[task.ts:88](src/modules/downloader/types/base/task.ts#L88)）。任务实例是**原始对象**创建的（`new BaseResourceTask(...)`），`expandAndBuild()` 里的 `this` 也是原始对象，所以赋值不会经过响应式代理的 setter。

它能显示出来，是因为紧接着 `progress.total/finished` 被赋值（[task.ts:105-106](src/modules/downloader/types/base/task.ts#L105-L106)），触发了组件重渲染，模板在重渲染时重新读到了新的 `name`。实测：

```text
name-only effect runs: 1  observed: null  raw: Expanded Name  via proxy: Expanded Name
progress-only effect runs: 2
```

结论：**`name` 本身不会触发更新**，只是“顺带”刷新。如果以后：

- 展开逻辑只更新 name；
- 进度更新被节流/批处理；
- 某个任务名称在运行中变化（例如重命名、二次展开）；

标题就会停在占位文案。`error`、`retryCount` 等新字段如果也按普通字段加，会重蹈覆辙。

建议方案见 2.4：用 getter/setter 包一个 reactive state，既保留 `task.name` 的模板写法，又真正响应式。

#### R5：详情窗的快照与 deep watch（P1）

三条同步路径：

1. `ResourceTaskItem.detail()` 创建新 App，`root.showWithTasks(task.subTasks, name)`；
2. `app-taskdetail.vue` 把 props `tasks` 复制到 `internalTasks`，并 `watch(() => tasks, ..., { deep: true })`；
3. `ResourceTaskItem` 又 `watch(task.subTasks, ..., { deep: true })`，回调里 `root.tasks = task.subTasks`。

其中 (2) 和 (3) 同时存在，实际运行时 `root.tasks` 会被直接赋成响应式数组，子任务 push 本来就能触发 `v-for`，watcher 是多余的。

性能问题：`deep: true` 会深度遍历响应式数组元素的全部字段。任务对象有 `parent` 指针指回父任务，遍历会顺 `parent -> subTasks -> 兄弟节点 -> parent` 反复展开（Vue 的 `traverse` 用 Set 防环，但会访问整棵可达树）。也就是说，**任意一个文件的每一点进度变化，都会让这个 watcher 跑一遍并重新拷贝数组**。详情窗开着、文件多时，这是明显的 O(整棵树) 开销。

建议：`AppTaskDetail` 直接持有当前 `task`，模板渲染 `task.subTasks`；删掉 props 快照、内部拷贝和外层 watcher。嵌套详情用一个小栈或复用一个常驻实例。

#### R6：错误信息不在响应式模型里（P1）

`Progress` 只有 `status/total/finished`（[model.ts:36-55](src/modules/downloader/types/model.ts#L36-L55)）。错误对象只进 console/日志：

- 展开失败：[task.ts:107-111](src/modules/downloader/types/base/task.ts#L107-L111)
- browser 下载失败：[browser/main.ts:120-125](src/modules/downloader/providers/browser/main.ts#L120-L125)
- fsa 下载失败：[fsa/main.ts:280-289](src/modules/downloader/providers/fsa/main.ts#L280-L289)
- aria2 失败：由 `ARIA2_STATUS_MAP` 把 `error` 映射成 `status: error`，没有错误详情（[aria2/utils.ts:51-58](src/modules/downloader/providers/aria2/utils.ts#L51-L58)）

后果：用户只能看到“存在错误”，看不到 404/CORS/磁盘满/RPC 断连；也无法按错误类型决定是否可重试。**下载失败没有任何 toast**（全项目 `toast` 只用于设置页测试/复制链接）。

建议：把错误塞进 `progress`（最省事，因为 `progress` 已是 reactive）：

```ts
interface Progress {
    status: Status;
    total: number;
    finished: number;
    error?: { message: string; at: number; retryable?: boolean };
}
```

在 catch 里写 `this.progress.error = ...`，重试开始时清空，成功时清空；UI 显示图标/tooltip，provider 层用 debounce 汇总 toast，避免 100 个文件失败弹 100 次。

#### R7：`loading` 没有 `try/finally`（P1）

`ResourceTaskItem`/`FileTaskItem` 里每个操作都是：

```ts
loading.value = true;
await task.xxx();
loading.value = false;
```

`pause()` 在不支持 feature 的 provider 上会抛 `FeatureNotSupportedError`（虽然按钮通常被 `supports` 隐藏）；`abort()` 在 FSA/aria2 上可能抛 DOM/RPC 错误；`retry()` 可能抛。一旦抛错，`loading` 永远为 true。

建议统一：

```ts
loading.value = true;
try {
    await task.xxx();
} catch (err) {
    // 写日志 + toast
} finally {
    loading.value = false;
}
```

#### R8：>2GB 百分比溢出（P1）

```ts
// FileTaskItem.vue:146
(task.progress.finished | (task.progress.total - 1)) > 0
```

`|` 会转 32 位有符号整数。实测：

```text
1500000000 | 2999999999 = -67600385   -> false
2500000000 | 4999999999 = -1089996289 -> false
100        | 2999999999 = -1294967297 -> false
```

即 3GB 文件下到 50% 也显示 0%。改成 `task.progress.total > 0` 即可。建议把 `BaseTaskItem` 和 `FileTaskItem` 两套百分比公式合并成一个纯函数，避免再次分叉。

#### R9：默认 tab 的竞态（P2，⚠️ 待 UI 验证）

`downloadResource()` 在创建任务后立即读当前 status 并设为 tab（[main.ts:231-238](src/modules/downloader/main.ts#L231-L238)）。任务构造时是 `init`；`expand` 是异步的（创作者批量下载要请求 API，FSA 还要等目录句柄）。等 `run()` 把它改成 `ongoing`，任务就从 `init` tab 的 computed 列表里消失，tab 却还停在 `init`，用户看到空白。

浏览器 provider 的 `download()` 是同步返回的，`downloadResource` 的 `await Promise.resolve(taskId)` 会 yield 一个微任务，存在时序竞态；网络型 expand 下基本可以确定会落在 init。建议默认选 `ongoing`（或“全部”），并给 tab 加数量 badge，避免“看起来没开始”。

#### R10：每个详情新建 App；常驻实例是死代码（P2）

`main.ts` 在脚本加载时就创建了常驻 `AppTaskDetail`，并为它提供了 `rootTaskDetailInjectionKey`（[main.ts:201-220](src/modules/downloader/main.ts#L201-L220)），但全仓库没有任何 `inject(rootTaskDetailInjectionKey)`。`ResourceTaskItem.detail()` 每次点击都 `createShadowApp(AppTaskDetail, ...)`（[ResourceTaskItem.vue:116-139](src/modules/downloader/gui/components/ResourceTaskItem.vue#L116-L139)）。

后果：每次打开详情重复挂载 i18n/PrimeVue/ConfirmationService/ToastService/样式，新增一套 Shadow DOM；嵌套详情叠加更多。建议复用常驻实例（详情栈支持“进入子资源/返回”），或至少删掉 dead injection。

#### R11：`runPromise` 泄漏（P2）

`run()` 先创建 `runPromise`，再 `await this.init`；展开失败时直接 `return`，promise 永远 pending（[task.ts:134-139](src/modules/downloader/types/base/task.ts#L134-L139)）。`abort()` 会 `await this.runPromise`（[task.ts:200](src/modules/downloader/types/base/task.ts#L200)）。当前 abort 的入口 guard 恰好挡住了 error 状态，但这是潜在挂起。

#### R12：restart 语义不完整（P2）

`restart` = `abort(deleteFiles)` + `run()`：

- error 的资源任务：`abort()` 因 status 不是 queue/ongoing 直接 return；`run()` 又因 error 直接 return（[task.ts:132](src/modules/downloader/types/base/task.ts#L132)）→ 点了没反应。
- aborted 的资源任务：`abort()` 直接 return；`run()` 继续，但 browser/fsa 叶子在队列回调里看到 `aborted` 就跳过（[browser/main.ts:96](src/modules/downloader/providers/browser/main.ts#L96)、[fsa/main.ts:175](src/modules/downloader/providers/fsa/main.ts#L175)）→ 父级 `complete`、`finished=0`，得到 0 文件“已完成”。
- aria2 叶子没有这个 guard，行为又不一样。

需要显式的 `restart()`（重置整棵子树状态，再 run），而不是复用 `run()`。

#### R13：小问题（P3）

- `BaseTaskItem` 每次 computed 都 `Object.assign` 复制 progress，只为算三个派生值；可以直接算 primitive。
- `init` 进度条颜色写成 `bg-grey-700`（[BaseTaskItem.vue:125](src/modules/downloader/gui/components/BaseTaskItem.vue#L125)），Tailwind 默认色板是 `gray`，这个类不会生成。
- `BaseFileTask.subTasks` 是普通 `[]`（[task.ts:282](src/modules/downloader/types/base/task.ts#L282)），与 `BaseResourceTask` 的 reactive 数组不一致；如果以后文件任务也挂子任务，详情不会更新。
- 七个 tab 没有数量提示；错误任务只能靠切 tab 发现。

### 2.4 目标设计 A：最小改动（推荐先落地）

目标：不重写模型，只把“写状态”收敛到一个入口。

#### A1. 让 `name` 真正响应式

在 `BaseResourceTask` 上：

```ts
private readonly _state = reactive<{ name: Nullable<string> }>({ name: null });

get name(): Nullable<string> {
    return this._state.name;
}
set name(value: Nullable<string>) {
    this._state.name = value;
}
```

- 模板继续写 `task.name`，读取会经 getter 进入 reactive state，track 正常。
- `expandAndBuild()` 里的 `this.name = ...` 会触发 setter，即使没有 progress 更新也能刷新。
- 同样可以把 `error`、`retryCount` 放进 `_state`。
- 注意不要和现有 `public name` 字段重复声明；`BaseFileTask` 的 name 只构造时设置，可以保持，也可以统一。

#### A2. 容器状态唯一聚合入口

```ts
/**
 * 唯一的状态聚合入口。
 * 由子任务状态变化后调用，并逐层向上冒泡；禁止叶子/外部直接写祖先的 progress。
 */
refreshFromChildren(): void {
    const total = this.subTasks.length;
    const finished = this.subTasks.filter(t => t.progress.status === 'complete').length;
    this.progress.total = total;
    this.progress.finished = finished;

    if (this.progress.status === 'aborted') {
        // 终止是粘性状态，不因后续子任务变化而恢复
    } else if (this.progress.status !== 'init') {
        if (this.subTasks.some(t => t.progress.status === 'paused')) {
            this.progress.status = 'paused';
        } else if (this.subTasks.some(t =>
            ['init', 'queue', 'ongoing'].includes(t.progress.status))) {
            // 仍有子任务在跑：保持 ongoing，避免某个文件失败时提前跳 error tab
            this.progress.status = 'ongoing';
        } else if (this.subTasks.some(t => t.progress.status === 'error')) {
            this.progress.status = 'error';
        } else {
            this.progress.status = 'complete';
        }
    }

    this.parent?.refreshFromChildren();
}
```

语义说明（需要在实现时确认）：

- `aborted` 粘性：根任务被 abort 后，即使某个子任务后来完成，也不应把根改回 complete。
- `paused`：任一子任务 paused 时保持 paused；`unpause()` 会显式改回 ongoing。
- **活动优先于 error**：并发下载时，一个文件失败而其他文件还在跑，父级必须保持 ongoing；等全部 settle 后才变 error。否则会在还有下载时提前跳到 error tab，`downloadState`/标题标记也会误判。
- `progress.status === 'init'` 时不要聚合，避免 expand 前 0 子任务被误判 complete。
- 空容器（0 个子任务且 run 过）会变成 complete；如果业务上要区分，另加标志。

#### A3. 改造 `run()`

```ts
async run(): Promise<void> {
    if (this.progress.status === 'ongoing' || this.progress.status === 'error') return;

    const { promise, resolve } = Promise.withResolvers<void>();
    this.runPromise = promise;

    await this.init;
    if (this.progress.status === 'error') {
        resolve();          // 修复 runPromise 泄漏
        return;
    }

    this.progress.status = 'ongoing';
    await Promise.allSettled(this.subTasks.map(t => Promise.resolve(t.run())));
    this.refreshFromChildren();   // 取代原来的 finished++ 与 status 判断
    resolve();                    // 所有路径都必须 resolve，abort() 在 await 它
}
```

注意：如果 `refreshFromChildren()` 内部已经向上冒泡，根任务不需要再单独调用。`run()` 的每一条返回路径（展开失败提前 return、正常运行结束、被 abort）都要 `resolve()` 掉 `runPromise`。

#### A4. 改造 `retry()`

```ts
async retry(): Promise<void> {
    if (this.progress.status === 'ongoing') return;

    const failed = this.subTasks.filter(t => t.progress.status === 'error');

    if (!failed.length) {
        if (this.progress.status !== 'error') return;
        // 展开失败：重新展开并执行
        this.progress.status = 'init';
        this.subTasks.splice(0, this.subTasks.length);
        this.init = this.expandAndBuild();
        await this.init;
        if (this.progress.status === 'error') {
            this.parent?.refreshFromChildren();
            return;
        }
        await this.run();
        return;
    }

    this.progress.status = 'ongoing';
    await Promise.allSettled(failed.map(t => t.retry()));
    this.refreshFromChildren();
}
```

关键点：

- 不再写 `parent.progress.finished++`；
- 展开失败重试成功后，`run()` 内部会聚合；
- 展开失败重试再次失败时，显式通知父级；
- 重试仍失败时，`refreshFromChildren()` 会把状态设回 error（不是 complete）。

#### A5. 叶子任务改造

以 browser 为例：

```ts
async retry(): Promise<void> {
    if (this.progress.status !== 'error') return;
    await this.run();
    this.parent?.refreshFromChildren();   // 不再自己 finished++
}
```

`run()` 成功/失败后都应通知父级（**必须在叶子 `run()` 末尾统一通知**，不能只在 `retry()` 里通知）；否则父级的 `finished` 不再随每个文件完成而实时更新，只剩 `run()` 结束时的最后一次聚合，进度条会从 0 直接跳到最终值。FSA/aria2 同理。`abort()` 成功后也应 `this.parent?.refreshFromChildren()`，这样单独取消子任务时父级进度正确。

**同时，叶子 `run()` 必须保证异常时进入终态**：用 `try/catch/finally` 包住主体，catch 里写 `progress.error` 并置 `status='error'`，finally 里通知父级。当前 browser/FSA 的网络分支有 catch，但 save 分支、aria2 的 `addUri`/`tellStatus`、`saveAs` 都可能抛错并把状态留在 `ongoing`；这会让父级永远无法收敛。测试矩阵里要专门覆盖“run 抛错时状态必须为 error”。

#### A6. 自动重试加退避与终止条件

当前循环（[provider.ts:62-69](src/modules/downloader/types/base/provider.ts#L62-L69)）没有延迟，且 `-1` 在展开失败场景会变成无延迟死循环。建议：

```ts
protected async runWithRetry(task: BaseResourceTask): Promise<void> {
    await task.init;
    await task.run();

    const max = globalStorage.withKeys('downloader').get('autoRetry');
    for (let attempt = 1; max < 0 || attempt <= max; attempt++) {
        if (task.progress.status !== 'error') break;
        const delay = Math.min(1000 * 2 ** (attempt - 1), 30_000) + Math.random() * 500;
        await new Promise(resolve => setTimeout(resolve, delay));
        if (task.progress.status !== 'error') break;
        if (!this.tasks.includes(task)) break;   // 任务已被用户移除，停止自动重试
        await task.retry();
    }
}
```

如果担心用户等待，可把最大退避降到 10s；关键是**可中断**（abort 后状态不是 error，循环自动退出）和**不风暴**。注意：当前 `abort()` 只在 `queue/ongoing` 时生效，`error` 状态的任务无法 abort；因此“移除任务”必须被 `runWithRetry` 感知（上面的 `includes` 检查），否则退避结束后还会继续重试一个已经不在列表里的任务。

#### A7. 重新开始（restart）

建议在模型层新增：

```ts
/** 重置整棵子树到可执行状态，用于“重新下载” */
async restart(deleteFiles = false): Promise<void> {
    // 先停下当前执行
    await this.abort(deleteFiles);

    // 递归重置：容器 --> init/queue，叶子 --> queue；清空错误/进度
    this.resetForRestart();

    await this.run();
}
```

`resetForRestart()` 需要把 `progress.status` 设为 `'queue'`（或 `init`）、`finished/total=-1`、清空 error；容器递归子任务。展开失败过的资源任务还需要重新走 `expandAndBuild()`，不能只重置状态。这样 restart 不再依赖 `run()` 对 aborted/error 的宽容。

### 2.5 目标设计 B：派生状态（长期推荐）

如果希望一次性消除“父级状态写错”的可能，把容器的 `progress` 变成 computed，只保留一个显式的生命周期字段：

```ts
class BaseResourceTask {
    private readonly lifecycle = ref<'init' | 'running' | 'paused' | 'aborted'>('init');
    private readonly expandFailed = ref(false);

    private readonly _progress = computed<Progress>(() => {
        const total = this.subTasks.length;
        const finished = this.subTasks.filter(t => t.progress.status === 'complete').length;
        const anyError = this.subTasks.some(t => t.progress.status === 'error');
        const anyActive = this.subTasks.some(t =>
            ['init', 'queue', 'ongoing'].includes(t.progress.status));
        const anyPaused = this.subTasks.some(t => t.progress.status === 'paused');

        const status: Status =
            this.expandFailed.value ? 'error' :
            this.lifecycle.value === 'aborted' ? 'aborted' :
            this.lifecycle.value === 'paused' || anyPaused ? 'paused' :
            anyActive ? 'ongoing' :
            anyError ? 'error' :
            this.lifecycle.value === 'init' ? 'init' :
            'complete';

        return { total, finished, status };
    });

    get progress(): Progress {
        return this._progress.value;
    }
}
```

优点：

- 子任务状态一变，所有祖先的 status 自动重算，不需要 `refreshFromChildren()`；
- 一键重试只需遍历 `status === 'error'` 的根任务；
- 配合 `progress.error`，错误展示天然正确。

代价/风险：

- `TaskLike['progress']` 从 `Reactive<Progress>` 改成只读 `Progress`，需要调整所有写容器 progress 的地方（`run/pause/abort/retry` 改成写 `lifecycle`）；
- 运行中如果“任一子任务 error”立刻把祖先标 error，会提前跳 tab；上面的 `anyActive` 优先保证了“全部 settle 后才显示 error”；
- 空容器、paused/aborted 的边界需要产品定义；
- 现有单测需要跟着调整。

**建议**：先做设计 A（低风险，立即修 bug），把 B 作为后续重构目标；两者不冲突。

### 2.6 响应式边界规范（建议写进贡献指南）

1. **任务上所有会被 UI 读取且会变化的字段，必须位于 `reactive`/`ref` 内**，不能是普通字段。至少要覆盖：`name`、`progress`、`error`、`retryCount`。
2. **容器只允许通过唯一入口写 `status/total/finished`**；叶子不能写祖先。
3. **UI 不复制状态**：能直接渲染响应式对象就不要快照；需要“当前选中任务”时用 `shallowRef<TaskLike | null>`。
4. **不要在 `watch` 里 `deep: true` 监听含 `parent` 指针的任务树**；需要监听数组增删就监听 `length` 或使用 `shallow` 比较。
5. **异步 UI 操作必须 `try/finally`**，错误要有用户可见反馈。
6. **领域模型可以依赖 Vue**（现状如此），但必须把依赖限制在显式的 state 对象上，不要把普通类字段当响应式用。

---

## 3. 任务二：重试逻辑与错误显示

### 3.1 重试能力矩阵

一句话回答“支持什么力度”：**最细到单个文件（手动重试）；自动重试的循环单元是根任务，但实际执行单元仍是失败叶子；没有“选中一批任务”的中间粒度，也没有按文件的重试次数/退避/断点续传。**

| 层级 | 入口 | 粒度 | 当前行为 | 主要问题 |
|---|---|---|---|---|
| 自动重试 | 设置 `autoRetry`（默认 3）→ `runWithRetry` | 根任务循环 / 失败叶子执行 | 根任务 `run()` 结束后，只要 status 是 error 就 `retry()`；`retry()` 递归重试失败的子任务 | 无退避；文件失败实际只重试 1 轮；`-1` 在展开失败时无延迟死循环 |
| 容器手动重试 | 任务行重试按钮（仅 error） | 该资源任务下的失败子任务 | 重试直接子级中 `error` 的；无失败子任务则重新展开 | 不重算自身；会误写父级；子级 retry 抛错/展开失败则永久 ongoing |
| 叶子手动重试 | 详情里的文件重试按钮 | 单文件 | 重新下载该文件 | 失败也累加父级；无次数/退避；主/详情各自 loading，可能并发重复重试 |
| 展开失败重试 | 容器的 `retry()` 无失败子任务分支 | 该资源 | 重新 `expand` 后 `run` | 父级不更新；成功也卡 ongoing（已实测） |
| 重新下载 | 更多菜单 | 整任务 | `abort` + `run` | error 资源无效；aborted 容器 0 文件误报完成 |
| 一键重试 | 无 | — | — | TODO 未实现 |

补充：

- **没有断点续传/Range**；确认文案也写了“从头开始”（[zh-Hans.ts:164](src/i18n/zh/zh-Hans.ts#L164)）。
- **没有按文件的重试次数**；`autoRetry` 是根任务级循环次数。
- **没有重试队列/退避/抖动**；除文件下载队列的并发限制外，重试是立即发起的。
- **没有重试状态**（如 `retrying`），UI 只能看到 `ongoing`。
- **没有重入保护**：主列表和详情窗是两个组件实例，各自有 `loading`；自动重试循环也可能与手动点击同时发生。

### 3.2 P0-1：重试失败后父任务显示“已完成”（✅ 已复现）

#### 复现输出

```text
after retry:        complete, finished=2/2, 子状态 [complete, error]
after nested retry: complete, 子资源 complete, 叶子 error
auto retry rounds:  1（autoRetry=3），status: complete
```

#### 原因链（以 2 个文件、1 个失败为例）

1. 初始 `run()`：文件 B 成功、A 失败；`finished=1,total=2`，根 `status=error`。
2. `runWithRetry` 看到 error，调用 `root.retry()`。
3. `BaseResourceTask.retry()`：
   - `failed = [A]`；
   - 把自己置为 `ongoing`（[task.ts:225](src/modules/downloader/types/base/task.ts#L225)）；
   - `await A.retry()`。
4. `BrowserFileTask.retry()`（FSA/aria2 相同）：
   - `A.run()` 再次失败，A 仍 `error`；
   - 然后**无条件**执行：
     ```ts
     // browser/main.ts:172-178
     const progress = this.parent.progress;
     progress.finished++;
     if (progress.finished === progress.total)
         progress.status = 'complete';
     ```
   - `finished` 从 1 变成 2，等于 total → 父级 `complete`。
5. 自动重试循环看到 `status === 'complete'`，退出（[provider.ts:62-69](src/modules/downloader/types/base/provider.ts#L62-L69)）。

失败子任务数恰好等于 `total - finished`，所以“把所有失败的重试一遍”必然让 `finished` 凑到 `total`。这不是竞态，是确定性的。

**嵌套**：叶子把子资源标 complete；子资源 `retry()` 又在 [task.ts:229-234](src/modules/downloader/types/base/task.ts#L229-L234) 无条件把根标 complete。三层结构会逐层误报。

**结论**：首次 `run()` 的聚合是对的（[task.ts:153-158](src/modules/downloader/types/base/task.ts#L153-L158) 会检查直接子任务 error）；**只要经过一次重试，父任务就可能显示完成，而失败子任务仍为 error**。默认 `autoRetry=3` 意味着“失败后自动重试一次 → 父任务立刻洗白”，所以用户在主列表看到的“已完成”很可能是假的。

### 3.3 P0-2：重试路径让父任务永久 `ongoing`（✅ 已复现）

#### 复现输出

```text
# 子资源重新展开失败
root after retry: ongoing, 0/1, 子状态 [error], childExpandCalls=2

# 叶子 retry 抛错（aria2 RPC 失败场景）
root after leaf retry throw: ongoing, 子状态 [error]

# 子资源重新展开“成功”
after successful child re-expand retry:
  root = ongoing 0/1, child = complete 1/1, childExpandAttempts=2
```

#### 原因链

`BaseResourceTask.retry()` 在 [task.ts:225](src/modules/downloader/types/base/task.ts#L225) 把自己置为 `ongoing`，之后只有两条路能把它改回终态：

1. 叶子 `retry()` 的 `parent.finished++` 命中 total（只适用于叶子直接子任务）；
2. 容器 `retry()` 结尾的 `if (this.parent)` 更新父级（只更新父级，不更新自己）。

因此：

- **子资源重新展开失败**：`child.retry()` 在 [task.ts:219](src/modules/downloader/types/base/task.ts#L219) 直接 return；`child` 保持 error；`root.retry()` 对根来说没有 parent，结尾什么也不做 → root 永久 ongoing。
- **子资源重新展开成功**：`child.retry()` 重新展开后 `run()`，child 可能 complete；但它仍然不通知 root；`root.retry()` 没有 parent → root 永久 ongoing。**这是最隐蔽的：重试其实成功了，父任务却永远显示下载中。**
- **叶子 retry 抛错**：例如 aria2 `addUri` 时 RPC 断开，`await this.run()` reject，后面的 `parent.finished++` 不执行；`Promise.allSettled` 吞掉异常；root 没有 parent → ongoing。**更隐蔽的是**：aria2 的 `run()` 在 `addUri` 之前已经把状态置为 `ongoing`，抛错后没有任何 catch，叶子会永远停在 `ongoing`；即使父级加了 `refreshFromChildren()`，也会因为“还有 active 子任务”而一直保持 ongoing。因此叶子 `run()` 必须自己保证异常时落到 `error`（见 A5）。
- **非根容器**：`retry()` 结尾会无条件 `parent.finished++`，可能把祖父标 complete，而自己仍是 ongoing，形成“上层完成、下层进行中”的矛盾状态。

#### 后果

- `downloadState` 返回 `downloading`（[main.ts:251-256](src/modules/downloader/main.ts#L251-L256)）；
- 标题一直带 `[↓]`；
- 关闭页面前一直弹确认（[misc/main.ts:106-118](src/modules/misc/main.ts#L106-L118)）；
- UI 上很难恢复：`restart` 对 error 资源无效、对 aborted 容器会 0 文件完成；通常只能刷新页面。

### 3.4 其它错误显示问题

1. **重试期间进度不回退**：`retry()` 不复位 `finished`，UI 停在旧进度，随后突然 complete/error。
2. **有子任务被单独取消时，父任务显示 complete**：`run()` 只看 error；aborted 子任务不算失败。`ResourceTaskItem` 只显示“已取消 N 个”，且只统计直接子级（[ResourceTaskItem.vue:169-173](src/modules/downloader/gui/components/ResourceTaskItem.vue#L169-L173)）。
3. **父任务不显示失败数量**：没有 error 计数；根任务误标 complete 后，主列表完全看不到失败。
4. **错误没有 toast**：所有下载失败只进日志。
5. **`restart` 行为分裂**：error 资源无反应；aborted 容器 0 文件完成；aria2 叶子又能重下。
6. **失败任务可能不在 error tab**：tab 只按根任务 status 过滤；根任务误标 complete 后，失败子任务只存在于详情里。
7. **`autoRetry=-1` 不是“无限重试失败文件”**：文件失败场景第一轮就因误标 complete 退出；根任务展开失败场景则无延迟无限重试（⚠️ 推断，逻辑上确定，但未实际跑无限循环）。

### 3.5 一键重试所有失败任务

#### 现状

- 没有批量选择、没有底栏、没有全局命令。
- `provider.tasks` 只存根任务；失败可能藏在任意深度。
- 根任务可能被误标 complete，此时 `retry()` 会直接 return（[task.ts:209](src/modules/downloader/types/base/task.ts#L209)）。

#### 可行性判断

**UI 层很好补（约 30 行 + i18n）；domain 层必须先修聚合，否则不建议做。** 现有架构已经具备条件：

- provider 是唯一持有根任务列表的地方；
- 任务树有 `parent`/`subTasks`，`retry()` 是统一入口；
- Dialog 支持 `footer` 插槽（[Dialog.vue:57](src/volt/Dialog.vue#L57)），底栏位置现成。

如果硬加：根任务 complete 时无法 `retry()`；绕过 guard 后叶子的 `parent.finished++` 继续污染状态；无法可靠判断“哪些任务真的失败”。所以**不要先加按钮再修状态**。

#### 推荐实现

**Step 1：完成 2.4/2.5 的状态聚合修复。**

**Step 2：provider 增加批量命令**

```ts
// BaseDownloadProvider
retryAllFailed(): number {
    const targets = this.tasks.filter(t => t.progress.status === 'error');
    for (const task of targets) {
        // 不 await 整个下载完成：retry() 会同步把状态切到 ongoing/init，
        // 之后的进度由响应式 UI 反映；异常单独记日志，避免 unhandled rejection。
        // 这里的 logger 指项目现有的 globalLogger.withPath('downloader', 'provider')。
        void task.retry().catch(err => {
            logger.simple('Error', 'retryAllFailed: retry failed');
            logger.asLevel('Error', err);
        });
    }
    return targets.length;
}
```

这里有两个取舍：

- **不阻塞**：按钮 loading 只覆盖“启动”阶段，toast 也只能说“已开始重试”，不能代表全部完成；
- **expand 并发**：`void task.retry()` 会让所有根任务几乎同时开始 expand。文件下载本身受 `Queue` 限流，但创作者批量下载的 API 请求会集中爆发。如果这是问题，可以改成小并发池（例如同时启动 3 棵树），而不是串行 await 整个下载。

如果产品要求“全部重试完成后给结果”，则 `retryAllFailed` 需要返回 `Promise<PromiseSettledResult<void>[]>` 并在按钮上显示进度；那是另一个 UX，成本更高。

**Step 3：UI 底栏**

（`Button` 从 `@/volt/Button.vue` 引入，`toast` 用项目现有 helper；`$gui` 是 i18nKeys 的 gui 节点。）

```vue
<!-- app.vue，替换 “底栏（TODO）” -->
<template #footer>
    <span class="mr-auto text-sm">
        {{ t($gui.$failedSummary, { count: failedCount }) }}
    </span>
    <Button
        v-if="failedCount > 0"
        :loading="retryingAll"
        @click="retryAllFailed"
    >
        {{ t($gui.$retryAll, { count: failedCount }) }}
    </Button>
</template>
```

```ts
const failedCount = computed(() =>
    provider.tasks.filter(t => t.progress.status === 'error').length);

const retryingAll = ref(false);

async function retryAllFailed() {
    retryingAll.value = true;
    try {
        const n = provider.retryAllFailed();
        toast({
            severity: 'success',
            summary: t($gui.$retryAllDone),
            detail: t($gui.$retryAllDetail, { count: n }),
        });
    } finally {
        retryingAll.value = false;
    }
}
```

注意：`retryAllFailed` 返回时只是“发起了重试”，不代表下载完成；toast 文案应写“已开始重试 N 个任务”。`failedCount` 会在各任务 `retry()` 同步切换状态后立刻下降，按钮随之隐藏。

另外，在状态聚合修复之前，`failedCount` 会漏掉“被误标 complete/ongoing、但实际有失败子任务”的根任务——这也是必须先修聚合、再加按钮的原因。

**Step 4：tab 数量 badge**

现有七个 `filterTask` computed 可直接复用长度；或者合并成一个 `tasksByStatus` computed。示例（`ALL_STATUSES` 可以替换现有 `app.vue` 里的字面量数组，避免两处维护）：

```ts
const counts = computed<Record<Status, number>>(() => {
    const result = Object.fromEntries(ALL_STATUSES.map(s => [s, 0])) as Record<Status, number>;
    for (const task of provider.tasks) result[task.progress.status]++;
    return result;
});

const options = computed(() => ALL_STATUSES.map(name => ({
    label: `${t($gui.$tabs + '.' + name)} (${counts.value[name]})`,
    value: name,
})));
```

**Step 5：i18n**

在 `zh-Hans`/`zh-Hant`/`en` 三份资源里加：

```ts
gui: {
    // ...
    "retry-all": "重试全部失败任务（{count}）",
    "retry-all-done": "已开始重试",
    "retry-all-detail": "共 {count} 个任务",
    "failed-summary": "{count} 个任务失败",
}
```

`i18nKeys` 的类型以 `zh-Hans` 为源（[i18n/utils.ts](src/i18n/utils.ts)），三语 key 必须保持一致。

**Step 6：验收**

- 有失败时底栏按钮出现，数量正确；无失败时隐藏。
- 点击后所有根任务（含嵌套失败）进入重试，状态从 complete/error 正确迁移到 ongoing → error/complete。
- 重试期间按钮 loading，不能重复点击。
- 重试后失败任务仍在 error tab，成功的进入 complete tab。
- 不出现“重试后父任务 complete 但子任务 error”。

### 3.6 如果暂缓一键重试：架构上应该怎么改

不建议“在 UI 里遍历 `provider.tasks`，手动找所有 error 叶子并调 `retry()`”这种补丁，因为它会绕过容器状态，继续制造 R2/R3。

正确的顺序是：

1. **先把容器状态改成派生/唯一聚合入口**（2.4 或 2.5）；
2. 把“失败”变成树上的显式状态（`progress.error`）；
3. 再加“选择/批量命令”这一层。批量命令应该属于 provider/domain，而不是 Vue 组件；组件只负责展示计数和触发命令。

如果最终选择 2.5 的派生状态方案，一键重试的实现会退化成：

```ts
await Promise.allSettled(
    provider.tasks
        .filter(t => t.progress.status === 'error')
        .map(t => t.retry())
);
```

不需要任何递归收集失败叶子的逻辑，因为 status 已经天然上卷。

---

## 4. 建议的实施计划

### Phase 0：建立测试基线（0.5 天）

- 保留现有 [task.test.ts](src/modules/downloader/types/base/task.test.ts)。
- 新增 `src/modules/downloader/types/base/retry.test.ts`（或扩展现有文件），覆盖第 5.1 节矩阵。
- 在改代码前先让“失败重试仍失败 → 父级 error”的测试红掉，确认复现。

### Phase 1：状态聚合修复（P0，1 天）

文件：

- [task.ts](src/modules/downloader/types/base/task.ts)
  - 增加 `refreshFromChildren()`；
  - `run()` 结尾改为调用它；
  - `retry()` 去掉父级写入，改为重试后聚合；
  - 展开失败分支 `resolve()` runPromise；
  - `abort()` 后通知父级（可选，但推荐）。
- [browser/main.ts](src/modules/downloader/providers/browser/main.ts)、[fsa/main.ts](src/modules/downloader/providers/fsa/main.ts)、[aria2/main.ts](src/modules/downloader/providers/aria2/main.ts)
  - 删除三个 `retry()` 中的 `parent.progress.finished++` / `parent.status = 'complete'` 块；
  - **每个叶子 `run()` 结束时（成功/失败/终止）都调用 `parent?.refreshFromChildren()`**，否则父级进度不再实时更新；
  - **每个叶子 `run()` 用 try/catch/finally 保证异常时落到 `error`**；aria2 的 `addUri`、`saveAs` 尤其需要；
  - `retry()` 结束后同样调用 `parent?.refreshFromChildren()`；
  - aria2 的 `retry()` 注意 `sendRequest` 抛错时也要通知父级。
- [provider.ts](src/modules/downloader/types/base/provider.ts)
  - `runWithRetry` 加退避、可中断；
  - （可选）`retryAllFailed()`。

验收：3.2、3.3 的所有复现用例转为“父级保持 error / 正确 complete”。

### Phase 2：错误与 UI 反馈（P1，1 天）

- [model.ts](src/modules/downloader/types/model.ts)：`Progress` 增加 `error`。
- 三个 provider 的 catch 写入 `progress.error`；重试开始时清空。
- [BaseTaskItem.vue](src/modules/downloader/gui/components/BaseTaskItem.vue)：错误图标/tooltip；失败数量。
- [ResourceTaskItem.vue](src/modules/downloader/gui/components/ResourceTaskItem.vue)：显示失败子任务数（可递归）；不再只显示 aborted。
- [app.vue](src/modules/downloader/gui/app.vue)：默认 tab 改 `ongoing`；tab 数量。
- `loading` 全部加 `try/finally`；失败 toast（建议 provider 层 debounce 汇总，避免刷屏）。
- 实现 `restart()`（重置子树后 run），替换 `ResourceTaskItem`/`FileTaskItem` 的 `abort + run`。

### Phase 3：一键重试（P1，0.5 天）

- `retryAllFailed()`；
- 底栏按钮 + loading + toast；
- i18n 三语；
- 测试：多根任务混合状态、嵌套失败、重复点击、空列表。

### Phase 4：响应式清理（P2，1～1.5 天）

- `name`/`error`/`retryCount` 显式响应式（getter/setter 或 state 对象）。
- 重写 `AppTaskDetail`：`open(task)` + `shallowRef`，删除 props 快照/deep watch；复用常驻 `rootTaskDetail` 或详情栈。
- 移除 `main.ts` 的死代码或真正使用它。
- 注意：`ui-utils` 的 props workaround 不是本项目专有，misc/settings 等模块也在用；**不要全局删除**，只调整详情组件不再依赖它。

### Phase 5：小修（P3，0.5 天）

- [FileTaskItem.vue:146](src/modules/downloader/gui/components/FileTaskItem.vue#L146) 百分比判断；
- `bg-grey-700` → `bg-gray-700` 或主题色；
- 合并进度格式化；
- `BaseFileTask.subTasks` 响应式一致性；
- 更新 `TODO.md` 第 131-138 行。

### 文件级变更清单

| 文件 | 变更 |
|---|---|
| [task.ts](src/modules/downloader/types/base/task.ts) | 聚合入口、run/retry/abort/restart、runPromise、name state |
| [provider.ts](src/modules/downloader/types/base/provider.ts) | 自动重试退避、retryAllFailed |
| [browser/main.ts](src/modules/downloader/providers/browser/main.ts) | 删除父级写入、错误状态、通知父级 |
| [fsa/main.ts](src/modules/downloader/providers/fsa/main.ts) | 同上 |
| [aria2/main.ts](src/modules/downloader/providers/aria2/main.ts) | 同上；RPC 异常处理 |
| [model.ts](src/modules/downloader/types/model.ts) | Progress.error；可能改 TaskLike.progress 类型 |
| [app.vue](src/modules/downloader/gui/app.vue) | 底栏、badge、默认 tab、错误汇总 |
| [app-taskdetail.vue](src/modules/downloader/gui/app-taskdetail.vue) | 改为 open(task)/直接渲染 subTasks |
| [ResourceTaskItem.vue](src/modules/downloader/gui/components/ResourceTaskItem.vue) | 复用详情、错误计数、try/finally |
| [FileTaskItem.vue](src/modules/downloader/gui/components/FileTaskItem.vue) | try/finally、百分比修复 |
| [BaseTaskItem.vue](src/modules/downloader/gui/components/BaseTaskItem.vue) | 错误展示、颜色、进度派生 |
| [i18n/zh-Hans.ts](src/i18n/zh/zh-Hans.ts) 等三语 | 新增 key |
| [main.ts](src/modules/downloader/main.ts) | 详情实例、默认 tab、死代码清理 |
| [task.test.ts](src/modules/downloader/types/base/task.test.ts) / 新测试 | 重试/聚合/自动重试用例 |

---

## 5. 测试方案

### 5.1 单测矩阵

| 用例 | 输入 | 期望 |
|---|---|---|
| 首次 run 有一个失败 | 2 文件，1 失败 | 父 error，finished=1，失败子 error |
| 重试仍失败 | 上例，子 retry 仍失败 | 父 error，finished=1（不能被标 complete） |
| 重试成功 | 上例，子 retry 成功 | 父 complete，finished=2 |
| 多层嵌套失败 | root → child → 1 file 失败 | root/child 都 error |
| 多层重试仍失败 | 上例 retry | 所有层保持 error，不出现 complete |
| 子资源重新展开成功 | child expand 第一次抛错，第二次成功 | root 最终 complete，finished=1（当前是 ongoing，必须红→绿） |
| 子资源重新展开失败 | child expand 两次都抛错 | root error（不是 ongoing） |
| 叶子 retry 抛错 | retry 抛异常 | root error（不是 ongoing） |
| 叶子 run 抛错 | run 置 ongoing 后抛异常（模拟 aria2 addUri 失败） | 叶子必须 error；root 必须 error（不能停在 ongoing） |
| autoRetry=3 且一直失败 | 记录 retry 调用次数（用 fake timers 跳过退避） | 调用 3 次，最终 error |
| autoRetry=-1 + abort | 重试中 abort | 循环退出，不无限跑 |
| abort 级联 | Hanging 子任务 | 父 aborted，子 aborted |
| 单独 abort 子任务 | 父 running，子 abort | 父按聚合规则收敛（需产品定义：complete 还是 aborted） |
| restart aborted 容器 | abort 后 restart | 全部子任务重新下载，finished=total |
| restart error 资源 | 资源 error 后 restart | 真正重新执行 |
| 一键重试 | 2 个 error 根任务 + 1 个正常 | 只对 2 个调用 retry，返回 2（fire-and-forget 实现需等待微任务后再断言） |
| `name` 响应式 | 只改 name，观察 effect | effect 重跑（当前不重跑，应红→绿） |

测试基建：现有 [task.test.ts](src/modules/downloader/types/base/task.test.ts) 已有 `FakeFileTask`/`FailingFileTask`/`HangingFileTask` 和 mock；可以复用并扩展。注意 provider 类需要 mock `@/utils`/GM。

### 5.2 复现脚本（分析时使用，已删除，可按此重建）

以下代码用于复现 R2/R3/R4，可作为新测试的起点。文件放在 `src/modules/downloader/types/base/` 下，命名 `*.test.ts`，用 `npx vitest run <file>` 执行。需要三个 mock 以避免加载浏览器 UI。**注意：这里的 `expect` 断言的是“当前 bug 行为”，用于复现；改成正式回归测试时应按 5.1 的反向期望改写（例如重试失败后父级应为 `error`）。**

```ts
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/i18n/main.js', () => ({
    default: { global: { t: (key: string) => key } },
}));
vi.mock('@/utils/helpers/toast/main.js', () => ({
    toast: Object.assign(() => {}, { add: () => {}, remove: () => {} }),
}));
vi.mock('@/styling.js', () => ({
    styling: { applyTo: () => () => {} },
}));

import { effect, reactive } from 'vue';
import { BaseFileTask, BaseResourceTask } from './task.js';
import type { DownloadTarget, ExpandFn, Resource } from '../model.js';

/** 模拟真实叶子：retry 里无条件累加父级（复刻 browser/main.ts:172-178） */
class OkFileTask extends BaseFileTask {
    public provider = 'fake';
    public runCalls = 0;
    async run(): Promise<void> {
        this.runCalls++;
        this.progress.status = 'complete';
        this.progress.finished = this.progress.total = 1;
    }
    pause(): void {}
    unpause(): void {}
    async abort(): Promise<void> {}
    async retry(): Promise<void> {
        if (this.progress.status !== 'error') return;
        await this.run();
        if (this.parent) {
            const progress = this.parent.progress;
            progress.finished++;
            if (progress.finished === progress.total) progress.status = 'complete';
        }
    }
}

class FailFileTask extends OkFileTask {
    async run(): Promise<void> {
        this.runCalls++;
        this.progress.status = 'error';
    }
}

function makeTask(options: {
    fileTasks: (parent: BaseResourceTask, target: DownloadTarget) => BaseFileTask;
    children?: Resource[];
    expand?: ExpandFn;
}) {
    const expand: ExpandFn = options.expand ?? (async (resource: Resource) => {
        resource.name = resource.id;
        resource.meta = {};
        if (resource.id === 'root') {
            resource.files = [
                { kind: 'download', name: 'a.jpg', path: '/a.jpg', url: 'https://x/a.jpg' },
                { kind: 'download', name: 'b.jpg', path: '/b.jpg', url: 'https://x/b.jpg' },
            ];
        } else {
            resource.files = [{ kind: 'download', name: 'c.jpg', path: '/c.jpg', url: 'https://x/c.jpg' }];
        }
        if (options.children) resource.children = options.children;
    });
    const resource: Resource = { id: 'root', type: 'post', name: null, meta: {}, source: {} };
    return new BaseResourceTask(null, resource, {
        provider: 'fake',
        features: [],
        template: '{Name}',
        expand,
        fileTaskFactory: options.fileTasks,
    });
}
```

**A. 重试失败仍标完成**

```ts
it('retry failure still marks parent complete', async () => {
    const task = makeTask({
        fileTasks: (parent, target) =>
            target.path === 'a.jpg' ? new OkFileTask(parent, target) : new FailFileTask(parent, target),
    });
    await task.init;
    await task.run();
    expect(task.progress.status).toBe('error');
    expect(task.progress.finished).toBe(1);

    await task.retry();
    console.log('after retry:', task.progress.status, task.progress.finished,
        task.progress.total, task.subTasks.map(t => t.progress.status));
    // 当前实现：complete / 2 / 2 / [complete, error]
    expect(task.progress.status).toBe('complete');
    expect(task.progress.finished).toBe(2);
});
```

**B. 自动重试只跑一轮**

```ts
it('auto-retry loop stops after one round despite autoRetry=3', async () => {
    const task = makeTask({
        fileTasks: (parent, target) =>
            target.path === 'a.jpg' ? new OkFileTask(parent, target) : new FailFileTask(parent, target),
    });
    await task.init;
    await task.run();

    let rounds = 0;
    let retries = 3;
    while (retries !== 0 && task.progress.status === 'error') {
        rounds++;
        retries--;
        await task.retry();
    }
    console.log('auto retry rounds:', rounds, 'status:', task.progress.status);
    expect(rounds).toBe(1);   // 当前实现；修复后应为 3
});
```

**C. 子资源重新展开（成功/失败都卡 ongoing）**

```ts
it('root stays ongoing even when child re-expand retry succeeds', async () => {
    let childExpandAttempts = 0;
    const expand: ExpandFn = async (resource: Resource) => {
        if (resource.id === 'root') {
            resource.name = 'root';
            resource.meta = {};
            resource.children = [{ id: 'child', type: 'post', name: null, meta: {}, source: {} }];
        } else {
            childExpandAttempts++;
            if (childExpandAttempts === 1) throw new Error('api down once');
            resource.name = 'child';
            resource.meta = {};
            resource.files = [{ kind: 'download', name: 'a.jpg', path: '/a.jpg', url: 'https://x/a.jpg' }];
        }
    };
    const root = new BaseResourceTask(null,
        { id: 'root', type: 'posts', name: null, meta: {}, source: {} },
        {
            provider: 'fake', features: [], template: '{Name}', expand,
            fileTaskFactory: (parent, target) => new OkFileTask(parent, target),
        });

    await root.init;
    await root.run();
    await root.retry();

    console.log('root=', root.progress.status, `${root.progress.finished}/${root.progress.total}`,
        'child=', root.subTasks[0].progress.status);
    // 当前实现：root ongoing 0/1, child complete 1/1
    expect(root.progress.status).toBe('ongoing');
});
```

**D. `name` 非响应式**

```ts
it('name-only effect does not rerun on raw name assignment', async () => {
    const task = makeTask({
        fileTasks: (parent, target) => new OkFileTask(parent, target),
    });
    const list = reactive([task]);
    let nameRuns = 0;
    let readName: string | null = 'unset';
    effect(() => {
        nameRuns++;
        readName = list[0].name;
    });
    await task.init;

    console.log('name effect runs:', nameRuns, 'observed:', readName,
        'raw:', task.name, 'via proxy:', list[0].name);
    // 当前：runs=1, observed=null, raw/via proxy 已是 'root'
    expect(nameRuns).toBe(1);
    expect(readName).toBe(null);
    expect(list[0].name).toBe('root');
});
```

**E. >2GB 百分比位运算**

```bash
node -e "console.log(1500000000 | 2999999999)"   # -67600385
```

### 5.3 手工 UI 验收

1. 正常下载一个帖子：tab 从 init/ongoing 到 complete，进度数字实时变化。
2. 制造失败（例如把 URL 改成 404）：任务出现在 error；重试仍失败后**必须仍在 error**，不能出现在 complete。
3. 详情窗打开时，父任务新增子任务/进度变化能实时显示；无 deep watch 后仍正常。
4. 创作者批量下载，其中一个 post 的 expand 失败：重试成功后根任务应 complete；失败后根任务应 error，不能 ongoing。
5. 有失败任务时底栏出现“重试全部失败（N）”；点击后所有失败任务进入重试；重复点击无效。
6. 下载 3GB 文件，进度百分比正常（>0）。
7. 切换语言：任务行、底栏、错误文案同步更新。
8. 关闭页面确认：只有真正有 ongoing/paused 任务时才提示；卡 ongoing 的 bug 修复后不会误报。

---

## 6. 风险、边界与待评审问题

### 6.1 风险

- **暂停语义**：`refreshFromChildren()` 需要保留 paused；`unpause()` 要把状态改回 ongoing 并继续子任务。现有 `pause()` 先 `await` 子任务暂停再设父 paused（[task.ts:168-174](src/modules/downloader/types/base/task.ts#L168-L174)），与聚合入口可能重复写。
- **aborted 子任务的产品语义**：当前父任务会 complete（只统计 error）。改成派生状态后，是 complete 还是 aborted/partial，需要产品确认。
- **重试重入**：`retry()` 没有重入保护；主列表/详情/自动重试可能并发。建议加 `retrying` 标志或 provider 级锁。
- **自动重试的取消**：退避期间用户 remove 任务，循环要及时退出；`runWithRetry` 是 fire-and-forget，错误要 catch。注意 `abort()` 对 `error` 任务不生效（只在 queue/ongoing 生效），必须用“任务是否还在 provider.tasks 中”或显式 cancel 标志来判断。
- **批量重试的并发**：不要一口气把所有根任务的 expand 同时打出去；文件下载本身由 `Queue` 限流，但 expand 的 API 请求没有。建议用小并发池（如 3）分批启动，而不是串行等待整个下载完成。
- **详情栈**：复用常驻详情实例后，嵌套详情需要返回栈；如果产品不要求，可以只支持一层。
- **不要引入 Pinia**：当前架构足够，引入新依赖收益低。
- **测试环境**：`task.ts` 间接依赖 toast/i18n/styling，单测需要现有三个 mock；provider 测试还需要 GM mock。

### 6.2 待评审问题

1. 父任务含 aborted 子任务时，应该显示 `complete`、`aborted` 还是新的 `partial` 状态？
2. 自动重试应该按“根任务轮次”还是“每个文件独立计数+退避”？当前设置文案（[zh-Hans.ts:322-325](src/i18n/zh/zh-Hans.ts#L322-L325)）是“下载任务失败时最多自动重试几次”，模糊。
3. 一键重试的范围：只重试主列表的根任务，还是也包含详情里单独失败的子任务？（按树聚合后两者等价，但 UI 文案要说清楚“N 个任务”还是“N 个文件”。）
4. 一键重试是“发起即返回”还是“等待全部结束再 toast”？
5. `restart` 是否保留已成功的文件？当前是整棵树重下；如果希望只补失败，应该引导用户用 `retry` 而不是 `restart`。
6. `init` tab 是否还需要保留？任务几乎瞬间离开 init，是否合并到 ongoing/queue？
7. 是否把任务树持久化（刷新不丢）？当前没有，不在本次范围。

---

## 7. 附：问题与代码位置速查

| 主题 | 位置 |
|---|---|
| 容器 run/聚合 | [task.ts:130-162](src/modules/downloader/types/base/task.ts#L130-L162) |
| 容器 retry | [task.ts:203-235](src/modules/downloader/types/base/task.ts#L203-L235) |
| 容器 abort/pause | [task.ts:164-201](src/modules/downloader/types/base/task.ts#L164-L201) |
| 叶子 retry（browser） | [browser/main.ts:160-179](src/modules/downloader/providers/browser/main.ts#L160-L179) |
| 叶子 retry（fsa） | [fsa/main.ts:325-344](src/modules/downloader/providers/fsa/main.ts#L325-L344) |
| 叶子 retry（aria2） | [aria2/main.ts:345-364](src/modules/downloader/providers/aria2/main.ts#L345-L364) |
| 自动重试 | [provider.ts:49-70](src/modules/downloader/types/base/provider.ts#L49-L70) |
| 任务筛选/tab | [app.vue:28-73](src/modules/downloader/gui/app.vue#L28-L73) |
| 详情窗 | [app-taskdetail.vue:35-74](src/modules/downloader/gui/app-taskdetail.vue#L35-L74) |
| 详情打开逻辑 | [ResourceTaskItem.vue:111-140](src/modules/downloader/gui/components/ResourceTaskItem.vue#L111-L140) |
| 任务行操作/按钮 | [BaseTaskItem.vue:118-205](src/modules/downloader/gui/components/BaseTaskItem.vue#L118-L205) |
| 文件进度显示 | [FileTaskItem.vue:129-153](src/modules/downloader/gui/components/FileTaskItem.vue#L129-L153) |
| downloadState | [main.ts:245-256](src/modules/downloader/main.ts#L245-L256) |
| 标题/关闭守护 | [misc/main.ts:56-123](src/modules/misc/main.ts#L56-L123) |
| TODO 一键重试 | [TODO.md:131-138](TODO.md#L131-L138) |

---

**给接手 Agent 的一句话**：先修 `BaseResourceTask` 的“唯一聚合入口”（或直接派生 `progress`），再动 UI。当前所有“父任务显示完成/一直下载中”的现象，根因都在 [task.ts:208-235](src/modules/downloader/types/base/task.ts#L208-L235) 和三个 provider 的 `retry()` 父级写入；在这些改掉之前，一键重试、错误统计、详情窗优化都会建在流沙上。
