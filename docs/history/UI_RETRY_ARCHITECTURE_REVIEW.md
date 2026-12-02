# 对《UI–数据响应式架构与重试逻辑改进方案》的评审与细化

> 评审对象：`UI_RETRY_ARCHITECTURE_PROPOSAL.md`（715 行）
> 代码基线：`12a3656`（1.11.5）；评审时工作区有两份未跟踪的方案/分析文档（本文件为评审新增）
> 评审方式：逐行静态核对本仓库现有代码，并与 `DOWNLOADER_STATE_AND_RETRY_ANALYSIS.md` 的结论互证
> 运行时说明：本环境执行 `npx vitest run` 时，`vitest.config.ts` 加载阶段被沙箱以 `spawn EPERM` 拒绝（esbuild 子进程无法启动），因此**未取得运行时测试基线**。下文把“代码可证”与“必须运行时确认”分开标注；建议实施前在非沙箱终端先跑一遍现有测试。

---

## 0. 结论摘要

### 0.1 总体判断

方案的方向是正确的，质量也明显高于普通“修 bug”文档：它没有停在“加重试按钮”，而是抓住了根因——**容器的状态不是派生的，父状态有多个写入者**；并据此提出状态对象、状态机、错误分类、重试引擎、状态→UI 注册表、UI store、详情复用等结构性改造。对另一份报告的对照评审也基本准确。

但**不建议按原文直接实施**：方案里有 4 个会直接导致实现失败或返工的硬伤，以及 6 个必须先补的前提。修掉之后，它可以作为实施规格使用。

主观评分：

| 维度 | 评分 | 说明 |
|---|---|---|
| 问题定位与优先级 | 9/10 | 根因判断正确；“先修聚合，再做重试/UI”的顺序正确 |
| 目标架构合理性 | 8.5/10 | 分层、派生聚合、注册表、引擎方向都对 |
| 代码级可实施性 | 6/10 | 主要扣在 §4.2/§4.3/§4.5 的类型与执行模型 |
| 工作量估计 | 偏低约 40%–60% | 见 §0.5 |
| 事实核对 | 24/28 完全准确，3 条部分准确，1 条原因链错误 | 见 §2 |

**方案里我明确保留、并建议照做的判断**：

- 根因是“容器状态命令式维护 + 父子互相写”，不是“重试策略不够好”；先修数据模型、再谈引擎/UI 的顺序正确。
- 容器 `progress` 必须派生；`finished++` 和叶子写祖先必须删除，不能靠补 `refreshFromChildren()` 的调用纪律当终态。
- `aborted` 子级只计数、不上卷；根级取消用显式 `intent`；不新增 `partial` 之类的新 `Status`（否则会撞“多映射”问题）。
- 错误必须进响应式模型并分类；不可重试错误不能被自动重试。
- 重试需要 attempt/退避/取消/单飞，且手动重试应立即执行。
- 状态→UI 用单一注册表；详情窗复用常驻实例；不引入 Pinia/虚拟列表依赖（先用 `content-visibility` + 仅挂载当前 tab）。
- 分阶段、可回滚；每阶段有验收和测试矩阵。

这些判断在下面的“硬伤”之外不受影响；我的修订主要是补执行级细节，而不是推翻方向。

### 0.2 必须修正的 4 个硬伤

1. **派生聚合无法表达“容器自身展开失败”**：`phase` 只有 `init/expanding/ready`，`deriveStatus` 不读 `state.error`；展开失败且 0 子任务时会被派生为 `complete`（方案 §4.3）。
2. **Vue 代理会解包类实例上的 ref 字段**：`provider.tasks` 是 `reactive([])`，`tasks[i]` 是 Proxy，方法里的 `this` 是 Proxy；`this.phase` / `this._progress` 会被自动解包成值，`this.phase.value` / `this._progress.value` 变成 `undefined`。方案里的 `phase = ref(...)` 与 `_progress` getter 恰好各踩一半：前者会坏，后者每次访问新建 computed、缓存失效。
3. **重试执行单元不明确**：`runWithRetry` 对根任务调用 `engine.run(task)`，而 `engine.run` 又会 `await task.execute()`。如果“容器的一次 execute”是“跑全部子任务”，那么根级重试会把已成功的子任务全部重下（浏览器/FSA 的叶子 `run()` 只挡 `ongoing`，不挡 `complete`）。必须明确：**只对叶子传输和容器 expand 做 attempt 循环，容器 run 只做编排**。
4. **`autoRetry` 语义错位 + 配置快照**：现有设置是“失败后最多再重试几次”（首次 + N 次）；方案 `maxAttempts = autoRetry` 且 `attempt >= maxAttempts` 停止，会把“重试 3 次”变成“总共尝试 3 次”。同时 `defaultPolicy` 在模块加载时快照 `autoRetry`，而该设置没有 `reload: true`，运行中修改不会生效。

### 0.3 必须先补的 6 个前提

1. **容器的 `state.error` 在派生模型里对子任务错误为空**；一键重试的 `error.retryable` 判定和错误行文案必须递归到叶子（或提供 `firstError/errors` 派生）。
2. **`BulkReport` 缺 `done`/`cancel` 的完整语义**；在 `autoRetry = -1` 下“等待结束再汇总”永远不结束；`cancel` 只清定时器、不处理 in-flight attempt。
3. **错误分类依赖当前代码拿不到的信息**：`GM_download.onerror.details` 是 `string` 不是 `{status}`；HTTP status 在 `onload` 参数里且 Violentmonkey 不提供；`download()` 现在把 status 丢掉了；aria2 轮询没请求 `errorCode/errorMessage`。
4. **`apiRequest` 会把 `{error: ...}` 错误响应写进 60 分钟缓存**；expand 失败重试会一直命中缓存，重试按钮“看起来没生效”。
5. **现有 `task.test.ts` 不会自动全绿**：叶子任务直接写 `this.progress.status`，`pause` 用例依赖“父任务立即 paused”，而方案的 `deriveStatus` 没让 `requested='pause'` 参与派生。
6. **浏览器 `GM_download` 重试没有 `conflictAction`**，会把 `a.jpg` 重下成 `a (1).jpg`；与 §10.9 指出的 aria2 问题同类，方案漏了。

### 0.4 额外发现（两份报告都没提，直接影响重试正确性）

- **FSA 会把 HTTP 404/500 的错误页写成文件并标 `complete`**：native fetch 404 → catch → GM_xhr 兜底；`requestBuffer` 的 `onload` 对 4xx 也 resolve；代码把响应体写入文件并置 complete。
- **aria2 在 `dir` 为空、文件名无路径分隔符时 `buildPath` 直接抛错**：`run()` 已把状态置 `ongoing`，没有 catch，随后 `gid` 为空，`abort()` 在 `if (!this.gid) return` 处直接返回——任务永久卡 `ongoing`。
- **API 错误响应缓存**（上面前提 4）。
- **移除任务后 run/自动重试仍继续**：`removeTask` 不 await abort、不通知 `runWithRetry`；`init` 阶段移除尤其明显。
- **`save` 分支不可取消**：browser/aria2 的 `save` 分支没有 `runPromise`/controller，abort 后仍会走到 `complete`。
- **`ensurePermission` 返回 false 被忽略**：FSA 后续写入才抛 `NotAllowedError`，分类信息丢失。

### 0.5 工作量

原文 P1–P2 约 2–3 天、P3–P4 约 2 天、P5 约 1–2 天，总计 5–8 人日。按修订后的范围（含错误采集链路、三 provider `doRun` 改造、测试迁移、批量报告、UI 注册表与详情复用）更接近 **10–14 人日**；如果先做 P0/P1 的“止血版”（只修聚合与生命周期，不动引擎/UI），可以压到 **2–3 人日**，且能立刻消除“假的已完成/永久下载中”。

---

## 1. 评审方法与基线

