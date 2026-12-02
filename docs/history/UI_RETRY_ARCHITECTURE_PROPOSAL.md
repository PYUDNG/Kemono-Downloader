# UI–数据响应式架构 与 重试逻辑 改进方案

> 本文第一部分（§1–§9）是在**未阅读** `DOWNLOADER_STATE_AND_RETRY_ANALYSIS.md` 之前独立完成的调研与设计；
> 第二部分（§10）是在完成第一部分之后阅读该报告所写的对照意见。

---

## 1. 调研方法与结论摘要

| 手段 | 内容 |
| --- | --- |
| 静态阅读 | `downloader` 模块全部源码（任务模型、3 个 provider、GUI 组件、设置注册）、`Queue`、`api/cache`、`ui-utils` 的 Shadow App 工厂 |
| 行为验证 | 用 vitest 写了 4 个临时探针用例驱动真实 `BaseResourceTask` / `BaseFileTask` / `runWithRetry`（见附录 A），跑完后已删除 |
| 响应式验证 | 用 `vue` + `effect` 直接验证「裸类实例属性写入不触发更新」这一推断 |

探针实测结果（默认 `autoRetry = 3`）：

1. **重试失败反而"变成功"**：2 个文件、其中 1 个永远失败；首次 `run()` 后 `error`（`finished=1/2`），调用一次 `retry()` 后父任务变成 `{status:'complete', finished:2/2}`，但子任务列表里仍有一个 `error`。
2. **`restart`（abort + run）对 `error` 状态的资源任务完全无效**：状态保持 `error`，子任务 `attempts` 仍为 1。
3. **自动重试只重试 1 次就退出**：叶子 `attempts = 2`，根任务被标成 `complete`；配置里的 3 次形同虚设。
4. **自动重试没有任何退避**：展开连续失败 3 次后成功，4 次"网络请求"总耗时 5 ms。

结论：现在的重试不是"策略不够好"，而是**状态聚合本身就不可信**——`progress` 由子任务用 `parent.progress.finished++` 这种"远程改父级计数器"的方式维护，一旦有重试/失败/取消的组合，计数就与真实状态脱钩；UI 的每个视图又都直接从这套计数和 `status` 派生，于是"数据错 → UI 错"被完整放大。**先修数据模型，再谈重试策略和 UI 重构**，是这个项目当前的正确顺序。

---

## 2. 现状架构（阅读结论）

```
站点 adapter (expand)
   │ 产出 Resource{files[],children[],meta}
   ▼
BaseResourceTask (容器，递归) ── subTasks ──► BaseFileTask (叶子，3 个 provider 实现)
   │  reactive progress{status,total,finished}        │ reactive progress
   │  reactive subTasks[]                              │ run() 内部 catch → status='error'
   │  run(): Promise.allSettled(subTasks)              │ retry() 内部 abort+run，并给 parent.finished++
   │  完成后一次性按"是否有 error 子任务"定性
   ▼
provider.tasks: reactive<BaseResourceTask[]>
   ▼
app.vue：7 个 computed 过滤器（init/queue/ongoing/paused/complete/aborted/error）
   ▼
TabLayout(7 个 TabPanel 全部挂载，仅 CSS hidden)
   ▼
TaskItem → FileTaskItem / ResourceTaskItem → BaseTaskItem
   （每行自带一个 ConfirmDialog + 一个 Menu；操作按钮由 4 个 isStatus() 计算属性控制显隐；
     状态→颜色/进度条模式是两份手写 Record；百分比/字节格式化在 3 个组件里各写一遍）
```

几个容易被忽略的耦合点：

- **UI 状态寄居在组件里**：`visible` / `tab` 是 `app.vue` 的 `ref`，通过 `createShadowApp` 的 `root = reactive(Object.assign({}, expose))`（`ui-utils.ts:216`）这种"魔法解包"暴露给模块层，`main.ts` 里直接 `root.tab = status`。
- **详情弹窗每个都新建一个 Vue 应用**：`ResourceTaskItem.vue:116-140` 每次点击都 `createShadowApp(AppTaskDetail)`（新 shadow root + 重新注入全部样式 + 新 PrimeVue 实例），关闭时 unmount。而 `main.ts:201-219` 已经创建了一个常驻详情窗口并 `provide(rootTaskDetailInjectionKey)`——**这个注入从未被任何组件使用**。
- **任务对象是"半响应式"的**：`tasks` 是 `reactive([])`，任务实例是普通类实例；经数组访问拿到的是 Proxy，但类内部方法里的 `this` 始终是**裸实例**。实测（附录 B）：写裸实例字段不触发更新，只有写 `progress`（`reactive`）才触发。`task.name` 能在展开后出现在 UI 上，纯粹是因为同一次渲染还读了 `progress.total`，被"顺带"刷新了。

---

## 3. 问题清单

### 3.1 状态模型与聚合（最高优先级）

| # | 问题 | 位置 | 后果 |
| --- | --- | --- | --- |
| A1 | 父任务计数由子任务远程 `++` | `types/base/task.ts:229-234`；三个 provider 的 `retry()` 末尾 | 重试失败也 +1；重复 +1；完成数与真实完成数脱钩（探针 1） |
| A2 | 父任务状态只在 `run()` 末尾算一次；`retry()` 后不再重算 | `task.ts:145-158`、`task.ts:208-235` | 重试失败后父任务停在 `ongoing`（僵尸）或被误标 `complete`（探针 1/3） |
| A3 | `retry()` 中 `failed.length === 0` 被当作"展开失败"处理，直接清空子任务重新展开 | `task.ts:213-222` | 若子树因计数错乱而"看起来无失败"，会把已完成的任务全部清空重下 |
| A4 | `run()` 的状态守卫含 `error`，`abort()` 只处理 `queue/ongoing` | `task.ts:132`、`task.ts:193` | `restart` 对 error 任务整体 no-op（探针 2）；`paused` / `init` 任务无法被 abort，`removeTask` 只从数组删掉、后台仍在跑（aria2 尤其明显） |
| A5 | 无错误对象：`catch` 里只 `console.error` / `logger` | `task.ts:107-111`；各 provider `catch` | UI 无法显示失败原因；重试策略无从分类 |
| A6 | 无尝试次数/下一次重试时间 | 全模型缺失 | UI 无法表达"重试中 2/3"，也无法做退避 |
| A7 | `Progress` 语义重载：叶子是字节，容器是"子任务个数"，`-1` 表示未知 | `types/model.ts:36-55` | 派生百分比要靠启发式；容器里嵌套资源只算 1，同一棵树里进度粒度不一致 |
| A8 | 状态字符串散落在 6 处 switch/Record（颜色、进度条模式、i18n、tab、`downloadState`、`ARIA2_STATUS_MAP`） | 见 3.3 | 加一个状态要改 6 个文件，且极易漏 |

### 3.2 重试逻辑

