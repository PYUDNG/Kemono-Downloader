# 任务与 provider 解耦（混合任务列表 + 下载器热切换）

> 状态：已定稿，分阶段实施中。相关留痕见 [`../development-log.md`](../development-log.md)。
> 目标：任务不再与 provider 实例强绑定；一份任务列表可混合不同下载器；切换下载器只影响新任务，无需刷新页面。

## 1. 问题

现在 `provider` 同时扮演了三个角色：

1. **任务所有者**：`provider.tasks` 持有整棵任务树；
2. **任务工厂**：`download()` 里用 `fileTaskFactory` 决定叶子任务的具体类（`FSAFileTask` / `BrowserFileTask` / `Aria2FileTask`）；
3. **传输实现**：叶子的 `doRun` / `doAbort` / `doInterrupt`。

因此一个任务只能属于一个 provider 实例，切换下载器必须重建实例，而重建又会让任务列表清空。

## 2. 概念模型

| 概念 | 职责 | 生命周期 |
| --- | --- | --- |
| `Task` | 描述“要做什么”：资源、目标路径、状态；只保存 `engine: EngineId` | 与用户操作同寿命 |
| `Transport` | 描述“怎么做”：`run` / `abort` / `capabilities`，无状态 | 模块级单例 |
| `TaskStore` | 唯一任务所有者：`tasks`、`add`、`remove`、`retryFailed`、聚合状态 | 模块级单例 |
| `EngineId` | `'fsa' \| 'browser' \| 'aria2'`，传输器注册表的键 | 常量 |

任务树不再继承 provider 子类：`FileTask` 是唯一具体类，尝试开始时按 `task.engine` 从注册表解析 `Transport`，运行时句柄（`AbortController`、aria2 `gid`）放在每次尝试的 `AttemptContext` 里。

## 3. 引擎钉住策略（关键决策）

**在任务树创建时钉住 engine，整棵树共享同一个引擎；切换下载器只影响之后新建的任务。**

不采用“只钉住已开始下载的叶子”，原因：

- 一个下载请求（尤其合集/作者页）会陆续创建大量叶子，耗时可能几分钟；若按“开始时才钉住”，同一棵树的不同文件会落到**不同下载器、不同目标目录**（FSA 是用户选的目录句柄，aria2 是守护进程的 `dir`，browser 是浏览器下载目录），用户会看到文件被拆散；
- 重试语义会变得不可预测：失败项下次尝试可能换引擎，写盘位置随之改变；
- 钉住整棵树后语义简单：**一次下载请求属于“点击下载时生效的那个下载器”**。

由此推出的边界行为：

| 场景 | 行为 |
| --- | --- |
| 叶子已在下载 | 继续用旧引擎跑完 |
| 叶子已创建但还没轮到（排队中） | 仍用旧引擎（属于同一请求） |
| 根任务已创建、尚未展开 | 仍用旧引擎 |
| 切换后新发起的下载 | 用新引擎 |
| 重试一个旧任务（行内/一键重试） | 默认仍用任务自己的引擎，目标目录不变 |

**逃生口**：提供显式的「用当前下载器重试」动作（单个任务）。它会把该任务重新钉到当前引擎并从头开始；因为目标目录可能变化，执行前需要提示。默认路径永远不自动改绑。

## 4. 数据模型

```ts
type EngineId = 'fsa' | 'browser' | 'aria2';

/** 引擎能力（primitive）：只描述传输层能做什么 */
type EngineCapability = 'download' | 'save' | 'delete' | 'pause' | 'concurrency';

/** 用户功能：由能力派生，只用于设置项与文案 */
type Feature = 'pause' | 'abortFiles' | 'concurrent' | 'textContent';

interface AttemptContext {
    controller: AbortController;
    deleteFiles: boolean;
    /** aria2 等需要远端任务标识的实现使用 */
    handle?: unknown;
}

interface Transport {
    readonly id: EngineId;
    readonly capabilities: readonly EngineCapability[];
    run(task: FileTask, ctx: AttemptContext): Promise<void>;
    abort(task: FileTask, ctx: AttemptContext, deleteFiles: boolean, wasSettled: boolean): Promise<void>;
}
```

**能力与功能的派生关系**（`types/base/capabilities.ts`，单一来源）：

| 功能（设置项） | 所需能力 | 说明 |
| --- | --- | --- |
| `textContent` | `save` | 能写内存数据（无 URL） |
| `abortFiles` | `delete` | 能删除已下载文件 |
| `pause` | `pause` | 能暂停/继续 |
| `concurrent` | `concurrency` | 本地并发队列可调 |

设置项禁用、候选过滤都从这张表派生，避免两份声明漂移。

### 4.1 策略层（已实现）

`modules/downloader/policy.ts` 是“下载请求 → 最终文件列表”的唯一收敛点：

```ts
type FileRole = 'attachment' | 'cover' | 'content';   // 适配器标注语义身份

resolveFiles(candidates, capabilities, preferences?)
  → { selected: FileSpec[], dropped: { candidate, reason: 'preference' | 'engine-capability' }[] }
```