- 逐行核对了 `types/base/task.ts`、`provider.ts`、3 个 provider、`gui/**`、`main.ts`、`model.ts`、`network-utils.ts`、`fsa/utils.ts`、`api/main.ts`、`api/cache.ts`、`ui-utils.ts`、`TabLayout/*`、`storage.ts`、i18n 与测试。
- 与 `DOWNLOADER_STATE_AND_RETRY_ANALYSIS.md` 的 P0 复现结论互证；没有重新运行探针（原方案的临时探针已删除，`.cowork-temp` 里的脚本与本主题无关）。
- 运行时测试未执行：`npx vitest run` 在 `vitest.config.ts` 加载阶段被沙箱以 `spawn EPERM` 拒绝（esbuild 子进程）。因此下文把“代码可证”与“需运行时确认”分开；建议实施前在非沙箱终端先跑一遍基线。

---

## 2. 与现有代码的逐项核对

### 2.1 状态模型（A1–A8）

| # | 方案结论 | 代码证据 | 判定 |
|---|---|---|---|
| A1 | 父计数由子任务远程 `++` | `task.ts:145-150`；`browser/main.ts:173-178`；`fsa/main.ts:338-343`；`aria2/main.ts:358-363` | ✅ 准确 |
| A2 | 父状态只在 `run()` 末尾算一次，`retry()` 不重算自己 | `task.ts:153-158`、`task.ts:225-234` | ✅ 准确 |
| A3 | `failed.length === 0` 被当展开失败，清空子任务重下 | `task.ts:211-222` | ⚠️ 机制准确，但“会把已完成任务全部清空”需要“父任务 error 但直接子任务都非 error”的前置状态；正常路径只有展开失败会进入。派生方案下该分支应改为“仅 `phase==='failed'` 才重展开”。 |
| A4 | `run()` 守卫含 error，`abort()` 只处理 queue/ongoing | `task.ts:132`、`task.ts:193` | ✅ 准确；另外 `paused/init` 都无法 abort，`removeTask` 只 splice（`provider.ts:26-37`） |
| A5 | 无错误对象 | `task.ts:107-111`；`browser/main.ts:120-125`；`fsa/main.ts:280-289`；aria2 轮询只取三个字段（`aria2/main.ts:254-258`） | ✅ 准确 |
| A6 | 无 attempt / next retry | 全模型无字段；`provider.ts:62-69` 只有局部 `retries` | ✅ 准确 |
| A7 | `Progress` 语义重载 | `model.ts:36-55`；叶子字节、容器计数 | ✅ 准确 |
| A8 | 状态散落 6 处 | `BaseTaskItem.vue:123-147`、`app.vue:31-34`、`main.ts:251-256`、`aria2/utils.ts:51-58`、i18n `$common` | ✅ 准确（`ARIA2_STATUS_MAP` 属于 provider 映射，不算 UI；但“加状态要改 6 处”成立） |

### 2.2 重试（B1–B9）

| # | 方案结论 | 代码证据 | 判定 |
|---|---|---|---|
| B1 | 循环只认 error，`retry()` 一进来改 ongoing → 只重试 1 次 | `provider.ts:62-69`、`task.ts:225` | ❌ **结论对，原因链不完整**。循环条件在 `await task.retry()` **之后**求值；`retry()` 内部改 ongoing 不会在 await 期间中断循环，但**只要 `retry()` 结束时状态不是 `error`，循环就退出**。实际 `retry()` 结束时：叶子路径被无条件 `parent.finished++` 标成 `complete`（`browser/main.ts:173-178` 等）；嵌套容器/展开失败路径停在 `ongoing`（`task.ts:229-234` 只写父、不重算自己）。所以真正要修的是“`retry()` 没有恢复/上报真实终态”，而不只是 `task.ts:225` 那一行。 |
| B2 | 零延迟；`autoRetry < 0` 紧循环 | `provider.ts:62-69` | ✅ 准确 |
| B3 | 不区分可重试/不可重试 | 三个 provider 的 catch 只置 error | ✅ 准确 |
| B4 | 手动/自动无互斥/单飞 | `FileTaskItem.vue:109-113`、`ResourceTaskItem.vue:105-109`（各自 `loading`）、`provider.ts:53` | ✅ 准确；同一组件内 `loading.value=true` 是同步的，但 handler 不检查 `loading`，双击仍可能进第二次；主列表与详情窗各一份 `loading`，必现并发入口 |
| B5 | 只有“失败部分”，无“重置重来”；restart 写在 UI 且对资源失效 | `task.ts:208-235`；`FileTaskItem.vue:75-80`、`ResourceTaskItem.vue:71-76` | ✅ 准确 |
| B6 | retry 不重置 attempt、不清理 runPromise/gid/AbortController | 各 provider `retry()` | ⚠️ 部分准确：`runPromise` 每次 `run()` 重新赋值，`AbortController` 在已 abort 时会重建，aria2 `gid` 会被新 `addUri` 覆盖；真正的问题是“异常时不落终态”（aria2 `addUri`/`buildPath` 抛错停在 ongoing）和“没有 attempt/定时器句柄”。 |
| B7 | aria2 重试不幂等 | `aria2/main.ts:243-247` 只传 `{dir,out}` | ✅ 准确 |
| B8 | aria2 未连接时 `run()` 直接 return，卡 queue | `aria2/main.ts:226-229` | ✅ 准确 |
| B9 | 无一键重试/批量入口 | `app.vue:157`、`TODO.md:131-138` | ✅ 准确 |

### 2.3 UI（C1–C11）

| # | 方案结论 | 代码证据 | 判定 |
|---|---|---|---|
| C1 | 每个组件各自 filter | `app.vue:45-73` | ✅ 准确 |
| C2 | 7 个 TabPanel 全挂载，仅 CSS hidden | `TabPanel.vue:24`；`app.vue:95-155` | ✅ 准确 |
| C3 | 每行一个 ConfirmDialog + Menu + uuid | `BaseTaskItem.vue:159/173/378-394/506-516` | ✅ 准确 |
| C4 | 操作逻辑在 File/Resource 整段复制 | `FileTaskItem.vue:52-113`、`ResourceTaskItem.vue:48-109` | ✅ 准确；`restart` 两者都不检查状态 |
| C5 | 两份手写 Record + 字符串拼 i18n | `BaseTaskItem.vue:123-147`、`426`、`455` | ✅ 准确 |
| C6 | 百分比/字节重复；位运算 | `FileTaskItem.vue:146`；`BaseTaskItem.vue:133-137` | ✅ 准确；`>2GB` 位运算溢出会恒显示 0%（`3GB` 时 `finished` 与 `total-1` 按位或的结果为负） |
| C7 | 详情每次新建 App；deep watch | `ResourceTaskItem.vue:116-140`；`app-taskdetail.vue:43-66` | ⚠️ 基本准确；`handleClose` 在正常关闭时会触发并清理，只有“被外部移除/未关闭”时才泄漏。`app.provide` 在 mount 后仍能对之后创建的子组件生效，不是完全死代码，但用 root 实例做“详情控制器”确实脆弱。 |
| C8 | 裸类实例 + 裸写字段 | `task.ts:48`、`88`；`progress` 在构造时 reactive | ✅ 准确 |
| C9 | `resource/target` 被深代理 | `task.ts:57/283`；`provider.tasks` reactive | ✅ 准确（Blob/File 这类非 plain object 不会被深代理，但 `resource`/`target` 是 plain object） |
| C10 | 进度事件直接写 reactive，无节流 | browser `onprogress`、fsa `onprogress` | ✅ 准确 |
| C11 | 无空状态/计数/批量 | `app.vue` 全 TabPanel | ✅ 准确 |

统计：24 条完全准确，3 条部分准确（A3/B6/C7），1 条结论正确但原因链错误（B1）。

---

## 3. 方案中的硬伤与修正

### 3.1 P0-1：派生聚合无法表达“容器自身展开失败”

方案 §4.3：

```ts
export function deriveStatus(subTasks, phase, requested): Status {
    if (phase === 'init') return 'init';
    if (phase === 'expanding') return 'ongoing';
    if (requested === 'abort') return 'aborted';
    const s = subTasks.map(t => t.progress.status);
    ...
}
```