| # | 问题 | 位置 | 后果 |
| --- | --- | --- | --- |
| B1 | 自动重试循环只认 `status === 'error'`，而 `retry()` 一进来就把状态改成 `ongoing` | `provider.ts:53-70` + `task.ts:225` | 实际只重试 1 次（探针 3） |
| B2 | 重试之间零延迟；`autoRetry < 0` 时是紧循环 | `provider.ts:62-69` | 网络抖动时形成请求风暴；无限重试配置下会持续冲击 API（探针 4：4 次尝试 5 ms） |
| B3 | 不区分可重试/不可重试 | 全部 | 404/403/权限错误也会被重试，永远不会成功 |
| B4 | 手动重试与自动重试没有互斥/单飞 | `FileTaskItem.vue:109-113`、`ResourceTaskItem.vue:105-109`、`provider.ts:53` | 连点两次重试可能并发 `run()` 两次（GM_download 双下载、FSA 双写文件） |
| B5 | 重试语义只有"失败部分"，没有"重置并重来"；`restart` 又把逻辑写在 UI 里且对资源任务失效 | `task.ts:132`、各 `FileTaskItem.restart` | 用户遇到坏状态只能"移除任务再重新点下载" |
| B6 | `retry()` 不重置 `attempt`、不清理上一次 run 的残留（`runPromise`、aria2 gid、AbortController） | 各 provider | 可能拿到旧 gid、重复轮询、abort 信号串场 |
| B7 | aria2 重试用同一个 `out` 路径但没有 `allow-overwrite` / `continue` / `auto-file-renaming=false` | `aria2/main.ts:243-247` | 重试会生成 `file.1.jpg` 之类的副本，或续传行为不可预期 |
| B8 | `aria2` 未连接时 `run()` 直接 `return`，状态停在 `queue` | `aria2/main.ts:226-229` | 任务永远卡在"排队中"，且没有错误提示 |
| B9 | 没有"一键重试"，也没有任何批量控制入口（底部栏是 TODO） | `app.vue:157`、`TODO.md:131-138` | 只能逐条点；错误多时体验极差 |

### 3.3 UI–数据绑定 / 渲染

| # | 问题 | 位置 | 后果 |
| --- | --- | --- | --- |
| C1 | 每个组件各自 `provider.tasks.filter(...)` | `app.vue:45-73` | 同一套过滤器被复制；任何状态变化会重算 7 个数组；无法在别处复用（详情窗口另写一套） |
| C2 | 7 个 TabPanel 全部渲染，只用 `hidden` 隐藏 | `TabLayout/TabPanel.vue:24` | 任务多时 DOM 节点数量 = 全部任务 × 行内控件 |
| C3 | 每行一个 `ConfirmDialog` + 一个 `Menu`（还各自 `uuid()`） | `BaseTaskItem.vue:378-394`、`505-516` | 节点数翻倍；确认弹窗分组按行生成 |
| C4 | 操作逻辑（abort/remove/restart/pause/unpause/retry + loading）在 File/Resource 两个组件里整段复制 | `FileTaskItem.vue:52-113`、`ResourceTaskItem.vue:48-109` | 行为漂移：`restart` 在两者中都不检查状态，且都依赖模型侧 `run()` 的隐式守卫 |
| C5 | 状态→视觉是两份手写 Record；文案是 `$common + '.' + status` 字符串拼接 | `BaseTaskItem.vue:123-147`、`426`、`455` | 加状态/改文案容易漏；类型上不校验 key |
| C6 | 百分比与字节格式化重复实现，且用了 `(finished \| (total - 1)) > 0` 位运算判断 | `FileTaskItem.vue:146` | 位运算会把操作数截断为 int32，进度数值较大/为浮点时不严谨 |
| C7 | 详情弹窗每次新建 Vue 应用；且用 `watch(subTasks, {deep:true})` 同步 | `ResourceTaskItem.vue:116-140` | 每次打开都要重建样式与插件；deep watch 遍历整棵任务树；`handleClose` 未触发时 watcher 泄漏 |
| C8 | 裸类实例 + 裸写字段（见 §2） | 全模型 | 只有"恰好同一次渲染读了 reactive 字段"时 UI 才会更新；新增字段极易踩坑 |
| C9 | `resource` / `target`（含 `resource.source` 里的原始 API 数据）都挂在任务对象上，经 `reactive` 深度代理 | `task.ts:57`、`283` | 大树上的深代理开销；大部分字段 UI 只读一次 |
| C10 | 进度事件直接写 reactive | 各 provider `onprogress` | 高频回调 → 高频组件更新；无节流/合帧 |
| C11 | 空列表、列表计数、批量操作都没有 | `app.vue` 全部 TabPanel | 空 tab 一片空白；不知道每个 tab 有多少条；没法一键处理 |

---

## 4. 目标架构

### 4.1 分层

```
┌─────────────────────────────────────────────────────────────┐
│ view         STATUS_VIEW 注册表 / useTaskView / useTaskActions│
│              TaskList(虚拟化) · TaskRow · 共享 Menu/Confirm     │
│              下载器 UI Store（visible/tab/detailStack/bulk）    │
├─────────────────────────────────────────────────────────────┤
│ application  DownloadProvider（tasks、download、retryFailed…） │
│              RetryEngine（策略/退避/单飞/批量）                 │
├─────────────────────────────────────────────────────────────┤
│ domain       TaskState(reactive 唯一可写) · TaskMachine        │
│              TaskAggregator(父状态派生) · TaskError 分类        │
└─────────────────────────────────────────────────────────────┘
```

三条硬规则：

1. **只有一个可写状态对象**（`state`），其余全部是 `computed` 派生。
2. **父子之间不再互相写**：父的 `status/finished/total` 由子任务派生；子任务失败只改自己。
3. **UI 只读、只发意图**（`retry()` / `restart()` / `retryAll()`），不再自己拼状态机。

### 4.2 状态对象

```ts
// domain/task-state.ts
export interface TaskState {
    name: string | null;
    status: Status;             // 合法转移由 TaskMachine 约束
    /** 叶子：字节；容器：子任务计数（保持现有 UI 语义） */
    progress: { total: number; finished: number };
    /** 已尝试次数（含首次），用于 UI 展示与退避计算 */
    attempt: number;
    /** 本次失败后允许的最大尝试次数快照（-1 = 无限） */
    maxAttempts: number;
    /** 最近一次失败；成功后清空 */
    error: TaskError | null;
    /** 计划中的下一次自动重试时间戳；null = 无计划 */
    retryAt: number | null;
    /** 正在执行"重试"这一动作（用于按钮 loading / 行内文案） */
    retrying: boolean;
    /** 用户意图位：根级取消/暂停；容器粘性状态的唯一来源（见 §4.3） */
    requested: 'none' | 'abort' | 'pause';
}

export interface TaskError {
    kind: 'network' | 'timeout' | 'http' | 'rate-limit' | 'auth' | 'not-found'
        | 'fs' | 'permission' | 'unsupported' | 'aborted' | 'unknown';
    retryable: boolean;
    httpStatus?: number;
    /** 面向用户的简短原因（i18n 未命中时回退到 message） */
    message: string;
    /** 原始错误，仅日志/调试用 */
    cause?: unknown;
    at: number;
}
```