- 先判偏好（要不要）：`role='content'` 依赖 `textContent !== 'none'`，`role='cover'` 依赖 `!noCoverFile`；
- 再判能力（能不能）：`file.kind`（`download` / `save`）必须在引擎能力内；
- 顺序不变，`{P}` 编号基于 `selected` 计算，因此不会出现“被过滤项仍占号”；
- 被丢弃项带原因返回，UI 提示待接入。

**角色归属**：`role` 由站点适配器标注（只有它知道这个文件是附件、封面还是文字内容），策略层只消费标签，不做启发式猜测。

**当前遗留**：

- `textContent` 的**内容格式**（txt/html）仍由适配器读取偏好后生成；偏好为 `none` 时适配器不产生 content 候选，策略层的 `preference` 判定对 content 目前是兜底；
- `downloadOriginalImage` 仍是 `SiteAssets.fullFile` 内的 URL 选择（内容变体），未进入 `resolveFiles`。后续可把候选扩展为“带 variants”，由策略层选择变体。

- 候选过滤只看**写入通道**：`file.kind`（`download` / `save`）必须在引擎能力里；aria2 不声明 `save`，因此文字内容文件被过滤，附件编号从 1 开始；
- `TaskLike.provider` → `TaskLike.engine`；
- 任务行内动作按**任务自己的引擎**；设置项禁用按**当前默认引擎**（它描述“下一次下载”）。

## 5. 混合列表与 UI

- `TaskStore.tasks` 天然容纳不同引擎的任务，GUI 只按状态分桶，不改结构；
- 任务行在标题旁显示下载器徽标（`fsa` / `browser` / `aria2` 的本地化名称），副任务沿用父任务引擎，不重复显示；
- 设置页的下载器选项注明「仅影响新任务」；切换时若存在进行中的任务，提示“当前任务会继续用原下载器完成”。

## 6. 并发与队列

- 每个 `Transport` 自持一个队列（现状：fsa / browser 各自 `new Queue({ max: concurrent })`，aria2 交给守护进程）；
- `concurrent` 设置仍是全局的，但**每个引擎各自解释**：混合下载时总并发 = 各引擎并发之和，这一点在设置页文案中说明。

## 7. 热切换流程

1. 用户在设置里改 `provider` 设置项；
2. `watch` 检测到变化，替换“当前默认下载器”实例（只影响之后新建的任务）；
3. 已存在任务各自钉住了 engine，继续用原下载器跑完；
4. 无需重挂 GUI：GUI 绑定的是共享 `TaskStore`，`provider` 退化为“当前默认下载器”，不再持有任务。

## 8. 迁移阶段与验收

| 阶段 | 内容 | 状态 / 提交 |
| --- | --- | --- |
| 0 | 抽出 `TaskStore`：任务数组、`removeTask`、`retryTask`、`retryFailed`、`activeBulkRetry` 迁入；provider 变成门面；`main.ts` 注入共享 store | ✅ `d70e87c` |
| 2a | `task.provider` → `task.engine`；`supports()` 按任务引擎查能力表；任务行显示下载器徽标 | ✅ `32b50cb` |
| 1 | 定义 `Transport` 接口，三个 provider 的 `doRun/doAbort/doInterrupt` 迁入传输器；`FileTask` 具体化，运行时句柄进 `AttemptContext` | ✅ `9bce7ab` |
| 3 | 切换设置只替换“当前默认下载器”，已有任务各自钉住 engine 继续完成；移除 `reload` 提示 | ✅ `823ffc6` |
| 2b | 能力 primitive / UI feature 拆分，aria2 不声明 `save` | ✅ `0f2a543` |
| 4 | 策略层：`resolveFiles` 统一应用偏好与能力，候选带 `role`；适配器不再读 `noCoverFile` | ✅ `3507677` |

### 尚未实现

- 「用当前下载器重试」的显式改绑动作（单个任务重新钉住 engine 并从头开始）。默认路径不会自动改绑，避免目标目录被悄悄改变；该动作需要在执行前提示“文件会保存到新下载器的目录”，留作后续增强。
- 混合列表目前是“数据层支持 + 徽标区分”，尚无按下载器筛选/分组等 UI 增强。
- 被策略层丢弃的候选目前只返回 `reason`，尚未在 UI 上提示（例如“已忽略：当前下载器不支持文字内容”）。
- `textContent` 的格式生成与 `downloadOriginalImage` 的 URL 变体仍在站点层，尚未进入策略层（见 4.1 遗留）。

## 9. 风险与回滚

- 阶段 0 只是“移动所有权”，对外行为不变，可单独提交、单独回滚；
- 阶段 1 会同时触碰三个 provider，需保证每个 provider 的取消/中断语义（含 aria2 的 `remove`、FSA 的 `deleteFiles`）不回归；
- 目的地语义差异无法消除，只能通过“钉住引擎 + 显式改绑”表达；
- 若中途放弃，阶段 0/1 的产物仍是有价值的（单列表、薄 provider），不会留下半成品接口。