`phase` 只有 `init/expanding/ready`，没有“失败”；`deriveStatus` 也不读 `state.error`。后果：

- 帖子 API 404、网络断开、`expand` 抛错时，容器 `subTasks.length === 0`、`phase` 最终只能是 `ready` → `deriveStatus` 返回 `complete`。
- 也就是说，修完派生聚合后，“展开失败”会从当前的 `error` 变成“已完成 0 项”，比现状更糟。

**修正**（三选一，推荐 A）：

A. 加 `phase: 'init' | 'expanding' | 'ready' | 'failed'`，`deriveStatus` 在 abort 之后先判 `phase === 'failed' || state.error` → `error`；`expandAndBuild` 的 catch 设 `phase='failed'`，不要再写 `progress.status`。

B. 保留三值 phase，但 `deriveStatus` 显式读 `state.error`：

```ts
if (state.error) return 'error';
```

并保证 retry 成功时清空 `error`。这要求 `state.error` 只表示“容器自身错误”，不能被子任务错误污染。

C. 单独的 `expandFailed` ref（另一份报告 A2 的做法）。可行，但 `ref` 字段同样要避开 §3.2 的代理解包问题。

同时补上 **`started`**：`phase==='ready'` 只表示“展开完成”，不表示“已经 run 过”。否则一个展开成功但 0 文件的帖子会在 `run()` 之前就派生为 `complete`；`run()` 之后才应该是 complete。推荐：

```ts
if (!state.started) return phase === 'init' ? 'init' : 'queue'; // 或保持 init
```

这也解释了方案 §10.4 的“空子树”只修了一半：`phase` 解决了“展开中”，没解决“展开完成但未开始”。

### 3.2 P0-2：Vue 代理会解包类实例上的 ref 字段

这是方案最危险的实现层问题。现有 `provider.tasks = reactive([])`，`provider.tasks[i]` 返回任务实例的 **Proxy**；`tasks[i].run()` 的 `this` 是 Proxy。Vue 的 `reactive` handler 对 ref 字段自动解包（`baseHandlers.get` 中 `isRef(res) => res.value`）。

因此方案 §4.3 的写法：

```ts
private readonly phase = ref<'init'|'expanding'|'ready'>('init');
get progress() { return this._progress.value; }
```

在 `this` 为 Proxy 时会变成：

```
this.phase          -> 'init'   （不是 Ref）
this.phase.value    -> undefined
```

`_progress` 如果是 `computed` 字段，同理：`this._progress` 直接是 Progress 值，`.value` 为 `undefined`。方案里的 `_progress` 是 **getter**，所以避开了字段解包，但 getter 内的 `computed` 回调仍然会读 `this.phase.value`——此时 `this.phase` 已被解包成字符串，`.value` 仍是 `undefined`，所以通过 Proxy 访问 `progress` 依然算不对（只有裸实例访问才正常）；同时每次访问 `progress` 都 `computed(...)` 新建一个计算属性：缓存完全失效，且每次渲染都新建 effect/依赖，属于性能和潜在泄漏问题。

我用 Node + Vue 3 实测了这一点（同一模式）：

```text
proxy phase is ref? false
proxy phase.value = undefined
proxy _p is ref? false
proxy progress = undefined        # 裸实例 a.progress === 'init'
raw element? false                # arr[0] 是 Proxy
```

`markRaw(this)` 后：

```text
raw element? true, reactive? false
phase ref? true, phase.value = init
progress = init
```

**修正（推荐组合）**：

1. 任务实例本身 `markRaw`（或在 `provider.tasks/subTasks` 使用 `shallowReactive([])`），让 UI 拿到的是裸实例，`this` 不再被 Proxy 包裹；响应式只存在于 `state`、叶子 `progress`、`subTasks`。
2. 不要把 `phase`/`_progress` 做成实例上的 `ref/computed` 字段；把 `phase` 放进普通 `reactive` 的 `state`：
   ```ts
   state = reactive<TaskState>({ phase: 'init', ... });
   ```
3. 容器 `progress` 用 **构造时创建一次** 的 computed，并通过 `toRaw(this)` 访问，作为“没有 markRaw 时”的保险：
   ```ts
   private readonly _progress: ComputedRef<Progress> = computed(() => derive(this));
   get progress(): Readonly<Progress> {
       return (toRaw(this) as this)._progress.value;
   }
   ```
   如果已经 markRaw，`toRaw(this)` 仍返回自身，安全。

补充：`markRaw` 后 `provider.tasks` 的 `push/splice/length` 仍然响应式（数组本身是 reactive），`subTasks` 同理；`task.state`、叶子 `progress` 是显式 reactive，所以 UI 仍然更新。这个组合也顺带解决 C9 的深代理开销。

### 3.3 P0-3：重试执行单元与根级重试

方案 §4.5：

```ts
protected async runWithRetry(task: BaseResourceTask) {
    await task.init;
    await this.retryEngine.run(task);     // 首次执行 + 自动重试全部交给引擎
}
```

以及 `RetryEngine.run(task)` 的时序“`await task.execute()`”。问题是：**容器的 `execute()` 是什么？**

- 如果是“跑整棵子树”，那么根任务因 1 个文件失败进入 `error` 后，引擎对根任务再 attempt 一次，会再次调用容器的 run → 浏览器/FSA 的叶子 `run()` 只挡 `ongoing`，不挡 `complete`（`browser/main.ts:65-70`、`fsa/main.ts:157-161`）→ **已成功的 99 个文件全部重下**。
- 如果容器的 `execute()` 只是 `expand`，那么容器因“子任务最终失败”进入 error 后不应该再被容器级重试；但方案的 `runWithRetry` 会在根任务 error 时继续 `engine.run(root)`，语义又不对。
- 如果 `engine.run` 只对叶子生效，那么 `runWithRetry` 不应该把根任务交给它；容器应该自己编排子任务的重试。

**修正：把“attempt 循环”限制在两种“自身操作”上，容器只做编排。**

```ts
// 叶子：一次传输
engine.run(leaf, () => this.doTransfer());

// 容器：只对 expand 做 attempt；子任务各自 run（各自含重试）
async run() {
  await this.ensureExpanded();                 // 内部对 expand 做 attempt/退避
  this.state.started = true;                   // phase 仍为 'ready'，不要引入未定义的 'running'
  await Promise.all(this.subTasks.map(t =>
     ['complete','aborted'].includes(t.status) ? undefined : t.run()
  ));
}
```

这样：

- 子任务失败 → 子任务自己的 attempt 循环耗尽 → 容器派生 `error`，**不会**重跑兄弟任务；
- 容器 expand 失败 → 容器自己的 attempt 循环重试 expand；
- 根任务不再需要 `runWithRetry` 的循环；`runWithRetry` 退化为 `await task.run()`（或直接删除，由 provider 调 `task.run()`）。

同时，`task.run()` 必须单飞：第二次调用返回同一个 `settled` Promise，而不是像现在这样 `return`（`task.ts:132`）让调用方误以为跑完了。建议引入：

```ts
private _running: Promise<TaskResult> | null = null;
run(): Promise<TaskResult> {
    return this._running ??= this.runInternal().finally(() => this._running = null);
}
```

`abort()` / `removeTask()` await `_running`/`settled`；退避等待也必须可被 abort 唤醒（见 §5.4）。

### 3.4 P0-4：`autoRetry` 语义与配置快照

现有设置文案（`zh-Hans.ts:322-325`）：“下载任务失败时最多自动重试几次；0 不自动重试；负数无限”。现有实现是“首次 + N 次循环”（`provider.ts:62-69`）。方案的：

```ts
maxAttempts: autoRetry,           // 默认 3
...
if (attempt >= maxAttempts) 停在 error
```

把“重试 3 次”变成“总共尝试 3 次”（首次 + 2 次重试），用户会感知为“重试变少了”。两种修正：

- 推荐：保留“重试次数”语义，`maxRetries = autoRetry`，循环条件 `attempt - 1 < maxRetries`；UI 显示 `重试 2/3`。
- 或者：改文案为“最大尝试次数”，并接受行为变化（需要迁移说明）。