任务类改成「不可变身份 + 响应式状态」：

```ts
export abstract class BaseTask {
    readonly id = uuid();
    readonly state: TaskState = reactive({ /* ... */ });   // 稳定引用，裸 this / Proxy 都写得到同一个对象

    // 兼容现有 UI 的只读视图（避免一次性重写全部模板）
    // 叶子直接返回 state.progress；容器覆写为派生值，见 §4.3
    get progress(): Readonly<Progress> { return this.state.progress; }
    get name() { return this.state.name; }

    protected transition(to: Status): void { TaskMachine.assert(this.state.status, to); this.state.status = to; }
}
```

> 关键点：`state` 是构造时就 `reactive()` 的对象，**不管 `this` 是裸实例还是 Proxy，`this.state` 都是同一个响应式代理**，从根上消除 §2 的"半响应式"陷阱。`markRaw(resource)` / `markRaw(target)` 避免对原始 API 数据做深代理。

### 4.3 派生聚合（替换 `finished++`）

```ts
// domain/aggregate.ts
export function deriveStatus(
    subTasks: readonly TaskLike[],
    phase: 'init' | 'expanding' | 'ready',
    requested: 'none' | 'abort' | 'pause',
): Status {
    if (phase === 'init') return 'init';
    if (phase === 'expanding') return 'ongoing';
    if (requested === 'abort') return 'aborted';            // 根级取消：粘性，直到 restart

    const s = subTasks.map(t => t.progress.status);
    if (s.some(x => x === 'ongoing' || x === 'queue' || x === 'init')) return 'ongoing';
    if (s.some(x => x === 'error')) return 'error';
    if (s.length > 0 && s.every(x => x === 'paused')) return 'paused';
    if (s.some(x => x === 'paused')) return 'ongoing';       // 部分暂停 ≠ 全部暂停
    return 'complete';                                       // 子级 aborted 只计数，不上卷
}

export function deriveProgress(subTasks: readonly TaskLike[], status: Status): Progress {
    const ready = status !== 'init';
    return {
        status,
        total: ready ? subTasks.length : -1,
        finished: ready ? subTasks.filter(t => t.progress.status === 'complete').length : -1,
    };
}

export class BaseResourceTask {
    private readonly phase = ref<'init' | 'expanding' | 'ready'>('init');
    private get _progress() {
        return computed(() => deriveProgress(this.subTasks, deriveStatus(this.subTasks, this.phase.value, this.state.requested)));
    }
    get progress(): Readonly<Progress> { return this._progress.value; }   // 只读
}
```

> 本段规则已在阅读既有报告后按 §10.4 修订：子级 `aborted` 不上卷（只计数）；新增显式 `phase` 以区分"展开中"与"0 子任务已完成"；`paused` 仅当全部子任务暂停时才算。修订记录见 §11.1。

这样：

- 重试失败 → 子任务仍 `error` → 父任务自动还是 `error`，不会再"变成功"；
- 重试成功 → 子任务 `complete` → 父任务自动 `complete`；
- 取消、暂停、部分失败都不需要手写补偿逻辑；
- A1/A2/A3 由架构保证消失，而**不是**靠加判断修补。

需要显式保留的"用户意图状态"只有两个：`aborting`（用户点了取消，防止子任务把父任务又算成 complete）和 `paused` 的瞬间反馈。建议用 `state.requested: 'none' | 'abort' | 'pause'` 这一个字段表达，而不是塞进 `Status`。

### 4.4 状态机

```
         ┌────────► aborted ◄────────┐
         │             ▲             │
init ──► queue ──► ongoing ──► complete│
                      │  ▲             │
               error ◄┘  └── retrying ──┘（retrying 为派生/瞬时标记，非 Status）
                      │
                   queue（restart/retry）
```

约束（`TaskMachine.assert` 用表驱动，非法转移直接断言/日志）：

- `abort` 可从 `init|queue|ongoing|paused|error` 进入 `aborted`（修 A4）；
- `restart` = `reset()` + `queue`（修 B5；`reset()` 递归把后代重置为 `queue`、清空 `error/attempt/progress`）；
- `pause/unpause` 只允许 `ongoing ↔ paused`；
- `complete` 是终态，除 `restart` 外不可离开。

### 4.5 重试引擎

```ts
// application/retry/policy.ts
export interface RetryPolicy {
    maxAttempts: number;                       // -1 = 无限（仍需可暂停/可取消）
    baseDelayMs: number;                       // 默认 800
    maxDelayMs: number;                        // 默认 60_000
    factor: number;                            // 默认 2
    jitter: number;                            // 默认 0.2
    isRetryable(error: TaskError): boolean;
    delayFor(attempt: number, error: TaskError | null): number;   // 可读 Retry-After
}

export const defaultPolicy: RetryPolicy = {
    maxAttempts: autoRetry,
    baseDelayMs: 800, maxDelayMs: 60_000, factor: 2, jitter: 0.2,
    isRetryable: e => e.retryable,
    delayFor(attempt, error) {
        if (error?.httpStatus === 429 && error.retryAfterMs) return error.retryAfterMs;
        const exp = Math.min(this.maxDelayMs, this.baseDelayMs * this.factor ** Math.max(0, attempt - 1));
        const jitter = 1 + (Math.random() * 2 - 1) * this.jitter;
        return Math.round(exp * jitter);
    },
};
```

```ts
// application/retry/engine.ts
export class RetryEngine {
    /** taskId -> 待触发的退避定时器（可取消） */
    private readonly scheduled = new Map<string, number>();
    /** taskId -> 正在执行的 retry Promise（单飞） */
    private readonly inflight = new Map<string, Promise<void>>();

    /** 叶子/资源统一入口：执行一次 → 失败则按策略安排下一次 */
    async run(task: TaskLike): Promise<void> { /* ... */ }

    /** 手动重试：取消待触发定时器 → 重置 attempt → 立即执行（并单飞去重） */
    async retryNow(task: TaskLike): Promise<void> { /* ... */ }

    /** 一键重试：只取"最小的含错误子树根"，避免重复重试 */
    async retryAll(tasks: readonly TaskLike[], opts?: { concurrency?: number }): Promise<BulkReport> { /* ... */ }

    cancel(taskId: string): void;      // abort / remove 时调用
    cancelAll(): void;                 // 切换 provider / 页面卸载时调用
}
```

时序（关键：**等待期间必须可取消**）：

