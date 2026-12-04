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

**逃生口**：「用当前下载器重新下载」动作（见阶段 6），仅对文件任务；执行前有确认框提示目标目录会变化。默认路径永远不自动改绑。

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

### 4.1 策略层（已实现，含候选版本模型）

`modules/downloader/policy.ts` 是“下载请求 → 最终文件列表”的唯一收敛点：

```ts
type FileRole = 'attachment' | 'cover' | 'content';                     // 适配器标注语义身份
type FileVariantId = 'default' | 'txt' | 'html' | 'thumbnail' | 'original';

// 适配器产出候选：只描述“有什么”，不含最终选择
interface FileCandidate {
    role?: FileRole;
    kind: 'download' | 'save';        // 写入通道；同一候选的各版本不会改变它
    variants: FileVariant[];          // { id, name, create(): FileSpec }
}

resolveFiles(candidates, capabilities, preferences?)
  → {
      selected: FileSpec[],
      dropped: { name, role, reason: 'preference' | 'engine-capability' | 'variant-unavailable' }[],
    }
```

- 先判偏好（要不要）：`role='content'` 依赖 `textContent !== 'none'`，`role='cover'` 依赖 `!noCoverFile`。**引擎做不到的偏好按“不要”处理**（`effectivePreferences`：`save` 能力缺失时 `textContent` 视为 `none`）——设置页在这种情况下已把该项禁用并显示为“不下载”，用户的有效预期就是没有这个文件，因此记成 `preference` 而不是 `engine-capability`；
- 再判能力（能不能）：`candidate.kind` 必须在引擎能力内（各版本通道一致，因此无需先构造版本即可判定）；
- 最后选版本（哪个）：`textContent` 选 `txt`/`html`，`downloadOriginalImage` 选 `thumbnail`/`original`；偏好版本缺失时按 `default → thumbnail → original → txt → html` 退让（“要原图但没有原图”退到缩略图，视频这类只有 `default` 的候选总能命中）；
- 顺序不变，`{P}` 编号基于 `selected` 计算，因此不会出现“被过滤项仍占号”；
- 被丢弃项带原因返回；任务行对 `engine-capability` 的丢弃显示「已跳过 N 项（当前下载器不支持）」，悬停列出文件名。

**职责划分**：

- **角色**：`role` 由站点适配器标注（只有它知道这个文件是附件、封面还是文字内容），策略层只消费标签，不做启发式猜测。
- **版本**：适配器给出可用版本及其内容（`SiteAssets.fullFileVariants()` 返回 `{ default?, thumbnail?, original? }` 的URL映射），但**不选**；文字内容的 `txt`/`html` 两种格式同样都交上来。
- **偏好**：只有策略层读偏好（`readDownloadPreferences()`）。`ExpandFn` 与 `SiteAssets` 的签名里**没有** `preferences` 参数，所以适配器在类型层面就无法按偏好裁剪产出（早期“注入偏好”的做法已被此模型取代）。
- **惰性构造**：`FileVariant.create()` 只在被选中时调用——文字内容的 `txt` 转换需要一次 DOM 解析，未被选中的格式不付出代价；`name` 单独给出，丢弃提示不需要构造文件内容。
- **可用性是站点事实**：`resource.available` 不再受用户偏好影响，只看附件/封面是否全都拿不到可用版本。

**当前遗留**：

- 候选过滤只看**写入通道**：`candidate.kind`（`download` / `save`）必须在引擎能力里；aria2 不声明 `save`，因此文字内容文件被过滤，附件编号从 1 开始；
- `TaskLike.provider` → `TaskLike.engine`；
- 任务行内动作按**任务自己的引擎**；设置项禁用按**当前默认引擎**（它描述“下一次下载”）。

## 5. 混合列表与 UI

- `TaskStore.tasks` 天然容纳不同引擎的任务，GUI 只按状态分桶，不改结构；
- 任务行在标题旁显示下载器徽标（`fsa` / `browser` / `aria2` 的本地化名称）：**根任务恒显示**；子任务只在“引擎已经不属于本树”（被单独改绑过的文件）时显示，避免正常子树里每行重复标注同一个下载器；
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
| 5 | 丢弃项 UI 提示（任务行「已跳过 N 项」）；偏好由框架注入 `ExpandFn`/`SiteAssets.fullFile` | ✅ `3b4e796` |
| 6 | 「用当前下载器重新下载」：`FileTask.rebind` + 菜单动作 + 确认框；`engine.ts` 暴露当前引擎与传输器 | ✅ `9b6612b` |
| 7 | 候选 variants 模型：`FileCandidate { role, kind, variants }`，`textContent` 的格式与 `downloadOriginalImage` 的 URL 版本都由策略层选择；适配器不再接收偏好（`ExpandFn`/`SiteAssets` 去掉 `preferences`，`fullFile` → `fullFileVariants`） | ✅ `9829523` |
| 8 | 容器级改绑：`BaseResourceTask.rebind` 换引擎并重建本层文件任务（复用已展开资源，不重新请求 API）；`rebindTask` 统一入口；徽标对“已脱离本树的子任务”显示；`task.engine` 移入响应式 state | ✅ `58e403c` |

### 尚未实现

- 混合列表目前是“数据层支持 + 徽标区分”，尚无按下载器筛选/分组等 UI 增强。
- 版本模型只覆盖“同一文件的格式/URL 变体”；跨站点的默认值（如某站默认不提供原图）仍由 `SiteAssets` 的返回值表达，没有站点级偏好覆盖。

### 改绑的语义（阶段 6 / 8）

「用当前下载器重新下载」分两级，行为一致：**中断旧引擎 → 换执行层 → 从头下载**，旧文件不删除。

| 对象 | 做了什么 | 展开是否重来 |
| --- | --- | --- |
| 文件任务 | `FileTask.rebind` 换传输器 + `restart(false)`；**先校验目标引擎支持该文件的写入通道**，否则拒绝（`canRebindWith`），GUI 直接 toast 说明 | — |
| 资源任务 | `abort(false)` → `applyTransportRecursively`（换 `engine`/`capabilities`/叶子工厂，递归子资源）→ 按新能力重建本层文件任务 → `reset()` → `run()` | **不重来**：资源仍在内存里；只有展开失败过的子资源会自己重展（与「重新下载」同一规则） |

因为能力参与“要哪些文件”，改绑会重算文件列表，所以 `{P}` 编号与文件数量可能变化（切到支持 `save` 的引擎会多出 `content.txt`），这一点写进了确认框文案。文件任务反向不行：目标引擎不支持它的写入通道时**拒绝改绑并提示**，而不是偷偷换一条通道做完（aria2 曾经有个“内存数据回退浏览器保存”的兜底，已删除）。

## 9. 风险与回滚

- 阶段 0 只是“移动所有权”，对外行为不变，可单独提交、单独回滚；
- 阶段 1 会同时触碰三个 provider，需保证每个 provider 的取消/中断语义（含 aria2 的 `remove`、FSA 的 `deleteFiles`）不回归；
- 目的地语义差异无法消除，只能通过“钉住引擎 + 显式改绑”表达；
- 若中途放弃，阶段 0/1 的产物仍是有价值的（单列表、薄 provider），不会留下半成品接口。