另外，`defaultPolicy` 是模块级常量：

```ts
export const defaultPolicy: RetryPolicy = { maxAttempts: autoRetry, ... };
```

`autoRetry` 在模块求值时读一次；而 `auto-retry` 设置项没有 `reload: true`（`downloader/main.ts:144-154`），用户改设置后策略不会变。应改成函数：

```ts
maxRetries: () => globalStorage.withKeys('downloader').get('autoRetry')
```

或每次 `run` 时从 storage 构造 policy。`provider.ts:64` 现在就是每次调用读 storage，别退化成快照。

### 3.5 P1-1：`state` / `progress` 类型拼不上，叶子没有 `state`

方案 §4.2：

```ts
export interface TaskState {
    ...
    progress: { total: number; finished: number };   // 没有 status
    ...
}
export abstract class BaseTask {
    get progress(): Readonly<Progress> { return this.state.progress; } // Progress 需要 status
}
```

`Progress` 接口包含 `status`（`model.ts:36-55`），`state.progress` 只有 `total/finished`，类型不成立。同时：

- 方案只给了 `BaseTask` 的 state，没给 `BaseFileTask` 的；但 UI 的 `useTaskView` 要读 `task.state.retrying`，`TaskLike` 必须统一暴露 `state`。
- `name` 只写了 getter，没有 setter；`expandAndBuild` 里仍有 `this.name = ...`（`task.ts:88`），会直接报错。
- 叶子的 `name` 在构造时设置（`task.ts:289`），如果改成 getter-only，也要迁移。

**修正：把“可写状态”与“派生视图”分开。**

```ts
interface TaskRuntimeState {
    name: string | null;
    phase: 'init' | 'expanding' | 'ready' | 'failed';
    started: boolean;
    intent: 'none' | 'abort' | 'pause';
    attempt: number;
    maxAttempts: number;
    error: TaskError | null;
    retryAt: number | null;
    retrying: boolean;
}

// 叶子：state 里带完整 Progress（status + total + finished），保持可写
interface FileTaskState extends TaskRuntimeState {
    progress: Progress;
}

// 容器：state 不带 progress；progress 由 computed 派生
type ResourceTaskState = TaskRuntimeState;

// 共享视图
interface TaskBase {
    readonly state: TaskRuntimeState;
    readonly progress: Readonly<Progress>;
    readonly status: Status;
    ...
}
```

叶子：

```ts
class BaseFileTask {
    readonly state = reactive<FileTaskState>({ /* ... */ progress: { status:'queue', total:-1, finished:-1 } });
    get progress(): Progress { return this.state.progress; }   // reactive 对象，可写
    get status(): Status { return this.state.progress.status; }
    get name() { return this.state.name; }
    set name(v) { this.state.name = v; }
}
```

容器：

```ts
class BaseResourceTask {
    readonly state = reactive<ResourceTaskState>({ /* ... */ });
    private readonly _progress = computed<Progress>(() => { ... });
    get progress(): Readonly<Progress> { return toRaw(this)._progress.value; }
    get status(): Status { return this.progress.status; }
    get name() { return this.state.name; }
    set name(v) { this.state.name = v; }
}
```

这样：

- 现有测试里的 `this.progress.status = ...` 仍然可写（叶子 `progress` 是 reactive）；
- 容器 `progress` 只读，所有写入点会暴露成类型错误，正好逐个清掉；
- `TaskLike.progress` 从 `Reactive<Progress>` 改为 `Readonly<Progress>`；UI 只读，不受影响；
- `state.error` 只放“本任务自身错误”（容器=expand，叶子=传输），容器子任务错误用 `firstError` 派生，避免“父 error 该写谁”的歧义。

### 3.6 P1-2：`requested='pause'` 未参与派生，现有 pause 测试会红

方案 §4.2 定义了 `requested: 'none' | 'abort' | 'pause'`，并在注释里说它是“容器粘性状态的唯一来源”，但 §4.3 的 `deriveStatus` 只判断了 `requested === 'abort'`，没有判断 `'pause'`。

后果：

- `task.test.ts:191-196`：`FakeFileTask.pause()` 什么都不做，子任务仍是 `queue`；派生会得到 `ongoing`，`expect(task.progress.status).toBe('paused')` 失败。
- 真实场景：aria2 暂停是异步轮询才把子任务改 `paused`，期间父任务会短暂显示 `ongoing`；可以接受，但“点暂停后父亲一直 ongoing”如果是子任务 pause 失败，就错了。

**修正**：`deriveStatus` 在 abort 之后、active 之前处理 pause 意图：

```ts
if (intent === 'pause' && !children.some(x => x === 'error')) return 'paused';
```

同时明确：`pause()` 只设容器 `intent='pause'` 并转发子任务；`unpause()` 清 `intent` 并转发；不要再用 `progress.status='paused'` 直接写。

### 3.7 P1-3：一键重试的报告、无限重试与取消

方案 §5.1 的 `BulkReport`：

```ts
export interface BulkReport {
    total: number; succeeded: number; failed: number; skipped: number;
    running: boolean;
    cancel(): void;
}
```

缺口：

1. **没有 `done`**：`retryFailed()` 返回 `Promise<BulkReport>`，但报告本身何时完成？UI 只能轮询 `running`。
2. **无限重试**：`autoRetry=-1` 时每个叶子的 `retry()` 永远不 resolve，`await Promise.allSettled(targets.map(t => t.retry()))` 永远不结束 → 报告永远 `running`，按钮永远 loading。
3. **`cancel()` 只清定时器**：如果某个 attempt 正在执行（`fetch`/`GM_download`/aria2 RPC），取消不会中止它；该 attempt 失败后还会按策略重新排定时器（因为引擎不知道被取消）。
4. **计数语义未定义**：`total/succeeded/failed/skipped` 是“根任务数”还是“文件数”？资源任务内部失败 3 个文件时，根任务算 1 个 failed 还是 3 个？§10.10 #3 说“报告同时给任务数/文件数”，但 `BulkReport` 只有一个计数集。
5. **非可重试判定拿不到**：派生容器的 `state.error` 为空（错误在叶子），`retryFailed` 的 `error.retryable === false` 会永远不跳过。

**修正**：

```ts
export interface BulkCounts {
    total: number;
    retried: number;
    succeeded: number;
    failed: number;
    skipped: number;
    cancelled: number;
    pending: number;
}

export interface BulkRetryReport {
    status: 'running' | 'done' | 'cancelled';
    roots: BulkCounts;      // 根任务视角
    files: BulkCounts;      // 叶子文件视角（遍历子树的 error 叶子）
    startedAt: number;
    finishedAt: number | null;
}

export interface BulkRetryHandle {
    readonly report: Reactive<BulkRetryReport>;
    readonly done: Promise<BulkRetryReport>;
    cancel(): void;
}
```

语义建议：

- **一键重试 = 对每个失败叶子立即尝试一次**（重置 attempt），然后让引擎按 `autoRetry` 继续后台重试；`done` 在“所有目标的第一轮手动 attempt 都落终态”时 resolve，不等无限自动重试。报告 toast 写“已重试 X：成功 Y，仍失败 Z（将继续自动重试）”。这是唯一能在 `-1` 下给出确定反馈的语义。
- 若产品坚持“等策略跑完再汇总”，则必须把批量模式的最大尝试次数限制为有限值（例如 `min(autoRetry, 5)`），并在文案里说明。
- `cancel()`：`engine.cancelSubtree(target)` 清所有待触发定时器 + 中止正在执行的 attempt；被取消的叶子保留 `error`（可加 `TaskError.kind='aborted'` / `cancelled=true`），不要变成 `aborted` 状态（否则一键重试后任务跑到“已取消”tab，用户会困惑）。
- 计数：`files` 统计目标根下所有 `error` 叶子；`roots` 统计根。`skipped` 是“不可重试且未强制”的叶子；`failed` 是重试后仍 error 的叶子；`cancelled` 是被取消的叶子。重复点击返回同一个 handle。
- 根间并发默认独立设置（如 `retryConcurrency=3`），不要复用 `concurrent`（那是文件传输队列配置，语义不同）。
- `retryFailed` 用 `firstError`/`collectErrorLeaves` 递归判断 `retryable`，而不是只看根 `state.error`。