```
run(task)
  ├─ attempt = state.attempt + 1
  ├─ await task.execute()                         // provider 只做"一次传输"
  ├─ 成功：清 error/retryAt → complete（容器由派生自动完成）
  └─ 失败：state.error = classify(err)
        ├─ !policy.isRetryable → 停在 error（UI 显示"不可重试"）
        ├─ attempt >= maxAttempts → 停在 error（UI 显示"已达上限"）
        └─ delay = policy.delayFor(attempt, error)
              state.retryAt = now + delay; state.retrying = true
              timer = setTimeout(() => { scheduled.delete(id); run(task) }, delay)
              （abort/remove/restart 时 clearTimeout + state.retryAt = null）
```

`provider.ts` 的 `runWithRetry` 保留名字但退化为：

```ts
protected async runWithRetry(task: BaseResourceTask) {
    await task.init;
    await this.retryEngine.run(task);     // 首次执行 + 自动重试全部交给引擎
}
```

### 4.6 错误分类（provider 唯一需要新增的能力）

把"一次传输"包成 template method，叶子只实现 `doRun()`，异常统一上抛给基类：

```ts
abstract class BaseFileTask {
    async run(): Promise<void> {
        this.transition('ongoing');
        try { await this.doRun(); this.transition('complete'); }
        catch (err) { this.fail(classifyError(err)); }       // 不再各自 catch+console.log
    }
    protected abstract doRun(): Promise<void>;
}
```

| provider | 映射 |
| --- | --- |
| browser | `GM_download.onerror` 的 `{error, details}`；`details.status` → 404/403；`error === 'not_permitted'` → `permission`（不可重试） |
| fsa | `DOMException.name`：`NotAllowedError`/`SecurityError` → `permission`（提示用户重新授权，**不重试**）；`QuotaExceededError` → `fs`（可重试但退避要长）；`AbortError` → `aborted`（不重试） |
| aria2 | `aria2.tellStatus.errorCode`：`3`→not-found、`19`/`6`→network、`13`→fs、`22`→http(4xx)、`24`→auth；配合 `errorMessage` |

`aria2` 还建议在 `addUri` 的 options 里加 `allow-overwrite: true`、`auto-file-renaming: false`、`continue: true`，让"重试"真正是幂等的覆盖/续传（修 B7）。

### 4.7 UI 层

**状态注册表**（唯一事实源，替代 C5/A8）：

```ts
// gui/status-view.ts
export const STATUS_VIEW = {
    init:     { i18n: 'init',     color: 'bg-grey-700', bar: 'indeterminate', tabOrder: 0, tab: true, actions: ['restart', 'remove'] },
    queue:    { i18n: 'queue',    color: 'bg-primary',  bar: 'determinate',   tabOrder: 1, tab: true, actions: ['abort', 'restart', 'remove'] },
    ongoing:  { i18n: 'ongoing',  color: 'bg-primary',  bar: 'auto',          tabOrder: 2, tab: true, actions: ['pause', 'abort', 'restart', 'remove'] },
    paused:   { i18n: 'paused',   color: 'bg-gray-400', bar: 'determinate',   tabOrder: 3, tab: true, actions: ['unpause', 'abort', 'restart', 'remove'] },
    complete: { i18n: 'complete', color: 'bg-green-600',bar: 'determinate',   tabOrder: 4, tab: true, actions: ['restart', 'remove'] },
    aborted:  { i18n: 'aborted',  color: 'bg-gray-400', bar: 'determinate',   tabOrder: 5, tab: true, actions: ['restart', 'remove'] },
    error:    { i18n: 'error',    color: 'bg-red-600',  bar: 'determinate',   tabOrder: 6, tab: true, actions: ['retry', 'restart', 'remove'] },
} as const satisfies Record<Status, StatusView>;
```

- `app.vue` 的 tab 列表、颜色、进度条模式、按钮组、i18n key 全部由这一个表生成；
- `actions` 再叠加 `provider.features` 与 `task.type` 收窄（如 `pause` 需要 `features.includes('pause')`）；
- 新增 `retrying` 不需要新 `Status`：用 `state.retrying` 叠加显示"重试中 2/3 · 12s 后重试"。

**组合式函数**（消 C4/C6）：

```ts
// gui/composables/useTaskView.ts
export function useTaskView(task: TaskLike) {
    const percent = computed(() => /* 统一：total>0 ? min(100, finished/total*100) : 0 */);
    const caption = computed(() => task.type === 'file' ? fileCaption(task) : resourceCaption(task));
    const busy = computed(() => task.state.retrying);
    return { percent, caption, busy };
}

// gui/composables/useTaskActions.ts
export function useTaskActions(task: TaskLike) {
    const pending = ref(false);
    const exec = (fn: () => Promise<unknown>) => {
        if (pending.value) return;                  // 单飞（修 B4 的 UI 侧）
        pending.value = true;
        return Promise.resolve(fn()).finally(() => pending.value = false);
    };
    return {
        pending,
        retry:   () => exec(() => task.retry()),
        restart: () => exec(() => task.restart()),
        abort:   (del: boolean) => exec(() => task.abort(del)),
        remove:  (del: boolean) => exec(() => provider.removeTask(task.id, del)),
        pause:   () => exec(() => task.pause()),
        unpause: () => exec(() => task.unpause()),
    };
}
```

**列表**（消 C1/C2/C3）：

- `useTaskList(provider)`：一次创建 `Record<Status, ComputedRef<TaskLike[]>>` + `counts`，app.vue 与详情窗口共用；不再各自 filter。
- `TaskPanel` 改为**只挂载当前 tab**（`v-if`），行上再加 `content-visibility: auto; contain-intrinsic-size: auto 64px;`（零依赖的"便宜虚拟化"），任务数过千再引入窗口化。
- 共享一个 `ConfirmDialog` + 一个 `Menu`，放在 `app.vue` 根部；行内只 emit `{action, task, event}`。`ConfirmService` 负责"询问文本 + 删除文件复选框 + 执行回调"，每行不再持有弹窗。
- 空状态：每个 tab 一段占位文案；tab 标题带计数徽标（错误 tab 红色徽标）。

**详情窗口**（消 C7）：直接用 `main.ts` 已经建好的常驻实例（`rootTaskDetailInjectionKey`）：

```ts
const detail = inject(rootTaskDetailInjectionKey)!;
// 行点击：
detail.showWithTasks(task.subTasks, task.name);
```
需要下钻时用一个 `detailStack: TaskLike[]` + 面包屑/返回按钮，内容替换而不是叠 modal。`watch` 只监听 `task.subTasks.length`（新增子任务时重建显示列表），不再 `deep: true`。

**UI Store**（消"魔法暴露"）：

```ts
// gui/store.ts —— 模块级单例，替代 root.tab / root.visible
export const downloaderUI = reactive({
    visible: false,
    tab: 'ongoing' as Status,
    detail: { visible: false, name: null as string | null, tasks: [] as TaskLike[] },
    bulk: null as null | BulkReport,
    open(tab?: Status) { this.tab = tab ?? this.tab; this.visible = true; },
    showDetail(task: TaskLike) { /* ... */ },
});
```
`main.ts` 的命令、`downloadResource`、`app.vue` 都读写它；`createShadowApp` 的 `root` 只用于 `defineExpose` 兼容，不再承担状态职责。