### 3.8 P1-4：错误分类的采集前提不存在

方案 §4.6 的映射表在“方向”上对，但当前代码拿不到它需要的字段：

**browser / `GM_download`**

- `vite-plugin-monkey` 的类型（`client.d.ts:311-331`）是：

  ```ts
  interface GmDownloadErrorEvent {
      error: 'not_enabled'|'not_whitelisted'|'not_permitted'|'not_supported'|'not_succeeded';
      details?: string;   // 字符串，不是 { status }
  }
  ```

  方案写的“`{error, details}`；`details.status` → 404/403”不成立，`details` 没有 `status`。

- 本项目的 `download()`（`network-utils.ts:113-138`）在 `onload(...args)` 里读 `args[0]?.status` 来判断 4xx，但 **reject 时没有把 status 传出去**（`reject()` 无参数），所以分类器拿不到。
- Violentmonkey 的 `onload` 参数只有 `loaded/mode/total`（代码注释也写了），没有 status；此时 404 可能被当成功。

**修正**：新增/扩展 transport error：

```ts
class TransportError extends Error {
    constructor(
        public kind: 'http' | 'network' | 'permission' | 'abort' | 'unknown',
        public status?: number,
        public retryAfterMs?: number,
        public cause?: unknown,
    ) { super(...); }
}
```

`download()` 改为：

```ts
onload(...args) {
    const status = args[0]?.status;
    if (typeof status === 'number' && status >= 400)
        reject(new TransportError('http', status));
    else resolve();
}
onerror(err) {
    reject(new TransportError('network', undefined, undefined, err));
}
```

`onerror.error === 'not_permitted'/'not_enabled'/'not_supported'` → `permission` / 不可重试；`not_succeeded` → 可重试。

**fsa**

- `streamDownloadToFileHandle` 对 `!response.ok` 抛的是普通 `Error`（`fsa/utils.ts:252-253`），需要改成 `TransportError('http', response.status, retryAfter)`。
- 关键：**catch 不能对所有错误都走 GM_xhr 兜底**。现在 `fsa/main.ts:219-263` 对任何 native fetch 错误都兜底；404 会走兜底，而 `request()`（`network-utils.ts:9-34`）的 `onload` 对 4xx 也 resolve，于是 404 错误页被写进文件并在 `fsa/main.ts:266-268` 标 `complete`。修正：
  - `!response.ok` 且 `status` 是 4xx（除 408/429）→ 直接抛 `TransportError`，不兜底；
  - 只有 `TypeError`（CORS/网络）才兜底；
  - 兜底路径也要检查 `GM_xhr` 的 `status`，非 2xx 抛 `TransportError`，不要把错误页写进文件。
- `ensurePermission` 返回 `false` 时当前直接继续（`fsa/main.ts:185-186`）；应抛 `TransportError('permission')`，否则后续 `NotAllowedError` 分类信息更差。

**aria2**

- 轮询只请求 `['status','totalLength','completedLength']`（`aria2/main.ts:254-258`）；必须在 error 时拿到 `errorCode`/`errorMessage`，把它们加入字段。
- 映射表需要按 aria2 官方错误码重写，方案里的 `13→fs`、`22→http(4xx)` 不准确：
  - 2 timeout、5 too slow、6 network、19 DNS → 可重试；
  - 3 resource not found、4 max file not found、24 auth、28 bad option → 不可重试；
  - 9 disk full、13 file already exists、15/16/17/18 文件系统 → `fs`（13 在 `allow-overwrite` 下可重试一次）；
  - 11 same file already downloading → 先 remove 旧 gid；
  - 22 HTTP response header bad → 可重试/未知；
  - 1 unknown → 可重试但低优先级。
- `addUri` 本身抛 RPC 错误时也要分类（连接断/secret 错）。
- `addUri` options 建议同时加 `max-tries: 1`（避免 aria2 内部 5 次重试与应用层重试叠加）、`allow-overwrite: true`、`auto-file-renaming: false`、`continue: true`。注意 `allow-overwrite` 会覆盖同名文件，需在 UI 文案/设置里说明。

**expand**

- `expand` 的错误来自 `apiRequest` → `isErrorResponse` → `throw new Error(data.error)`（`post-resource.ts:149-157`），没有 HTTP status；404 与 500 无法区分。
- 修正：给 `apiRequest` 增加一个保留 `status` 的返回/错误类型（见 §3.8 的 API 部分），或在 `expand` 抛错时附带 `HttpError`；否则“不可重试”只能靠字符串猜。
- 在拿到 status 之前，建议 **expand 错误默认 retryable=true**（网络抖动最常见），有限次数重试；用户可“强制重试”。

**API 错误缓存**

- `apiRequest` 在 `saveCache(request, JSON.stringify(response))` 之前没有检查 `isErrorResponse`（`api/main.ts:42-51`）；`{error:'Post not found.'}` 会被缓存 60 分钟。expand 失败重试会命中缓存，重试按钮看起来无效。
- 修正：`apiRequest` 在保存前检查 `isErrorResponse(response)`，命中则 `removeCache(request)`，不写缓存；或给缓存加“仅缓存成功响应”的标记。已有旧缓存需要版本化/清理。

### 3.9 P1-5：现有测试不会自动全绿

方案 P1 验收写“现有 227 行 `task.test.ts` 全绿”。按方案原样改，下面这些点会红或需要同步改：

1. 测试里的 `FakeFileTask` 等直接写 `this.progress.status`（`task.test.ts:27/28/33/36/43/55/60`）。如果容器/叶子 `progress` 变成只读 computed，这些写入会失败；按 §3.5 保留叶子可写 `state.progress` 才能不改测试。
2. `pause` 用例（`task.test.ts:191-196`）要求父任务立即 `paused`，而方案 `deriveStatus` 不看 `requested='pause'`（§3.6）。
3. `abort` 用例（`task.test.ts:144-158`）要求父 `aborted`；派生必须让 `intent='abort'` 优先于子状态。
4. `expand` 失败重试用例（`task.test.ts:160-183`）要求 retry 后 `complete`；派生必须在 retry 成功时清空 `phase='failed'`/`state.error`。

建议 P1 验收改为“更新后的测试矩阵全绿”，并把测试迁移算进工作量；不要把“原测试不动”当卖点。

### 3.10 P2：方案内部矛盾与文案

- §4.7 的 `STATUS_VIEW.init.color` 仍是 `'bg-grey-700'`，而 §11.4 自己说 Tailwind 默认色板是 `gray`，应改 `bg-gray-700`。`BaseTaskItem.vue:125` 现有 bug 会被原样搬进“唯一事实源”。
- `>2GB` 的优先级在 §10.2 说“应升到 P1”，在 §11.7 说 P1，但 §6 的 P6 才修；应前移到 P0/P1（一行改动）。
- 方案 §8 风险表说“现在‘部分取消’会整棵树 `aborted`”，与代码不符：单独 abort 一个子任务时，父 `run()` 只看自己的 `progress.status` 和子任务 `error`，父会 `complete`（`task.ts:153-158`），不是 `aborted`。这条风险描述应改为“改成派生后，部分取消的语义需要产品确认”。
- `B1` 的原因链（见 §2.2）需要改写，否则实施者会去修 `retry()` 的 `ongoing` 写入，而真正要修的是叶子的 `parent.finished++` 与容器的“只写父不写自己”。

---

## 4. 现有代码中会直接破坏重试正确性的缺陷（补充清单）