---

## 5. 一键重试（功能设计）

### 5.1 领域 API

```ts
// types/base/provider.ts
export interface BulkReport {
    total: number;
    succeeded: number;
    failed: number;
    skipped: number;          // 不可重试（404/权限/已达上限）
    running: boolean;
    cancel(): void;
}

export abstract class BaseDownloadProvider {
    /** 重试所有失败任务（当前 provider 范围） */
    retryFailed(opts?: { includeNonRetryable?: boolean }): Promise<BulkReport>;
    /** 单个任务的手动重试（等价 UI 上的行内按钮） */
    retryTask(taskId: string): Promise<void>;
}
```

实现要点：

1. **最小根集合**：自顶向下遍历 `tasks`，命中 `error` 就收下该任务并停止下钻（否则子任务会被重复重试）。资源任务的重试内部再递归到失败子树。
2. **跳过不可重试**：`error.retryable === false` 默认跳过并计入 `skipped`；提供"强制重试"入口（菜单项/`includeNonRetryable`）。
3. **并发上限**：重试根之间并发 `min(concurrent, 3)`；叶子实际传输仍由现有 `Queue` 限流。
4. **单飞与去重**：`retryAll` 运行期间再次点击直接返回同一个 `BulkReport`；与自动重试共享 `RetryEngine.inflight`，不会双跑。
5. **可取消**：`report.cancel()` 清掉所有已排定的退避定时器，任务回到 `error`（保留错误原因）。
6. **汇总反馈**：完成后 `toast`：`已重试 12 个：成功 9，仍失败 2，跳过 1（不可重试）`；并保留错误列表可再点一次。

### 5.2 UI

- **错误 tab 工具条**（底部栏从 TODO 变成正式组件 `TaskToolbar.vue`）：
  `⚠ 存在错误的任务：12` `[一键重试]` `[重试可重试项]` `[全部移除]`
  运行中变为：`重试中 3/12 …` + 取消按钮。
- **全局入口**：菜单命令 `kd-retry-failed`（"重试所有失败任务"），无失败任务时 toast 提示；也作为脚本 API 导出，方便控制台调用。
- **行内**：保留单条重试；错误行第二行显示 `error.message`（截断 + tooltip 全文）+ `重试 2/3`；不可重试行显示灰色 `不可重试` 徽标，重试按钮变为菜单项 `强制重试`。
- **徽标**：错误 tab 标题加红色计数；`downloadState` 增加 `'error'` 分支，标题标记可显示 `[!]`。
- **禁用条件**：`state.retrying` 或 bulk 运行中，行内按钮 `loading`，避免并发点击。

### 5.3 与自动重试的关系

| 触发 | 计数 | 退避 | 互斥 |
| --- | --- | --- | --- |
| 首次失败（自动） | `attempt = 1..maxAttempts` | 指数退避 + 抖动 | 引擎 `inflight` |
| 行内手动重试 | **重置** `attempt = 0` | 立即执行 | 取消该任务的待触发定时器，走同一 `inflight` |
| 一键重试全部 | 每个任务重置 | 立即执行（根之间限并发） | 返回同一个 `BulkReport` |

设置项 `auto-retry` 语义保持（0 关闭、负数无限），但负数时引擎仍保留 `maxDelayMs`、可取消，且 UI 明确显示"无限重试中"。

---

## 6. 迁移路线（可分阶段合并，每阶段可回滚）

| 阶段 | 内容 | 主要文件 | 验收 |
| --- | --- | --- | --- |
| P0 | 把调研探针沉淀为回归用例（先按"现状"断言或 `it.fails`），锁住 4 个已知缺陷 | `types/base/*.test.ts` | 测试能稳定复现 |
| P1 | `TaskState` + 派生聚合 + 状态机；`restart()` 下沉到领域层；`abort` 覆盖全部状态 | `types/base/task.ts`、`model.ts`、`provider.ts` | 探针 1/2 转绿；现有 227 行 `task.test.ts` 全绿 |
| P2 | `RetryEngine` + `RetryPolicy` + 错误分类 + `attempt/retryAt`；aria2 幂等参数 | `application/retry/*`、3 个 provider | 探针 3/4 转绿；fake timers 测退避与取消 |
| P3 | UI 注册表 + `useTaskView/useTaskActions/useTaskList`；颜色/按钮/文案统一 | `gui/status-view.ts`、`gui/components/*` | 手动回归：7 种状态按钮与文案不变 |
| P4 | 一键重试：`retryFailed` + `TaskToolbar` + tab 徽标 + toast 汇总 + 菜单命令 | `provider.ts`、`gui/app.vue`、`gui/components/TaskToolbar.vue`、i18n×3 | 20 个失败任务一键重试，报告准确；重复点击无副作用 |
| P5 | 渲染优化：仅挂载当前 tab、`content-visibility`、共享 Menu/Confirm、详情复用 + 栈 | `TabPanel.vue`、`BaseTaskItem.vue`、`app-taskdetail.vue`、`ResourceTaskItem.vue` | 1000 个任务下 tab 切换 < 100ms（DevTools 粗测） |
| P6 | 收尾：深代理 `markRaw`、进度节流（如需）、空状态、文档/i18n | 多个 | 无回归 |

工作量粗估：P1–P2 是核心（约 2–3 天），P3–P4 约 2 天，P5 约 1–2 天。

---

## 7. 测试计划

- `aggregate.test.ts`：状态派生矩阵（全完成 / 有 error / 有 aborted / 全 paused / 部分 paused / 空子树 / init）；`finished` 精确计数；**重试失败后父任务仍为 error**。
- `machine.test.ts`：合法/非法转移；`abort` 覆盖 paused/init；`restart` 递归重置后代。
- `policy.test.ts`：退避单调、抖动上下界、`maxAttempts`、`429 + Retry-After`、不可重试种类。
- `engine.test.ts`（`vi.useFakeTimers`）：失败后确实按延迟重试；abort/remove 取消定时器；连点两次只跑一次；`retryAll` 取最小根、跳过不可重试、`BulkReport` 计数正确、`cancel()` 生效。
- 现有测试：`types/base/task.test.ts`、`utils/main.test.ts`、`sites/*` 必须全绿。
- 手工回归清单：三种 provider × {失败重试、取消、暂停（aria2）、移除、重新下载、一键重试}。

---

## 8. 风险与取舍

| 风险 | 说明 | 缓解 |
| --- | --- | --- |
| 派生状态改变语义 | 现在"部分取消"会整棵树 `aborted`；派生规则要逐条和现有文案对齐 | 状态矩阵测试 + 迁移时保留 `requested` 意图字段 |
| `progress` 变只读 | 现有 provider 直接写 `this.progress.status` | 保留 getter 兼容读取，写入改 `this.transition()`；一次性机械替换 |
| 退避拖慢"用户点一下就想立刻重试" | 自动重试变慢是预期；手动重试仍立即执行 | 手动/批量重置计数，无延迟 |
| 无限重试（`-1`） | 必须仍可停止 | 引擎保留定时器句柄 + `cancelAll`，UI 显示"无限重试中"并给取消入口 |
| 新增依赖（虚拟列表） | 体积敏感（脚本体积已做优化） | 先 `content-visibility` + 仅挂载当前 tab，必要时再评估 |
| 任务不持久化 | 刷新后失败任务丢失，一键重试无历史 | 本次不做；可在后续用 IndexedDB 存"失败任务快照"，与现有 `api/cache` 共用 idb 依赖 |

## 9. 明确不做

- 不做断点续传/分片下载（FSA 可后续单独设计）。
- 不引入 Pinia/状态库（userscript 体积与复杂度不划算，模块单例 + `reactive` 足够）。
- 不改站点 adapter 契约（`Resource` / `expand` 保持不变；改的只是任务层与视图层）。
- 不做任务跨页面持久化（除非后续单独立项）。

---

## 附录 A：探针用例（已删除，留档）

```ts
// 关键片段：1 个正常文件 + 1 个永远失败的文件
const task = makeTask({ files: 2, fail: i => i === 1 });
await task.init; await task.run();
// → status: 'error', finished: 1
await task.retry();     // 失败文件依旧失败
// → status: 'complete', finished: 2  ← 与事实不符（子任务仍有一个 error）

// 探针 2
await task.abort(false);   // abort 只处理 queue/ongoing → no-op
await task.run();          // run 在 error 状态下直接 return → no-op
// → status 仍为 'error'，叶子 attempts 仍为 1

// 探针 3（autoRetry 默认 3）
await provider.runTask(task);
// → 叶子 attempts = 2（只重试一次），根任务 complete

// 探针 4（展开连续失败 3 次后成功）
// → 4 次展开尝试，总耗时 5ms（无任何退避）
```

## 附录 B：响应式验证

```js
const { reactive, effect } = require('vue');
const raw = new (class { constructor() { this.name = null; } })();
const arr = reactive([raw]);
effect(() => console.log(arr[0].name));
raw.name = 'changed-via-raw';       // 不触发（no output）
arr[0].name = 'changed-via-proxy';  // 触发
```

对应到项目：`BaseResourceTask.expandAndBuild()` 里的 `this` 是裸实例，`this.name = ...` 不会通知 UI；UI 之所以能显示名称，是因为同一次渲染读了 `this.progress.total`（响应式）。

---

# 第二部分：对 `DOWNLOADER_STATE_AND_RETRY_ANALYSIS.md` 的意见

## 10. 对照评审

### 10.0 两句话结论

- 该报告质量高：范围界定清楚、证据分三级（✅/🔍/⚠️）、行号准确、复现脚本可直接跑。它的两个 P0 结论与我的独立探针**互为验证**（我们用不同的模拟方式得到了同一个"重试后父任务变 complete"与"根任务卡 ongoing"），可信度很高。它可以作为**实施手册**直接交接。
- 分歧集中在三点：**(1) 聚合模型选 push 补丁还是派生真源；(2) 一键重试停在"发起即返回"是否够；(3) 报告几乎没覆盖"UI 与数据结合"的结构性问题**。另外它有 2 个漏掉的功能性缺陷（aria2 重试不幂等、aria2 未连接卡 queue），我补在 §10.9。

### 10.1 双方独立得出、完全一致的结论

| 结论 | 我的编号 | 它的编号 |
| --- | --- | --- |
| 容器状态命令式维护 + 叶子反向写祖先 = 没有单一真源，是一切的根因 | A1/A2 | R1/R2/R3 |
| 重试仍失败却把父任务标 complete（确定性的，不是竞态） | 探针 1 | P0-1 |
| 重试路径把根任务永久卡在 ongoing | 探针 1/3 的推论 | P0-2 |
| 自动重试循环实际只跑 1 轮 | 探针 3 | 3.2 步骤 5 |
| 无退避、`-1` 时是紧循环 | 探针 4 | A6 |
| 错误信息不进响应式模型，UI 无法解释失败 | A5 | R6 |
| `name` 是"伪响应式"，靠 progress 更新顺带刷新 | §2 + 附录 B | R4 |
| 常驻详情实例 + injection key 是死代码，每次点详情新建 App | C7 | R10 |
| 一键重试必须在聚合修复之后做 | §5、P4 | 3.6 |
| `restart` 语义不完整，应下沉为领域方法 | B5 | A7/R12 |
| 不要引入 Pinia | §9 | 6.1 |

### 10.2 它比我更准/更完整的地方（我采纳并已并入 §11 修订）

1. **R7 异步按钮没有 `try/finally`**：我完全漏了。`loading.value = true; await task.xxx(); loading.value = false` 在 `pause` 抛 `FeatureNotSupportedError`、`abort` 抛 RPC/DOM 错误时会永久转圈。我的 `useTaskActions` 里有 `finally`，但报告必须点名现有 6 个入口。
2. **R8 `>2GB` 百分比**：我只写了"位运算不严谨"，它给出了实测值（`1.5GB | 3GB` 为负）。这个 bug 在真实视频文件上必现，优先级应升到 P1。
3. **R11 `runPromise` 泄漏**：展开失败提前 `return` 时 promise 永远 pending，`abort()` 会永久挂起。虽然当前 abort 的 guard 恰好挡住了 error 状态，但修复 restart 后这个洞会被打开。
4. **R12 aborted 容器 restart → `complete` 0 文件**：我漏了。我复核了代码：`run()` 先把 `status` 改成 `ongoing`，结尾再判断 `this.progress.status === 'aborted'`，此时**永远为假**，于是落到 `complete`。这是"看起来成功、实际一个文件都没下"的最坏形态。
5. **P0-2 的第三种情形**——"子资源重新展开**成功**、子任务 complete、根任务却永久 ongoing"——最隐蔽，我的探针只覆盖了"重试仍失败"。
6. **§2.1 的正面清单**：这一点价值很高。我的报告偏重问题，容易让接手者低估现有设计的合理部分（外部 store + computed 筛选 + provide/inject + i18n 响应式 + 队列配置热更新，方向都对）。问题不是"用了 Vue 响应式"，而是"状态所有权混乱"。
7. **测试矩阵**（§5.1）比我的细：尤其"叶子 `run()` 置 ongoing 后抛异常 → 必须落 error"和"子资源重开成功/失败"两行，是真正的回归关键。

### 10.3 分歧一：聚合模型——它的"最小改动 push"只能当过渡，不能当终态

它的 A2 方案是加一个 `refreshFromChildren()`，由子任务在终态变化后向上调用。代码本身是对的，但：