| # | 缺陷 | 证据 | 影响 | 修复 |
|---|---|---|---|---|
| D1 | FSA 把 HTTP 错误页当文件保存并标 complete | `fsa/utils.ts:250-253`；`fsa/main.ts:219-268`；`network-utils.ts:19-21/96-105` | 404/500 被显示“已完成”，文件内容是错误页；自动重试永远不会触发 | 4xx 不兜底；兜底检查 status；`streamDownloadToFileHandle` 抛 `HttpError` |
| D2 | aria2 `dir` 为空 + 文件名无分隔符时 `buildPath` 抛错 | `aria2/main.ts:240-242`；`aria2/utils.ts:10-20` | `run()` 已置 `ongoing`，异常未捕获；`gid` 为空，`abort()` 在 `aria2/main.ts:329` 直接返回 → 永久 ongoing | `dir` 为空时直接用 `target.path` 作为 `out`；`run()` try/catch；`abort` 先置 aborted 再处理 gid |
| D3 | API 错误响应被缓存 | `api/main.ts:42-51`；`api/cache.ts` `hasCache/getCache` | expand 失败重试命中缓存，重试无效 | 不缓存 `isErrorResponse`；旧缓存版本化 |
| D4 | 浏览器重试可能生成 `file (1).jpg` | `browser/main.ts:103-111` 只传 `{url,name,onprogress}`；`GM_download` 默认 `uniquify` | “重试成功”但磁盘多副本；与 B7 同类 | `conflictAction: 'overwrite'`（或按重试次数切换），并在设置/文案里说明覆盖风险 |
| D5 | aria2 `abort()` 在无 gid 时 no-op | `aria2/main.ts:323-343` | 移除/取消正在 `addUri` 的任务无效，下载继续 | 先置 `aborted`，再根据 gid 决定是否 `remove`；`run` 在 `addUri` 后检查 intent |
| D6 | `save` 分支不可取消 | `browser/main.ts:72-82`；`aria2/main.ts:213-224` | abort 后仍标 complete | 分支内检查 intent；`saveAs` 后按 intent 落 aborted |
| D7 | 移除任务后 run/自动重试继续 | `provider.ts:26-37`、`53-70`；`task.ts:138-144` | 已移除的任务仍下载/重试，占队列、写文件 | `disposed` 标记 + engine.cancelSubtree + await abort + run 每阶段检查 |
| D8 | `ensurePermission` 返回值被忽略 | `fsa/utils.ts:98-130`；`fsa/main.ts:185-186` | 无权限时继续写，抛原始 `NotAllowedError`；分类/提示不准确 | 检查布尔值，抛 `TransportError('permission')` |
| D9 | `runWithRetry` fire-and-forget，无 catch/成员检查 | `provider.ts:53-70`；各 provider `download()` | 极端情况下 unhandled rejection；移除后仍重试 | 由 `task.run()` 自处理异常；加 `.catch(logger)` |
| D10 | 进度事件无节流 | `browser/main.ts:106-110`；`fsa/main.ts:214-218/245-251` | 大文件高频更新 → 组件高频重渲染 | rAF/100ms 节流，结束时强制写最终值（P6 可选） |

D1/D2 我建议直接升到 P0/P1：它们会让“重试”在真实场景下完全失效或卡死，而两份报告都没提。

---

## 5. 细化后的目标设计（建议作为实施规格）

### 5.1 状态对象与任务类型

```ts
// domain/task-state.ts
export type TaskPhase = 'init' | 'expanding' | 'ready' | 'failed';
export type TaskIntent = 'none' | 'abort' | 'pause';

export interface TaskRuntimeState {
    name: string | null;
    phase: TaskPhase;          // 容器 expand 生命周期；叶子恒为 'ready'
    started: boolean;          // 是否进入过 run
    intent: TaskIntent;
    attempt: number;           // 含首次
    maxAttempts: number;       // 快照，用于 UI；-1 = 无限
    error: TaskError | null;   // 本任务自身错误（容器=expand；叶子=传输）
    retryAt: number | null;
    retrying: boolean;
}

export interface FileTaskState extends TaskRuntimeState {
    /** 叶子：完整 Progress（status 是唯一可写状态） */
    progress: Progress;
}

export type ResourceTaskState = TaskRuntimeState;
```

- `TaskLike` 增加 `state: TaskRuntimeState`、`status: Status`、`restart()`；`progress` 改为 `Readonly<Progress>`。
- 任务实例 `markRaw`；`tasks`/`subTasks` 可用 `shallowReactive([])` 再保险。
- `state.error.cause` 用 `markRaw` 包裹，避免把 DOMException/Response 深代理。
- 叶子 `progress` 保留可写（测试和 provider 都能继续用）；容器 `progress` 用一次性的 computed。
- `name` 同时提供 getter/setter，内部写 `state.name`。

### 5.2 派生矩阵

输入：`phase`、`started`、`intent`、`state.error`、子任务状态集合 `s`。

按顺序：

| 条件 | 结果 | 说明 |
|---|---|---|
| `intent === 'abort'` | `aborted` | 根级取消粘性，直到 restart |
| `phase === 'failed' 或 state.error` | `error` | 容器自身 expand 失败（新增，方案漏） |
| `phase === 'init'` | `init` | 初始 |
| `phase === 'expanding'` | `ongoing` | 或 `init`，产品决定；建议 ongoing |
| `!started` | `queue`（或 `init`） | 展开完成但未 run；**不能 complete**（方案漏） |
| `intent === 'pause' && !s.some(error)` | `paused` | 用户意图立即反馈（方案漏） |
| `s.some(active: init/queue/ongoing)` | `ongoing` | 有活动优先 |
| `s.some(error)` | `error` | 全部 settle 后才有 error |
| `s.some(paused)` | `paused` | 无活动 + 有暂停；比方案“some paused → ongoing”更准确（避免“1 个暂停 + 其余已完成”永远 ongoing） |
| 其余（含空子树、全 complete/aborted） | `complete` | 子级 aborted 只计数，不上卷 |

`finished = s.filter(complete).length`；`cancelled = s.filter(aborted).length`；`failed = s.filter(error).length`，用单独的 computed 暴露给 UI，不塞进 `Progress`。注意：因为 `aborted` 不上卷且不计入 `finished`，一个 `complete` 的容器可能出现 `finished < total`（例如 10 项里 1 项被单独取消）；UI 必须同时显示“已取消 N”，不能只靠百分比判断。

### 5.3 生命周期与命令契约

| 命令 | 叶子 | 容器 | 备注 |
|---|---|---|---|
| `run()` | attempt 循环执行一次传输 | 先 ensureExpanded（含 expand 重试），再并发 `run()` 子任务 | 单飞：重复调用返回同一 promise |
| `retry()` | 取消定时器、重置 attempt、立即 run | 只对 error 子任务递归 retry；展开失败则重新 expand | 不清空 complete 子任务；不再写 parent |
| `restart(deleteFiles)` | 取消定时器、abort、重置为 queue、run | 递归 reset 子树；expand 失败则清空子任务重展开 | 替代 UI 的 abort+run |
| `abort(deleteFiles)` | 取消退避、置 intent abort、abort provider、await settled | 递归子任务 + 取消子树定时器 | 对 init/expanding/paused/error 都生效 |
| `pause()/unpause()` | provider 实现 | 设/清 intent，转发子任务 | 不再直接写 progress.status |
| `removeTask()` | provider 层：disposed=true、cancelSubtree、await abort、splice | 同左 | 返回 Promise<boolean>，UI await |

`settled`（或 `_running`）必须覆盖所有返回路径：expand 失败、abort、同步异常、子任务 allSettled 异常；用 `try/finally` 保证 resolve。

### 5.4 重试策略与执行（关键边界）

```ts
// application/retry/policy.ts
export interface RetryPolicy {
    maxRetries(): number;          // 设置值：0 关闭，-1 无限
    baseDelayMs: number;           // 800
    maxDelayMs: number;            // 60_000
    factor: number;                // 2
    jitter: number;                // 0.2
    random(): number;
    isRetryable(error: TaskError): boolean;
    delayFor(attempt: number, error: TaskError | null): number;
}
```

- `attempt` 从 1 开始；`retriesUsed = attempt - 1`；`maxRetries >= 0 && retriesUsed >= maxRetries` 停止。
- `maxAttempts = maxRetries + 1` 只用于 UI 快照。
- `delayFor` 用 `attempt`（第几次失败）；429 的 `retryAfterMs` 优先；`jitter` 用注入的 `random`，便于测试。
- `autoRetry` 每次 `run` 读取，不用模块常量。

执行边界（再次强调）：

```ts
// 叶子
async run() {
    return engine.run(this, () => this.doRun());   // 只包裹一次传输
}

// 容器
async run() {
    await this.ensureExpanded();                   // engine 只包裹 expand
    if (this.state.phase !== 'ready') return;
    this.state.started = true;
    await Promise.all(this.subTasks.map(t =>
        ['complete','aborted'].includes(t.status) ? undefined : t.run()
    ));
}
```

- 容器 `run()` **不**调用 `engine.run` 包裹“全部子任务”；否则会重下兄弟任务。
- `ensureExpanded` 的 attempt 只统计 expand；成功后 `attempt` 不参与子任务。
- 退避等待用可取消的 `settle`：

```ts
await new Promise<void>(resolve => {
    const timer = setTimeout(resolve, delay);
    this.timers.set(task.id, timer);
    this.waiters.set(task.id, () => { clearTimeout(timer); resolve(); });
});
```

`abort`/`cancel` 唤醒 `waiters` 并清 timer。

- `cancel(taskId, {subtree:true})`：清定时器 + 唤醒等待；如果 attempt 正在执行，由 `task.abort()` 处理，不由 cancel 单独处理（或 cancel 内部调用 abort，二选一并写清）。
- 手动 `retryNow(task)`：取消该任务及子树定时器；递归把 error 叶子的 attempt 重置为 0；立即执行一轮；之后仍按策略自动重试。
- `autoRetry=-1` + abort：等待被唤醒，循环退出，不紧循环。
- 任务被移除：`cancelSubtree` + `disposed` 检查；`run` 在 expand 后、每个 attempt 前、退避后都检查 `disposed`/`intent`。

### 5.5 错误模型与采集点

```ts
export interface TaskError {
    kind: 'network'|'timeout'|'http'|'rate-limit'|'auth'|'not-found'
        | 'fs'|'permission'|'unsupported'|'aborted'|'unknown';
    retryable: boolean;
    httpStatus?: number;
    retryAfterMs?: number;   // 方案用了但没声明，必须补
    message: string;
    cause?: unknown;         // markRaw
    at: number;
}
```

采集点：

| 来源 | 现状 | 需要 |
|---|---|---|
| `GM_download` | `download()` 丢弃 onload status；onerror 仅 `{error,details:string}` | `TransportError`；onload status>=400 拒绝；onerror error code 分类 |
| FSA fetch | 普通 Error；`!ok` 兜底 | `TransportError(status, retryAfter)`；4xx 不兜底 |
| FSA GM_xhr 兜底 | 4xx 也 resolve | 检查 status；非 2xx 抛错 |
| aria2 | 只有 status/total/completed | 增加 errorCode/errorMessage 字段；RPC/addUri 异常分类 |
| expand/API | `Error(data.error)`，无 status；错误被缓存 | `HttpError`/`ApiError`；不缓存错误 |
| save | `saveAs` 少抛错 | try/catch；unknown/permission |

`classifyError` 作为纯函数（`application/retry/classify.ts`），输入 `unknown`，输出 `TaskError`；用表单测。

### 5.6 UI 层细化

**状态注册表**（修正 `bg-grey` 与 actions）：

```ts
export const STATUS_VIEW = {
    init:     { i18n:'init',     color:'bg-gray-700', bar:'indeterminate', tab:false, actions:['abort','remove'] },
    queue:    { i18n:'queue',    color:'bg-primary',  bar:'determinate',   tab:true,  actions:['abort','restart','remove'] },
    ongoing:  { i18n:'ongoing',  color:'bg-primary',  bar:'auto',          tab:true,  actions:['pause','abort','restart','remove'] },
    paused:   { i18n:'paused',   color:'bg-gray-400', bar:'determinate',   tab:true,  actions:['unpause','abort','restart','remove'] },
    complete: { i18n:'complete', color:'bg-green-600',bar:'determinate',   tab:true,  actions:['restart','remove'] },
    aborted:  { i18n:'aborted',  color:'bg-gray-400', bar:'determinate',   tab:true,  actions:['restart','remove'] },
    error:    { i18n:'error',    color:'bg-red-600',  bar:'determinate',   tab:true,  actions:['retry','restart','remove'] },
} as const satisfies Record<Status, StatusView>;
```

- `actions` 再按 `supports(task,'pause')`、`!isSubtask`、`firstError.retryable` 收窄；不可重试时 `retry` 变菜单项“强制重试”。
- `tab` 初始值：`ongoing`；`init` 不单列（保留状态）。
- `counts` 只统计根任务；错误 tab 红色 badge。
- `downloadState` 增加 `'error'`；`misc` 的 `MARKERS`/`MARKER_RE` 同步加 `[!]`。

**组合式函数**：

- `useTaskList(provider)`：一次遍历生成 `Record<Status, TaskLike[]>` + `counts`；app 与详情共用。
- `useTaskView(task)`：`percent`（`total > 0 ? ... : finished >= 0 ? 100 : 0`）、`caption`、`busy`、`retryLabel`（`重试 n/m`）、`errorText`（容器递归 `firstError`）。
- `useTaskActions(task)`：**按 taskId 的模块级 pending Map**（不是组件内 `ref`），`try/finally`；`remove` await provider；`restart` 调领域方法。这样主列表和详情窗共享单飞。
- 秒级倒计时：UI store 一个 `now` ref，只有存在 `retrying` 任务时每秒更新；不要每行 `setInterval`。

**列表/渲染**：

- 保留共享 `TabPanel`（settings 也在用），在面板内容外包 `v-if="store.tab === 'xxx'"`；不要直接改 `TabPanel.vue` 的 `hidden` 逻辑。
- 行上 `content-visibility: auto; contain-intrinsic-size: auto 64px;`；注意它只省绘制/布局，不省 DOM 创建。
- 共享一个 `ConfirmDialog` + 一个 `Menu` 放 `app.vue` 根部；行内只 `emit('action', {action, task, event})`。`ConfirmationOptions` 没有任意 `data` 字段，删除文件复选框状态要放在模块级 `pendingConfirm` ref 里，别塞进 `require()`。
- `AppTaskDetail` 不接收 `tasks` props、不做内部拷贝、不 deep watch；用 UI store 的 `detailStack: TaskLike[]`，渲染 `top.subTasks`；嵌套点击 `pushDetail`，面包屑 `popDetail`。`provider` 仍由 `AppTaskDetail` 自己 `provide` 给行组件。这样也不依赖 `rootTaskDetailInjectionKey` 的“自 provide”技巧。
- `markRaw(resource/target)`；任务实例 markRaw；不要 markRaw `state`/`progress`/`subTasks`。

**进度/文案**：

- 统一 `percent`：`total > 0 ? min(100, finished/total*100) : (finished >= 0 ? 100 : 0)`；不要把 `-1` 当 0。
- `FileTaskItem` 的位运算删掉；`toProgressString`/`stringifyBytes` 合并到 `useTaskView`。
- 资源行显示 `失败 N`（递归）与 `已取消 N`（直接/递归二选一，保持一致）；不要只显示 aborted。
- `error.message` 截断 + `title` tooltip；非可重试灰色 badge。

### 5.7 一键重试（最终建议）