- **正确性变成了纪律**：3 个 provider × `run/retry/abort` × 每条提前 `return` 的路径，都必须记得调用；它的 Phase 1 文件清单里自己列了 5 处"必须调用"。以后新增 provider（Discord 已在 TODO 里）或新增取消路径就会漏——而这正是现在这批 bug 的成因（多个写入者）。
- **复杂度也不低**：`refreshFromChildren()` 每一层都要 `filter` 自己的全部子任务再 `parent?.refreshFromChildren()`，一次叶子完成的工作量是 O(Σ 各层子任务数)。派生 `computed` 在同一个 tick 内只算一次、只在被读取时算，反而更省。
- **但它对风险的判断是对的**：派生会改 `TaskLike.progress` 的类型、要重写 `pause/abort` 的写入点、要调现有单测。

我的折中建议（§10.11 已并入路线）：

1. 第一步就引入 `state`（`name/status/attempt/error/retryAt`）+ 容器的 `progress` 用 computed 派生；
2. 同时**保留 `refreshFromChildren()` 作为 no-op 兼容方法**——它的 Phase 1 补丁可以原样落地，随后用两个 PR 把 3 个 provider 里的调用删掉；
3. 如果团队决定只做 push 模型，那么必须补一个"契约测试"（3 provider × 3 路径 × 1/2 层嵌套），否则不接受这个方案。

### 10.4 分歧二：聚合规则的边界（paused / aborted / 空子树）

- **paused 优先级写反了**：它的 A2 与 2.5 都是「任一子任务 `paused` → 父任务 `paused`」，且排在 `anyActive` 前面。但详情窗里**可以单独暂停一个 aria2 文件**（`pausable` 只看 provider feature + 行状态），于是"暂停 1 个文件"会让整篇帖子显示"已暂停"，而其它文件还在下载。规则应为：**全部子任务 paused 才算 paused，否则 ongoing**（我的 §4.3 已如此）。
- **aborted 上卷**：它留作待评审（6.2 #1）。我的答案是：**子级 aborted 只计数、不上卷**，保留现有"已取消 N 个"的 UX；根级取消用显式 `requested='abort'` 粘性位表达。理由是"取消一个文件"不应该让整篇帖子显示"已取消"；若要更强的语义，加 `partial` 徽标，而不是新增 `Status`（新增 `Status` 会撞上它自己指出的"六处映射"问题）。
- **空子树**：它的 A2 用 `status !== 'init'` 兜底，但 `expand()` 成功且 0 文件时状态仍是 `init`；派生方案如果没有显式 `phase`，`subTasks.length === 0` 会**立刻**判成 `complete`，可能在展开完成前就显示"已完成"。需要 `phase: 'init' | 'expanding' | 'ready'`——这一点两份报告都只说了一半。

### 10.5 分歧三：把 `error` 塞进 `Progress`

- 短期我同意它：`progress` 已经是 reactive，UI 现成，改动最小（R6 的方案）。
- 长期不行：`Progress` 会被 `error/attempt/retryAt/retrying` 撑成事实上的 `TaskState`；而它的文档语义（"仅 ongoing 时有效"、`-1` 哨兵）会与"失败原因、重试计划"混在一起，`finished/total` 的推理会更难。建议要么改名 `TaskState`，要么 `state.error` 与 `progress` 分离（我的 §4.2）。
- 更关键的是它没有提**错误分类**：没有 `retryable`，404/403/权限错误会被重试 N 轮；`autoRetry=-1` 时就是永远。它的"不可重试"只出现在待评审区（6.2 #2 附近），没有进入设计。

### 10.6 分歧四：一键重试的完成度

- 它的 `retryAllFailed(): number` 是 fire-and-forget：`void task.retry()`、`retryingAll` 立刻复位、toast 只说"已开始重试"。用户拿不到"哪些好了、哪些还没好、哪些根本重试不了"——而这正是"一键重试"的核心价值。它自己在 6.2 #4 也承认了这个取舍。
- 我建议默认做 `BulkReport{total, succeeded, failed, skipped, running, cancel}`：按钮显示 `3/12`，结束 toast 汇总，`skipped` 承载不可重试项，并提供"强制重试"入口（§5）。
- 排期上，它说"UI 约 30 行、Phase 3 半天"；含报告/取消/根间并发/去重/三语/测试，实际约 1 天（domain 部分确实小）。这不是否定方案，而是排期要按 1 天算。
- 它说"聚合修好后一键重试退化成 `filter(error).map(retry)`"——在**根级**成立，我同意；我的"最小根集合"只在"详情窗里重试本子树所有失败项"时才需要，属可选增强。

### 10.7 分歧五：重试引擎 vs 循环 + sleep

它的 A6 解决了"无退避"和"无限紧循环"，方向正确；但仍有四个缺口：

- **退避期间无法取消重试**。它的办法是 sleep 后再检查 `status`/`tasks.includes`，即"最长 30s 后才退出"；而且 `abort()` 对 `error` 状态仍是 no-op——用户若在**退避等待期**（任务状态正是 `error`）点取消，`abort` 什么也不做，只能等本轮 sleep 结束。它测试矩阵里的"autoRetry=-1 + abort"只在"重试执行中（状态 ongoing）"成立。
- **手动/自动没有统一入口**，只靠 `retry()` 开头的 status 守卫；而 `retry()` 本身就是"先改状态再 await"，两个调用方仍可能交错。
- **没有 `attempt` 计数**：UI 无法显示"重试 2/3"，设置项 `autoRetry` 的语义（按根轮次还是按文件）也说不清——它 6.2 #2 正好问了这个。
- **没有错误分类**：不可重试错误照样排进退避。

我的 `RetryEngine`（`Map<taskId, timer>` + `inflight` + `policy`）约 150 行，把这四件事一起解决，并且能用 fake timers 精确测试。若不想加一层，至少要做到：定时器句柄可取消、`attempt` 进 state、provider 级 `retrying` 锁。

### 10.8 分歧六：它几乎没有回答"UI 与数据结合的响应式架构"

它把 UI 归到 Phase 2/4/5 的"小修"（badge、默认 tab、try/finally、格式化合并、详情窗）。这些都对，但都是**症状**。结构性缺口：

1. **没有状态→UI 描述符注册表**：颜色、进度条模式、按钮组、i18n key、tab 顺序分散在 6 处；它自己提议可能加 `partial` 状态，正好会踩这个坑。
2. **7 个 TabPanel 全量渲染**（`hidden` 只是 CSS），任务多时 DOM = 全部任务 × 行内控件。
3. **每行一个 `ConfirmDialog` + 一个 `Menu`**。
4. **操作逻辑在 File/Resource 两个组件里整段重复**，`restart` 的行为在两者间已经不一致。
5. **`reactive(Object.assign({}, expose))` 状态传输 + `root.tab = status` 命令式赋值**，没有 UI store。
6. **进度事件无节流**、格式化重复（它只提"合并"）。

只做 Phase 1–3 的话，"每加一个状态改 6 个地方"仍然存在，下一次迭代还会痛。这就是我的 §4.7 要解决的问题。

### 10.9 既有报告漏掉的两个功能性缺陷

（第 1 条我在第一部分 B7 已提到但未展开；第 2 条我在第一部分 B8 已记录；两条既有报告都未提。）

1. **aria2 重试不幂等**：`aria2.addUri` 只传 `{dir, out}`。aria2 默认 `auto-file-renaming=true`、`allow-overwrite=false`，重试同一路径会生成 `file.1.jpg` 副本——用户看到"重试成功"，磁盘上却多一个文件。需要显式 `allow-overwrite: true`、`auto-file-renaming: false`、`continue: true`，或在重试前 `aria2.remove` 旧 gid 并处理已存在文件。
2. **aria2 未连接时 `run()` 直接 `return`**（`aria2/main.ts:226-229`）：状态停在 `queue`，UI 永远"排队中"，也没有错误提示。应写入 `error` + `不可重试（请检查 aria2 连接）` 分类。

附带两条相关小洞：`removeTask()` 不 `await abort()`；`abort()` 不覆盖 `init/paused/error`，导致"移除暂停中的 aria2 任务"后服务端仍在下载。

### 10.10 对它的 7 个待评审问题的回答

| # | 问题 | 建议 |
| --- | --- | --- |
| 1 | 父任务含 aborted 子任务时显示什么 | 保持 `complete` + "已取消 N 个"（兼容现状）；根级取消用 `requested` 粘性位；要更强语义就加 `partial` 徽标，不加 `Status` |
| 2 | 自动重试按根轮次还是按文件计数 | **按文件**（每个叶子独立 `attempt` + 退避），UI 显示"重试 2/3"；`autoRetry` 文案改为"每个失败文件最多自动重试几次" |
| 3 | 一键重试的范围 | 当前 provider 的全部根任务；报告同时给"任务数 / 文件数"；详情窗内可另做"重试本子树失败项"（可选） |
| 4 | 发起即返回还是等待完成 | **等待并在结束时汇总**（`BulkReport`）；超大树可以先显示进度条再汇总，但必须给出结果 |
| 5 | restart 是否保留已完成文件 | 不保留（现有文案已写明"从头开始"）；"只补失败"明确映射到 `retry`；`restart` 必须递归重置（含 aborted 叶子）并修掉 0 文件 complete |
| 6 | `init` tab 是否保留 | 保留状态但不必单列 tab；默认 tab 用"下载中"，并增加"全部"；tab 带计数后空白页问题自然缓解 |
| 7 | 是否持久化任务树 | 本次不做；但建议后续把"失败任务快照"存 IndexedDB（复用现有 idb 依赖），让一键重试跨刷新可用 |

### 10.11 合并后的最终路线（取两者之长）

| 阶段 | 内容来源 | 内容 | 验收 |
| --- | --- | --- | --- |
| P0 | 双方一致 | 探针转正式回归测试，先红后绿 | 4 个缺陷稳定复现 |
| P1 | 它的 Phase 1 骨架 + 我的派生 | `state` 对象 + 容器 `progress` computed + `refreshFromChildren()` 兼容 shim；`run()` 全路径 resolve；`abort` 覆盖全状态；`restart()` 下沉领域层 | 探针 1/2 转绿；`task.test.ts` 全绿 |
| P2 | 它的 R6 + 我的分类 | `TaskError{kind,retryable,...}` + `attempt/retryAt`；3 provider 统一 catch 落 error（含 aria2 未连接） | 失败原因可见；不可重试项不被重试 |
| P3 | 我的引擎 + 它的退避参数 | `RetryPolicy`（指数+抖动+上限+Retry-After）+ `RetryEngine`（单飞/可取消/attempt）+ `retryAll` 报告 | fake timers 覆盖退避、取消、去重 |
| P4 | 它的底栏/badge + 我的报告 | `retryFailed()` → `BulkReport`；错误 tab 工具条、tab 计数、汇总 toast、菜单命令 | 20 个失败任务一键重试，结果准确、可取消 |
| P5 | 我的 UI 架构 | 状态→UI 注册表、`useTaskView/useTaskActions/useTaskList`、仅挂载当前 tab、共享 Menu/Confirm、详情复用 + 栈、UI store | 新增一个状态只改 1 个文件；1000 任务切 tab 不卡 |
| P6 | 它的 Phase 5 + §10.9 | 2GB 百分比、`bg-grey-700`、`BaseFileTask.subTasks`、aria2 幂等参数、清理任务 | 回归清单全过 |

### 10.12 结论

- **它的报告适合当"修复手册"**：问题定位、复现脚本、文件清单、验收标准都足够直接执行；如果只做"把 bug 修掉"，照它做即可。
- **我的报告补的是"目标形态"**：状态对象、派生聚合、状态机、重试引擎、状态→UI 注册表、列表与详情结构。它没有回答"UI 与数据如何结合"这一半问题。
- **两条必须改的结论**：① 不要把 `refreshFromChildren()` 的 push 模型当终态，它只是过渡；② 一键重试不要停在"发起即返回"，否则这个功能的价值会落空一半。
- **优先级不变**：聚合 > 错误模型与分类 > 退避/取消/单飞 > 一键重试 UI > 渲染结构优化。理由很直接：前三项决定"状态是否可信"，后两项只是让可信状态更好用、更好看。

---

## 11. 阅读后对第一部分的修订

1. **`aborted` 上卷规则 + `phase`**（§4.3）：阅读前版本为「任一子级 aborted → 父级 aborted」，且没有 `phase`；现改为「子级 aborted 只计数、不上卷」，根级取消由 `requested: 'abort'` 粘性位表达，并显式引入 `phase`（`init/expanding/ready`）以避免"0 子任务"被立刻判成 `complete`。理由见 §10.4。
2. **`runPromise`**（§4.3 未写）：`run()` 的所有返回路径（含展开失败、被 abort）都必须在 `finally` 里 `resolve()`，否则 `abort()` 会永久挂起（R11）。
3. **`loading` 的 `try/finally`**：现有 `FileTaskItem`/`ResourceTaskItem` 6 个操作入口都缺；我的 `useTaskActions` 已含，但迁移前要先给现有代码补上（R7）。
4. **小修补充**：`bg-grey-700` 不是 Tailwind 默认色板（应 `bg-gray-700`）；`BaseFileTask.subTasks` 是非响应式数组，与容器不一致（R13）。
5. **`restart` 补充 aborted 容器路径**：`run()` 里 `aborted` 判断发生在把状态改成 `ongoing` 之后，所以永远落到 `complete`（`finished=0`）——§3.1 A4 只写了 error 路径，需一并修（R12）。
6. **aria2 两个洞**：未连接时 `run()` 直接 return 导致卡 `queue`（第一部分 B8 已记录，见 §10.9 第 2 条）；`removeTask()` 不 `await abort()` 为新增。
7. **`>2GB` 百分比**：§3.3 C6 只说"位运算不严谨"，应量化为"int32 溢出，约 2GB 起恒显示 0%"，优先级 P1（R8）。