- 领域 API：`provider.retryFailed(opts): BulkRetryHandle`、`provider.retryTask(taskId): Promise<void>`。
- 目标：根任务中 `status==='error'` 且子树至少有一个 `retryable` 的 error 叶子；`includeNonRetryable` 时不过滤。
- 最小根集合：因为 `tasks` 只有根，直接遍历根；如果未来详情窗支持“本子树重试”，再在子树内按“最小 error 根”收集。
- 每个目标调用 `retryNow`（重置子树 attempt + 取消定时器），第一轮 attempt 结束即更新报告；后台自动重试继续。
- 根间并发独立设置（默认 3）；叶子传输仍受 `Queue` 限制。
- `report` reactive + `done` promise；重复点击返回同一 handle。
- `cancel`：取消所有目标的待触发定时器 + 中止 in-flight；被取消叶子保留 error（`kind:'aborted'` 或 `cancelled`），报告 `cancelled`。
- UI：错误 tab 底部工具条 `失败 N` + `[一键重试]` + `[强制重试不可重试项]` + `[全部移除]`；运行中 `重试中 x/y` + `[取消]`；结束 toast 汇总；菜单命令 `kd-retry-failed`；`downloadState` 错误分支 `[!]`。
- 空/无失败：按钮隐藏；命令 toast “没有失败任务”。
- 方案说的“也作为脚本 API 导出”需要澄清：当前 `downloader/main.ts` 的 `export` 只是模块导出，不会挂到 `window`；如果要在控制台直接调用，需要显式挂到 `unsafeWindow`/`window`，否则只能通过菜单命令或内部模块调用。

### 5.8 测试矩阵（在方案 §7 基础上补）

- 派生：`phase=failed` → error；`ready+!started` → queue/init（不是 complete）；空子树 + started → complete；`intent=pause` + 子任务 queue → paused；`some paused + 其余 complete` → paused（不是 ongoing）；`some paused + error` → error；`aborted` 子任务只计数。
- 生命周期：`run()` 单飞；abort 在 init/expanding/backoff/in-flight 四种时机；remove 在 expanding/backoff；restart 从 error/aborted/complete；`runPromise` 所有路径 resolve；leaf run 同步抛错/异步 reject 都落 error。
- 重试：`autoRetry=3` 实际 4 次尝试（若保留“重试次数”语义）；`0` 只 1 次；`-1` 无限 + abort 退出；退避单调、jitter 上下界、`Retry-After`；设置运行中修改生效；不可重试不排定时器；根级重试不重下 complete 兄弟。
- 错误：GM_download onload 404（Tampermonkey）；Violentmonkey 无 status 的降级；FSA 404 不兜底；FSA 兜底 500 抛错；aria2 errorCode 3/6/13/19/22/24；expand 500/404；API 错误不缓存。
- 一键重试：20 个失败根、嵌套失败、混合不可重试、重复点击、`-1` + cancel、移除中途、报告计数（roots/files）、toast。
- UI/manual：7 状态按钮/文案不变；语言切换；1000 行 tab 切换；详情嵌套/返回；共享确认框的删除文件勾选。

---

## 6. 修订后的迁移路线

| 阶段 | 内容 | 相对原文 | 验收 |
|---|---|---|---|
| P0 | 回归测试 + 一行修复（>2GB、`bg-gray-700`、`download()` 保留 status 的测试桩） | 原文 P0 + P6 的前移 | 失败用例先红后绿 |
| P1 | `state`/派生聚合/`markRaw`/名 setter/`phase+started+failed`/`intent`/`runPromise`/`abort` 全状态/`restart`/`remove` | 原文 P1 修订 | 探针 1/2 绿；offline 用例；现有测试迁移后全绿 |
| P2 | 错误采集链路：`HttpError`/`TransportError`、`download()`、FSA 404、aria2 字段、API 错误不缓存 | 原文 P2 拆出 | 失败原因可见；不可重试不重试 |
| P3 | `RetryPolicy`/attempt 循环/退避/取消/单飞/`autoRetry` 语义；三 provider `doRun` | 原文 P3 | fake timers；`-1`+abort；根级不重下兄弟 |
| P4 | 一键重试 `BulkRetryHandle` + 工具条 + 计数 + 菜单 + toast | 原文 P4 | 20 个失败根报告准确；重复点击/取消 |
| P5 | 状态注册表 + `useTaskView/useTaskActions/useTaskList` + tab v-if + 共享 overlay + UI store | 原文 P3/P5 | 新增状态只改 1 文件；7 状态回归 |
| P6 | 详情复用/stack + markRaw + 进度节流 + 空状态 + 小修 | 原文 P5/P6 | 1000 任务切 tab；详情无泄漏 |

顺序理由：P1 修“状态可信”，P2 修“错误可分类”，P3 才谈“策略”，P4 才谈“批量”；P5/P6 可以在 P1 后并行（UI 只依赖 `progress.status` 这个稳定接口），但不要先做 UI 再做状态。

---

## 7. 风险与决策点

### 7.1 修正后的风险

- **`markRaw` 与 `shallowReactive` 的选择**：markRaw 后任务实例不再被代理，所有响应式必须来自 `state`/`progress`/`subTasks`；漏一个字段就会“看起来不更新”。用测试矩阵锁住 `name/status/total/finished/error/attempt/retrying` 的响应性。
- **`progress` 只读化**：容器只读后，任何遗漏的写入会从“静默无效”变成类型错误；这是好事，但要一次性清完 `task.ts` 与三个 provider 的写入点。
- **`autoRetry` 语义**：保留“重试次数”最稳；若改成“尝试次数”，必须在三语文案和发布说明里写清。
- **部分暂停/部分取消**：`paused/complete/aborted` 的混合状态永远会有产品争议；建议只加 badge，不新增 `Status`（新增会撞 A8 的 6 处映射）。
- **批量重试无限策略**：如果坚持“等策略结束”，`-1` 会让报告永不结束；建议“第一轮立即尝试 + 后台自动重试”，并在 UI 文案里说清。
- **aria2 幂等参数**：`allow-overwrite` 会覆盖同名文件；如果用户手动放了同名文件，重试会覆盖。需要在设置/确认文案里提示，或只在 `attempt > 1` 时启用。
- **API 缓存版本**：修了“不缓存错误”后，旧的错误缓存还在；需要 bump cache key/version 或提示用户清理。

### 7.2 需要你拍板的点

1. `autoRetry` 是“重试次数”还是“总尝试次数”？（推荐前者）
2. 容器 `progress` 继续按“直接子任务数”还是改成“后代文件数加权”？（建议本次保持直接子任务，避免 UI 语义大改）
3. “部分取消”的容器显示 `complete + 已取消 N` 还是新增 `partial`？（建议前者，不加 Status）
4. 一键重试是“第一轮立即尝试 + 后台继续”还是“等策略结束”？（建议前者；后者在 `-1` 下不可用）
5. `init` tab 是否隐藏？默认 tab 是否 `ongoing`？（建议隐藏 init、默认 ongoing，并加“全部”可选）
6. 是否接受本次同时改三个 provider 的 `run/doRun`，还是先 browser+fsa、aria2 放 P2/P3？（建议一起改，但把 aria2 的 RPC 错误单独测试）

---

## 8. 最终意见

1. **采纳方案的方向**：派生聚合、状态机、错误分类、重试引擎、状态注册表、UI store、详情复用，这些都是这个仓库应该走的路；它比“在 UI 里加一键重试”高一个层次。
2. **不要按原文直接写代码**：先修 §3.1–§3.4 四个硬伤，再补 §3.5–§3.8 四个前提；否则大概率出现“派生状态把展开失败显示成完成”“Phase/Computed ref 通过 Proxy 变 undefined”“根级重试重下全部文件”“重试次数少一次”这些返工。
3. **实施顺序**：P0 测试 → P1 状态/生命周期（可先做 2–3 天止血版）→ P2 错误采集 → P3 引擎 → P4 批量 → P5/P6 UI/渲染。UI 重构不要先于状态修复。
4. **方案对另一份报告的评审基本可信**，但 B1 的原因链和 §8 “部分取消会整棵树 aborted”需要改；这两处会误导实施者。
5. **我的建议**：把这份评审的 §3/§5 合并回原方案（或作为附录），再按 §6 的 P0–P6 执行；如果只想先解决用户最痛的“失败任务显示完成/一直下载中/不能一键重试”，先做 P1 的聚合+生命周期止血版，再做 P3/P4。

---

**附：本次评审未修改任何源码或原方案文档。** 如果你希望，我可以下一步：

- 把上述修订合并进 `UI_RETRY_ARCHITECTURE_PROPOSAL.md`（保留原文并标注修订）；
- 或直接按 P0/P1 开一个分支实现止血版 + 回归测试。
