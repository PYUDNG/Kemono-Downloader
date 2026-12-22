# 开发留痕（Development Log）

> 记录**改了什么、为什么这么改、怎么验证的**，避免同类问题重复排查。  
> 按时间倒序，最新的在最上面。历史分析/方案文档见 [`docs/history/`](./history/)。

---

## 2026-12-21：下载选项——按文件类型选择要下载的内容

需求：有些用户只想下载图片或压缩包附件。做法不是给设置页加一个全局「文件类型」偏好，而是在下载按钮旁加一个「下载选项」按钮（`sliders` 图标，**不是 ▾**——▾ 表示下拉菜单，这里打开的是弹窗）。主按钮不变（仍是全部），选项入口只影响本次下载；结果钉在任务上，改绑 / 重试沿用。

### 数据流（现状 + 本次插入点）

```
① 页面流程 flows/{post,creator}.ts
     post:    parseRequest → site.resolve
     creator: api.posts → PostsDialog → site.resolve(batch)
   ✚ 预览：post 用 api.post；creator 用已加载列表条目缓存的 attachments/file/substring
   ✚ openDownloadOptions({items, postCount}) → DownloadOptions{extensions} | null
   downloadResource(resource, expand, siteId, ✚downloadOptions)
→ ② provider.download(…, ✚downloadOptions) → createResourceTask(…, downloadOptions)
→ ③ new BaseResourceTask(…, options)：options.downloadOptions 全树共享；state.downloadOptions 镜像
     init = expandAndBuild()
        site.expand(resource) → resource.files: FileCandidate[]
        buildFileTasks() → resolveFiles(files, capabilities, prefs, ✚downloadOptions) → FileTask
→ ④ runWithRetry → task.run() → FileTask.runLoop → transport.run
改绑: task.rebind → applyTransportRecursively → rebuildFileTasks → resolveFiles(…, options.downloadOptions)
重试（展开失败）: expandAndBuild → buildFileTasks → resolveFiles(…, options.downloadOptions)
```

### 关键决策

- **筛选只在策略层**：`resolveFiles(candidates, capabilities, preferences, options)`；顺序「角色偏好(文字/封面) → 按偏好确定要交付的版本（只选择，不构造）→ 本次扩展名筛选 → 引擎能力 → 构造该版本」，被本次选项筛掉记 `preference`（静默）。不在 adapter/transport 里过滤；不动 `DownloadPreferences` 与设置存储。
- **选择集按扩展名，不按类别**：`DownloadOptions.extensions: string[] | null`（`null` = 不限）。「类型卡片」只是按类别分组的快捷多选（三态 ✓ / – / 空），扩展名清单来自 `summarizePreview`（本次真实出现的扩展名，没出现的类型不显示）。选中的正好是本次全部 → 转成 `null`，否则预览没列出的扩展名（如创作者列表预览缺的文字内容）会被悄悄筛掉。`extensions: []` 才是「什么都不要」。
- **记住上次选择**：存 `downloader.lastFileSelection: { categories, extensions } | null`。整类全选记类别（下次同类新增扩展名也能沿用）、零散勾选记扩展名；打开时与本次扩展名取交集：完全沿用 `applied` / 有缺失 `partial` / 交集为空回退全部 `fallback`（并提示，不会留下 0 文件死局）。没动选择直接确认则保留原记忆（不重写）。只在「下载选项」路径生效；主按钮永远全部；取消不改记忆。
- **预览不是权威**：来自列表接口已有的 `attachments` / `file`（`substring` 估算是否有文字内容）或帖子详情 `content`。必须用 `effectivePreferences(readDownloadPreferences(), currentDownloadCapabilities())` 过滤——不然 aria2（没有 `save`）下会把文字内容列成可选却一个也下不来（端到端验证时踩到过）。`currentDownloadCapabilities()` 是 `downloader/main.ts` 新导出的当前默认下载器能力。
- **入口**：`DownloadButton` 新增可选的 `optionsLabel` / `onOptionsClick`，渲染主按钮旁的 `sliders-h` 图标按钮；创作者页选项路径复用同一个 PostsDialog，确认后再开选项面板（主按钮路径完全不变、不强制多一步）。
- **面板**：[`DownloadOptionsDialog.vue`](../src/modules/downloader/gui/components/DownloadOptionsDialog.vue) + [`download-options.ts`](../src/modules/downloader/gui/download-options.ts)（reactive 单例 + `openDownloadOptions()` promise API），挂在下载器 `app.vue`；[`file-selection.ts`](../src/modules/downloader/file-selection.ts) 放纯逻辑（分类、汇总、记忆 capture/apply、存储读写）与单测。根任务行显示「仅xxx」标签（`state.downloadOptions` → `useTaskView.selectionTag`）。
- 没做（后续）：逐文件选择（要先整棵 expand 完的闸门）、按站点/每帖差异的选项。界面稿见 [`docs/design/mockups/file-selection-panel.html`](./design/mockups/file-selection-panel.html)。

### 验证

| 项目 | 结果 |
| --- | --- |
| `npm test` | 30 个文件 / **266** 个用例通过（新增 file-selection 16、file-preview 7、policy 5、task 1） |
| `npm run lint` / `typecheck` / `build` | 通过 |
| Pawchive 端到端（aria2） | 88 文件帖子：面板 图片 86 / 压缩包 2（修复后不再列文字）；清空→压缩包→「下载 2 个文件」；细调只剩 zip→「下载 1 个文件」；上次选择为「文字」但本次没有时 fallback 提示并回退全部；全选确认后记忆清除；单 png 帖子确认 → 任务创建（aria2 下载中） |
| 创作者页 | 选项按钮 → 帖子选择器 → 选项面板（`1 篇帖子 · 预计 1 个文件`）；主按钮路径未改 |
| 踩坑 | 首版预览只按 `textContent` 设置列文字内容，aria2 下选了文字后任务 0 项——已按 `effectivePreferences` + `currentDownloadCapabilities()` 修掉 |

### 后续修复：下载按钮的对齐、可点击区域与选项图标（同日）

用户实机截图反馈：下载按钮掉到第二行、比 Flag 缩进一截；hover 有 pointer 的空白区域点了没反应；旁边的选项图标太小。

- **根因**：`.post__actions` 是 block 流，`mount` 把宿主 `span.button` 设成了 `display:block`；站点 `.button` 自带 `padding: .5em 1em`（帖子页没覆盖）、`min-height/width:44px` 和 `cursor:pointer` → 按钮成块掉行、缩进 24px；且 pointer 覆盖整个 host 的 padding，但点击只绑在文字 `span` 上。创作者页也受 `min-height:44px` 影响（留了 15px 空白可 hover 不可点）。
- **修法**：`pages.ts` 的两处 `containerStyles` 改 `display:'inline-block'` 并加 `padding:'0'` / `minHeight:'0'` / `minWidth:'0'`（帖子页补 padding）；`DownloadButton.vue` 把点击绑到外层 wrapper（选项按钮 `@click.stop`），整块内容可点。
- **图标**：`SlidersIcon class="size-4"` 在项目 rem 缩放后只有 14px，而「下载」是 24px；改 `size-[1em]`（24px），按钮撑到 30.3×28.8，点击区域一起变大。
- **顺序稳定**：Pawchive 服务端 HTML 的 `.post__actions` 只有 Flag，Favorite 是页面脚本后插的 → 我们的按钮有时会落在 Favorite 前面。`mountDownloadButton` 加 `MutationObserver`：有新兄弟节点插在后面就把 host 挪回末尾（host 被移除后自动 disconnect）。
- **验证**：帖子页三者为同一行（Flag y=218 / Favorite y=218 / 下载 y=219，左起 462/578/738），host 与内容同尺寸 84×29（不再有空白可 hover 区），图标 24×24；创作者页 upload(637) / favorite(794) / 下载(954) 同一行且 host=内容。`npm run lint` / `typecheck` / `build` 通过。
- **再修：分隔线被算进选项按钮的点击区域**（用户实测反馈）。原来分隔线是选项按钮的 `border-left`，属于按钮的 border box → 点线也弹面板。现在把分隔线变成独立的 `w-px` 的 `span`（`cursor-default`，不属于任何一侧），左侧下载按钮是独立的可点 `span`（`pr-1.5`），右侧选项 `button` 从分隔线右边开始（`pl-1.5`）；点线什么都不会发生。实测 83.5px 宽的按钮内：x+0..52 命中下载 span（pointer）、x+53 是 1px 分隔线（default）、x+54 起命中选项按钮（pointer）；点分隔线不弹面板也不建任务，点「下载」文字仍能正常建任务。

### 后续微调：标题文案、可拖动标题栏的光标与字号（同日）

- **标题**：`选择下载内容` → `选择内容下载`（zh-Hant `選擇內容下載`、en `Select content to download`），强调选完之后还要下载这个动作；折叠项 `按扩展名细调` → `扩展名`（zh-Hant `副檔名`、en `Extensions`）；分组标题 `下载类型（可多选）` → `按文件类型筛选下载`（zh-Hant `按檔案類型篩選下載`、en `Filter downloads by file type`）。
- **标题栏光标**：PrimeVue Dialog 的 `draggable` 默认是 `true`。标题文字自身的 `cursor: auto` 落在文字上时浏览器显示的是 I-beam（像在选字），且拖动会选到文字——`volt/Dialog.vue` 的 `title` PT 加 `cursor-default select-none`，现在悬停是默认箭头。**只给 header 加 cursor 没用**：文字节点的 `cursor:auto` 不继承父级 cursor。所有用这个 volt Dialog 的弹窗一起生效。
- **字号**（项目 rem 会随宽度缩放：本机 1280 宽实测 `text-xs` = 10.5px、`text-sm` = 12.25px、`text-base` = 14px）：面板里原来的 `text-xs` 都提到 `text-sm`（提示条、类型分组标题、类型计数、扩展名计数、扩展名文字及数量、底部已选文件数）；「扩展名」折叠标题 `text-sm` → `text-base`。
- **下载类型多选**：已有的三态分类卡本来就支持连续多选（点第二个不会取消第一个）。实机验证：同时点「图片」「压缩包」→ 两枚 `aria-checked=true`、底部由 10/11 变 11/11、按钮变「下载全部 11 个文件」。补了 `gui/download-options.test.ts` 锁定「连续点选多个类型会叠加，再点只取消那个类型」。
- **验证**：`npm run lint` / `typecheck` / `test`（31 个文件 / 267 个用例）通过；`build` 后写入本地 VM 脚本 327，实机读回标题、cursor 与计算字号。
- **扩展名从哪来**（同日答疑）：按「文件名最后一个点之后」取扩展名并转小写，不读 MIME、不看 URL 查询参数、也不嗅探文件内容。预览用 `file-preview.ts` 的 `previewFileName()`：`name` → `path` 的 basename → `temp_download_url` / `temp_url` 的 pathname basename（URL 解码）；正式筛选用展开时 `post-resource.ts` 的 `resolveFileName()`（同一套规则）得到的候选名，`policy.resolveFiles` 取 `extensionOfFileName(按偏好选定、实际交付的版本名)`（见下方 2026-12-22 修复）。两者名字都没有扩展名（例如临时直链是 `/download/<id>` 且 API 没给 `name`/`path`）→ 扩展名 `''`，面板归在「其他」下、显示为「无扩展名」，只能勾「无扩展名」或「其他」选中它；文字内容是内部生成的 `content.<txt|html>`，按设置里的文字格式计。因此 URL 只是最后的文件名兜底来源，不是判断依据；不做内容嗅探。

### 后续调整：「自定义下载」命名、精简弹窗与记住选项的设置开关（同日）

- **入口文案**：按钮的 `title` / `aria-label`（i18n `downloader.download-options.button-label`）由「下载选项…」改为「自定义下载」（zh-Hant「自訂下載」、en `Custom download`），避免看起来像打开设置页；弹窗标题仍是「选择内容下载」。
- **去掉两块 UI**：顶部「N 篇帖子 · 预计 M 个文件」的 summary 行，以及「已沿用上次的选择 / 部分类型没有 / 都没有 → 已改为全部」的 notice 条。`DownloadOptionsRequest.postCount`、`downloadOptions.postCount`、`summaryText`、`noticeText` 一起删掉；`applyRememberedSelection()` 只返回选中的扩展名数组（不再产 notice），语义仍是「有缺失只选还在的、全没有就回到全部」。底部「已选 N / M 个文件」和按钮上的数量保留。
- **设置项**：下载器设置新增开关 `downloader.rememberDownloadOptions`（默认 `true`，label「记住上次的下载选项」，排在「同时下载帖子的文字内容」之后）。`readRememberedSelection` / `saveRememberedSelection` 在开关关闭时直接跳过（读视为无记忆 → 打开面板默认全选；确认也不回写），**不删除已有记录**，重新打开开关即可恢复。
- **通用命名**：上次选择的存储键 `downloader.lastFileSelection` → `downloader.lastDownloadOptions`，类型 `RememberedFileSelection` → `RememberedDownloadOptions`（当前字段仍只有 `categories` / `extensions`，以后的自定义下载选项继续往这个对象里加）。**不做旧键迁移**：核对 git 后确认这个功能全部在未提交的工作区里，HEAD（v1.13.0，最新 tag）不含任何 `lastFileSelection` 代码，用户从未拿到过旧键；只在开发机本地手动把旧值改写到新键即可。
- **文档**：`README.src.md` 特性行改为「自定义下载」并补充设置开关，`npm run readme` 重生成；AGENTS 的键名同步更新。
- **验证**：`npm run lint` / `typecheck` / `test`（31 个文件 / 269 个用例）`build` 通过；实机确认入口的 `title`/`aria-label` 为「自定义下载」、弹窗顶部 summary 与 notice 两块已消失；新增单测覆盖「开关关闭后不读取也不写入、已有记忆保留」。设置页开关没有在浏览器里点开验证（只能从脚本菜单进入），注册与绑定由 typecheck 保证。
- **设置说明再改**（同日答疑）：并没有另一份「默认选项」配置——无记忆时 `applyRememberedSelection(null, presentExts)` 就是全选本次出现的所有扩展名（等价于不限类型）。把含义不明的「重置为默认选项」改为「关闭后，自定义下载默认全选」（zh-Hant「關閉後，自訂下載預設全選」、en `When off, Custom download selects all by default`），三种语言同步。

---

## 2026-12-22：修复自定义下载按扩展名筛选时用错文字内容版本

用户要求检查「自定义下载」能否正确处理自动生成的 TXT 文字内容（把帖子 `content` 转成文件）。复查了文字内容从预览到筛选、交付的整条链路：只要设置「同时下载帖子的文字内容」选的是 TXT，预览会列出 `content.txt`，自定义下载勾 `txt` / 「文本」也会进 `extensions` 里，最终 `content.txt` 能保留并交付。

**但 `textContent: 'html'` 时有一处错位**：`post-resource.ts` 的内容候选固定把 `txt` 排在 `variants[0]`、`html` 排第二个，而 `policy.resolveFiles` 用 `candidate.variants[0].name` 做扩展名筛选。结果：

- 预览按设置显示 `content.html`，只勾 `html` 时正式筛选用 `variants[0]` 的 `txt` 比较 → 文字内容被误筛掉；
- 若本次恰好有真实 `.txt` 附件、用户只勾 `txt`，内容候选又会被保留，随后 `selectVariant` 却按偏好构造 `content.html` —— 交付的扩展名和用户勾的不一致。

**修复**（`policy.resolveFiles`）：先 `selectVariant(candidate, prefs)` 确定实际要交付的版本（仅按 id 选择，**不调用** `create()`，惰性构造不变），再用该版本的 `name` 取扩展名筛选；能力判定仍在其后，`create()` 只在最终保留时调用。丢弃提示的名字也改为该版本名。这同时覆盖同一原图/缩略图候选扩展名不同（如 `.jpg` / `.webp`）的情况。

**验证**：`policy.test.ts` 新增 3 条用例（txt 设置下只选 txt 保留 `content.txt`；html 设置下只选 html 保留且只选 txt 不保留 `content.html`；同一候选版本扩展名不同按其实际版本筛选），`npm test`（31 个文件 / 272 个用例）、`npm run lint`、`npm run typecheck`、`npm run build` 通过。已把新构建写入本地 VM 脚本 327。用户要的 TXT 本身在 v1.14.0 里可用（设置文字格式为 TXT 时）；本次修复针对 HTML 格式下的同源错位，随 **v1.14.1** 补丁版本发布。

---

## 2026-12-11：zip 交付的后续修复（下载 0 字节、改绑、手动入口）

上一版（[2026-12-10](#2026-12-10浏览器内置下载器新增下载为-zip-文件)）在 Pawchive 上做端到端验证后，修掉下面这些。

### 1. 下载 0 字节（`SERVER_BAD_CONTENT`）

**现象**：zip 打好、toast 也提示「压缩包已保存」，但 `D:\…\下载` 里没有文件；Edge 下载历史是 `interrupted / SERVER_BAD_CONTENT / received_bytes: 0`。

**根因**：交付后**立刻** `store.dispose()` 删掉了 OPFS 里的条目，而交给浏览器的 Blob 由这些文件支撑、浏览器是异步读取的——读到一半文件没了。

**修法**：
- 完整交付后只清空条目表（避免重复打包），暂存文件**延迟 10 分钟**再逐条 `store.delete(key)`；`dispose()` 会清空整个会话，只能用于 `pagehide`/旧会话清理，不能按任务调用（同会话可能有其它任务的条目）。
- 顺手加固 `saveAs()`：`revokeObjectURL` 从「下一个宏任务」改成 60 秒后，避免大 Blob 还没被读完就被回收（小文本文件无感）。

### 2. 从 fsa 任务改绑到浏览器下载器时没有打包

**现象**：已完成任务（fsa 下载）→ 切到浏览器内置下载器 → 「用当前下载器重新下载」→ 得到一个个散文件，zip 开关没生效。

**根因**：zip 交付只在 `BrowserDownloadProvider.download()` 里决定；改绑走的是引擎级的 `Task.rebind(transport)`，完全绕过 provider。

**修法**：把「改绑时用什么交付方式」做成**按引擎注册的扩展点**（[`providers/rebind-hooks.ts`](../src/modules/downloader/providers/rebind-hooks.ts)）：

- `release(task)`：被**从本下载器**改绑走之前收尾（浏览器实现里 `packager.abandon()` 丢弃打包暂存，并清掉任务的 `state.bundled` 标记）；
- `prepare(root)`：改绑**到本下载器**时准备交付方式（浏览器实现在「下载为 zip」开启时返回打包传输器，否则返回 `null` 用默认传输器）。

`engine.rebindTask()` 只按引擎 id 查这两个钩子，**代码里不再出现 `browser` / `zip`**；具体实现与 `prepareRebindTransport()` 都留在 `providers/browser/`。能力表与并发队列抽到 [`browser/common.ts`](../src/modules/downloader/providers/browser/common.ts)，避免 `main.ts` 与 `zip.ts` 循环引用。

### 3. 改绑策略调整：允许整棵树改绑

原来 zip 任务完全禁止改绑。现改为：

- **根任务**可以整棵树改绑（确认框本来就提示「进度会丢失」）；`rebindTask` 会先调用旧下载器的 `release` 钩子（浏览器实现里 `packager.abandon()` 丢弃条目、延迟清理暂存，并清掉 `state.bundled`），之后按新下载器逐个下载。
- **子任务**仍不提供改绑入口：单独换掉一个文件会让压缩包悄悄缺文件。

### 4. 手动打包入口的可用范围

- 「下载中（部分文件已完成）」可以手动打包（只读 `complete` 的条目，不会读到写了一半的文件）。
- **取消/移除的任务不再提供入口，并且会放弃暂存**（`ZipPackager.abandon()`）：用户取消就是不要这些文件了，不该继续占着缓存。放弃发生在传输层的 `abort` 里（仅当根任务 `intent === 'abort'`，单个文件停止不影响），条目数据延迟 10 分钟清理（可能还有已交付的下载在读取它）。
- 「重新下载」会重新写入同一条目 → `createWriter` 会**重新启用**打包并取消该条目的清理计时（**按条目单独计时**，否则复用同一任务 id 的新数据会在 10 分钟后被误删）。
- 全部成功交付后入口消失（条目已清空，内容都在已交付的 zip 里）——**这是设计**，要重来请用「重新下载」。

### 5. 两处 UI 修复

- 下载器下拉顺序错乱（aria2 → browser → fsa）：`Object.keys(providers)` 读 ESM 命名空间对象时**键按字母序枚举**。改用显式的 `PROVIDER_ORDER`（[`provider.ts`](../src/modules/downloader/types/base/provider.ts)）。
- 去掉 zip 开关上的「当前下载器不是浏览器内置下载器，此选项不生效」提示与禁用：设置项本来就在浏览器下载器的分组里，不需要再解释（顺带删掉三套语言里不再使用的文案）。

### 6. 验证

| 项目 | 结果 |
| --- | --- |
| `npm test` | 28 个文件 / **236** 个用例通过（新增：下载中手动打包、取消后手动打包、abandon 后不再打包、`prepareZipRebind` 开关两态） |
| `npm run lint` / `typecheck` / `build` | 通过 |
| Pawchive 端到端 | 6 条目 / 15.3 MB 的 zip，`Expand-Archive` 与 .NET `ZipFile` 均可打开；条目路径 = 模板目录结构、时间 = 帖子发布时间、含文字内容文件 |
| 浏览器实测（Pawchive，改绑路径） | fsa 下载同一帖子（6 项完成）→ 切到浏览器内置下载器 → 整棵树改绑：`outcome=done`、任务 `engine` 变 `browser`、`state.bundled` 变 `true`，随后自动保存 `Athelvarn Sketches.zip`（6 条目 / 15.3 MB，与直连 zip 一致） |

---

## 2026-12-10：浏览器内置下载器新增「下载为 zip 文件」

### 1. 问题

文件命名模板可以生成目录结构，但只有 FSA / aria2 真能建目录：

- 浏览器内置下载器走 `GM_download` / `saveAs`，浏览器会把文件名里的 `/` 压成 `_`，目录结构丢失；
- 手机上 FSA 写用户磁盘受限，aria2 又需要自建服务端。

于是「只有最基础下载方式可用」的设备拿不到带结构的一包文件——这正是这个功能要解决的场景。

### 2. 方案（刻意只属于浏览器下载器）

新增设置项 `浏览器内置下载器 → 下载为 zip 文件`（存储键 `providerSettings.browser.zip`，默认关）。开启后本次下载的所有文件不再逐个交给浏览器，而是把字节收进暂存，最后打成一个 zip 用一次 `saveAs` 交付。

| 层 | 改动 |
| --- | --- |
| [`providers/browser/zip-store.ts`](../src/modules/downloader/providers/browser/zip-store.ts) | 三级暂存：**OPFS → IndexedDB → 内存 Blob**，逐级探测降级。所有持久化数据都在本脚本命名空间下（OPFS `kemono-downloader/zip-staging/<会话id>/`、IDB `kemono-downloader.provider.browser.zip`），避免与站点代码冲突 |
| [`providers/browser/zip-writer.ts`](../src/modules/downloader/providers/browser/zip-writer.ts) | 自实现 **store-only** zip 写入器：CRC32、DOS 时间、UTF-8 标志位、局部头/中央目录/EOCD、上限守卫。不压缩、不支持 zip64 |
| [`providers/browser/zip.ts`](../src/modules/downloader/providers/browser/zip.ts) | `ZipPackager`（交付状态机）、`createZipTransport`（把叶子字节写进暂存而非落盘）、`downloadToBlob`（原生 fetch 流式 + GM 兜底）、`resolveZipName` |
| [`providers/browser/main.ts`](../src/modules/downloader/providers/browser/main.ts) | 注册开关（当前下载器不是浏览器内置时禁用并提示）+ `download()` 分支 |
| 框架（通用） | 新增任务状态 `finalizing`（「收尾中」）：`state.finalizing = { label, total, finished }` 由下载器自报，派生 `progress` 直接呈现 |

**交付规则**（经过多轮讨论后定稿）：

- **只有整棵树全部成功时自动打包**；有文件失败时不自动产出任何 zip（避免反复全量重打 + 反复触发浏览器下载）。
- 失败后可从任务的「更多」(⋯) 菜单**手动**打包当前已成功的部分（部分包）。
- 重试补齐成「全部成功」后**自动再打包一次完整包**并覆盖同名，然后清空暂存。
- 取消/移除任务不产出、清空暂存；`重新下载` 会重新写入暂存，再次全部成功时又会自动打包。

**为什么新增的是通用的 `finalizing` 而不是 `packing`**：打包是浏览器下载器的内部功能，不能为它往主框架里塞一个专用状态。框架只提供「下载结束后的收尾阶段 + 进度 + 提供方自报的名字」，将来 aria2 做分片合并、fsa 做校验都能复用；`packing` 这个词只出现在浏览器下载器内部。

**其它关键取舍**：

- 条目时间 = 该文件所属资源的 `meta.Timestamp`（Kemono 系即帖子发布时间）→ DOS 时间（本地时区、2 秒精度、越界夹取）；这样解压出来看到的是帖子时间，而不是 1980 或下载时刻。
- **不压缩**（store 方法）：图片/视频本来压不动，省掉 `CompressionStream` 依赖与等级设计，也让尺寸/CRC 可以在写头之前算好（不需要 data descriptor）。
- 打包进度写 `state.finalizing` 并走现有进度条，**不用 toast 表达进度**（toast 只做结果通知）。
- zip 任务（含其子任务）**禁止改绑**下载器：产物是浏览器内合成的单个文件，换下载器只能退化成逐个下载、静默丢掉压缩包。
- **交付后不能立刻删暂存**：交给浏览器的 Blob 是由暂存文件（OPFS/IDB）支撑的，浏览器异步读取它。完整交付后先清空条目表，但**延迟 10 分钟再逐条删除**；`dispose()`（清空整个会话）只在 `pagehide` 与清理旧会话时使用，否则会误删同一会话里其它任务的条目。
- 内存：条目字节不进 JS 堆（OPFS/IDB）或只以 Blob 引用存在（内存兜底）；打包时用 `blob.stream()` 逐块算 CRC，不构造巨型 `ArrayBuffer`。

### 3. 边界（没有解决的）

- **上限**：65535 条目 / 单条目与总量约 2 GiB（zip 非 zip64 + 浏览器 Blob 的现实上限）。超限报错并提示分帖下载，任务状态不变。
- **暂存占用**：任务在列表期间占用 ≈ 原始数据大小的存储；完整交付 10 分钟后自动释放（见上），移除/取消由 `pagehide` 与下次启动的旧会话清理兜底；`pagehide` 时还会整会话 `dispose()`；启动清理**24 小时前**的旧会话（OPFS 目录名、IDB 键里都带时间戳，多标签页安全）。
- **打包失败**（超限/暂存读取失败/保存被拒）只弹错误 toast 并保留暂存，根任务状态不变——用户可以用菜单再打包一次；没有把打包失败标成任务 error（那需要任务→打包器的耦合）。
- **GM 兜底仍是一次性拿整包**：脚本管理器从扩展发起请求不受 CORS 限制，但进度回调不可靠（部分管理器只在 `onreadystatechange` 回调），无法保证真流式。原生 fetch 路径是流式的；这条兜底路径的内存上限由管理器决定。
- **手动入口只到整包粒度**：没有「单独保存某个文件」「只打某个子任务」。
- **不做断点续传 / 跨会话恢复任务**：暂存虽然持久化，但任务只存在于内存，重开页面不会恢复。

### 4. 验证

| 项目 | 结果 |
| --- | --- |
| `zip-writer.test.ts` | 12 个用例：往返（名字/CJK UTF-8 标志/内容/顺序）、CRC32 已知值、DOS 时间与越界夹取、0 字节条目、可复现字节、进度单调、取消、三类上限 |
| `zip-store.test.ts` | 11 个用例：内存后端读写/覆盖/删除/dispose 后可复用、三级后端的探测顺序与降级、会话缓存、过期会话判定 |
| `zip.test.ts` | 13 个用例：`resolveZipName` 6 条、交付状态机（全成功自动 / 失败不自动 / 手动部分包 / 补齐后再自动 / 取消不产出）、撞名 ` (2)`、路径规范化、`saveAs` 期间处于 `finalizing` 状态、交付后清空暂存 |
| `task-state.test.ts` | 新增 2 条：收尾进度覆盖派生状态与进度数值、取消优先于收尾 |
| `npm test` | 28 个文件 / 231 个用例通过 |
| `npm run lint` / `typecheck` / `build` | 通过 |
| 浏览器实测（Pawchive） | 打开下载为 zip → 点击帖子下载 → 任务行「正在生成压缩包」→ 自动保存 `Athelvarn Sketches.zip`（15.3 MB / 6 条目）。用 `Expand-Archive` 与 .NET `ZipFile` 都能打开：条目路径是模板渲染出的目录结构（`769147 - The Weekly Roll/177826323 - Athelvarn Sketches/1.txt…6.jpg`）、条目时间 = 帖子发布时间、`1.txt` 是文字内容、JPEG 头 `FF D8 FF` 正常、`CompressedLength == Length`（store 不压缩） |
| 踩到的坑（已修） | 首次实测下载 0 字节、Edge 下载历史记 `interrupted / SERVER_BAD_CONTENT`：交付后立刻 `store.dispose()` 删掉了支撑 Blob 的暂存文件。改为清空条目表 + 延迟 10 分钟逐条删除；另外把 `saveAs()` 的 `revokeObjectURL` 从「下一个宏任务」改成 60 秒，避免大 Blob 还没被读完就被回收 |
| 浏览器实测 | OPFS `getDirectory` + `createWritable` + `getFile().stream()`、`CompressionStream('deflate-raw')` 在 Edge 158 上可用（本功能只用前者） |

---

## 2026-12-06：FSA 下载前做一次真实写探测

### 1. 问题

`fsaTransport.run` 原来只用 `ensurePermission()`（内部是 `queryPermission()`）判断目录/文件句柄能不能写。这只反映**浏览器记录**的授权状态，检测不到磁盘层面的变化：

- 卷被挂载成只读（U 盘写保护、网络盘转只读、系统修复后只读挂载）；
- 下载目录被移动/删除；
- 系统级授权被收回（macOS TCC、组策略）。

这些情况下 `queryPermission` 仍然返回 `granted`，只有真正落盘才报错。原来的失败点在 `createWritable` / 首次 `write` / 最后的 `close`：大文件下载几十分钟，等到最后一步才发现写不进去，代价太大。

### 2. 方案

新增 [`providers/fsa/probe.ts`](src/modules/downloader/providers/fsa/probe.ts) 的 `verifyDirectoryWritable(dirHandle)`：在目标文件所在目录里用随机名创建 `.kemono-write-probe-xxxxxx`，`createWritable({keepExistingData:false})` → 写 1 字节 → `close()`（提交交换文件）→ `removeEntry`。覆盖“建句柄 / 建写入流 / 写入 / 提交 / 删除”整条真实写路径。

`fsaTransport.run` 在 `ensurePermission` 之后、`fetch` 之前调用它（用新增的 `getParentDirectoryHandle()` 取目标文件所在目录）。失败时抛原始 `DOMException`，由 `classifyError` 归类：

| 异常 | 归类 | 用户看到的文案 |
| --- | --- | --- |
| `NotAllowedError` / `SecurityError` | `permission` | 文件访问权限被拒绝 |
| `NotFoundError` | `fs` | 本地文件读写失败 |
| `QuotaExceededError` | `quota` | 存储空间不足 |

探测文件删除失败**不**判失败（能写不能删也算可写）。写入与提交都失败时保留写入阶段的原始错误，不让 `close()` 覆盖原因。

### 3. 边界（没有解决的）

- **磁盘写满**：探测只写 1 字节，查不出剩余空间（FSA 没有剩余空间 API）；大文件仍可能在 `write()` / `close()` 阶段失败，中途失败会留下部分文件（`createWritable({keepExistingData:false})` 提交时写入已写内容）。
- **目录被删除**：其实更早就挂了——`getFileHandleRecursive(create:true)` 建文件时抛 `NotFoundError`，不需要探测兜底。
- **探测有成本**：每个文件任务多一次 create+write+close+remove。单文件几毫秒；一个帖子几百个文件时是秒级开销。目前不做缓存（正确性优先），如果实测觉得慢，再按“目录路径 + TTL”加缓存。
- **不替代下载后的完整性校验**：服务端提前断开但 HTTP 200 的截断，探测查不出来（那是长度校验的事，未实现）。

### 4. 验证

| 项目 | 结果 |
| --- | --- |
| `probe.test.ts` | 6 个用例：正常路径、写入失败、提交失败、双失败取写错误、建流失败、删除失败不判失败 |
| `npm test` | 24 个文件 / 185 个用例通过 |
| `npm run typecheck` / `npm run lint` | 通过 |
| 浏览器实测 | 待做：把下载目录设成只读（`icacls <dir> /deny "%USERNAME%":(W)`）后下载，应在发请求前就失败 |

### 5. 失败后的修复入口（重新选目录并重试）

**问题**：探测生效后，用户能看到「文件访问权限被拒绝」，但不知道下一步要“重新授权/重新选目录”；而且这类错误是 `retryable: false`，右键重试、一键重试都会跳过它，等于把人卡死。

**做法**（不是给 fsa 打的补丁，而是给所有引擎留的缝）：

| 层 | 内容 |
| --- | --- |
| `types/base/recovery.ts` | `TaskRecovery { id, label, title, message, acceptLabel, run(): Promise<boolean> }`——传输层只描述“能修什么、按钮叫什么”，不关心谁展示 |
| `types/base/transport.ts` | 新增可选方法 `recover?(task, error)`：返回 `null` 表示这个错误用户修不了 |
| `types/base/events.ts` | `taskEvents`（mitt）：文件任务**落定为最终失败**（不会再自动重试）时广播 `{ task, error }` |
| `providers/fsa/main.ts` | `recover` 对 `permission` / `fs` 返回「重新选择下载目录」；`run()` 的第一个 `await` 就是 `requestNewHandle()`（`showDirectoryPicker` 需要瞬时用户激活，中间不能先 await 别的） |
| `gui/task-recovery.ts` | 全局提示状态（与 `taskConfirm` 同样的 host 机制）+ 60s 去重：同一“引擎+错误类别+动作”整批失败只打断一次 |
| `gui/components/TaskRecoveryDialog.vue` | 展示标题/说明/两个按钮；修好后重试**同引擎、同错误类别**的失败文件（`retryOnce(false, true)`，绕开 `retryable: false`）。**选完目录立刻关弹窗**并 toast「正在重试 N 个文件」，重试在后台跑——不要 `await` 整批重试再关窗，目录选好就已经完成了 |
| `gui/components/TaskMenuHost.vue` | 同一动作也在「更多」菜单里，用户关掉提示后仍能找回入口 |

**为什么不用 `retryFailed()`**：它默认跳过 `retryable: false` 的单元，而权限/文件系统错误正好都是这类，等于什么都不做。

**去重的取舍**：60 秒窗口内自动提示一次；关掉后不会立刻再弹，但菜单入口一直在。修复成功后 `resetPrompted()`，之后再失败会重新提示。

### 6. 验证（修复入口）

| 项目 | 结果 |
| --- | --- |
| `task-recovery.test.ts` | 状态 + 去重：请求/关闭、时间窗内只提示一次、不同原因互不影响、`resetPrompted` 后重新提示 |
| `file-task.test.ts` | 新增：落定为不可重试失败时广播一次 `error` 事件（`kind: permission`、`retryable: false`） |
| `npm test` | 25 个文件 / 191 个用例通过 |
| `npm run typecheck` / `npm run lint` | 通过 |
| 浏览器实测 | 只读目录失败后弹「下载目录无法写入」，点「重新选择目录并重试」→ 系统目录选择器 → 选回原目录即重试失败文件；取消则提示「未更改下载目录」 |

### 7. 发布 v1.12.1

- 版本 bump 提交 `3585d64`（`chore: bump version to 1.12.1`），tag `v1.12.1`。
- Release 资产 5 个齐全：`user.js` 1627859 B、`greasyfork.user.js` 1432558 B、`min.user.js` 880678 B、`meta.js` 2579 B、`script.user.js` 1432558 B。
- **第一次**带上「自上个 tag 以来的提交清单」：正文由 `Compose release body` 拼装（构建信息 + 产物说明 + 提交列表 + GitHub 的 Full Changelog 链接）。
- CI #8（Node 22/24）、构建 #169（main）、#170（tag）均通过。

## 2026-12-05：发布 v1.12.0（补 CI 门禁 + Release 自动变更日志）

### 1. 为什么

`build-and-release.yml` 只做构建和发布：`npm run build` 内含 `vue-tsc -b`，所以**类型检查在 CI 里有**，但 `eslint` 与 `vitest`（23 文件 / 179 用例）一直只靠本地自觉，PR 层面没有任何门禁。另外 Release 正文是写死的模板，末尾那句「变更日志：请查看提交历史」等于让用户自己去翻 commit。

### 2. 改了什么

| 文件 | 改动 |
| --- | --- |
| `.github/workflows/ci.yml`（新增） | push `main`/`master`、`pull_request`、手动触发时跑 `lint` → `typecheck` → `test`；同一 ref 的新推送取消上一次未完成的运行 |
| `.github/workflows/build-and-release.yml` | tag 发布步骤加 `generate_release_notes: true`：构建信息在前，GitHub 自动生成的提交清单追加在后；删掉「请查看提交历史」；构建号改用 `date -u`，并额外输出可读的 `build_time`（原模板把构建号当构建时间打印了两遍） |

`action-gh-release` 的行为已核对：`body` 与 `generate_release_notes` 同时给出时，**body 在前、自动生成内容在后**（README 的 `generate_release_notes` 说明）。

### 3. 发布顺序（本次起固定为这个流程）

1. `npm version x.y.z -m "chore: bump version to %s"` —— 一次完成：改 `package.json` + `package-lock.json`、提交、打 `vx.y.z` tag
2. `git push origin main` → 等 CI 绿（push `main` **只构建、不发 Release**）
3. `git push origin vx.y.z` → 构建 → 建草稿 Release → 传 5 个资产 → 发布 → 触发 GreasyFork webhook

**必须先 main 后 tag**：tag 触发的构建若失败，会留下指向坏提交的 tag，重发要删 tag 和 Release。

### 4. 验证（发布前，本地）

| 项目 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm run lint` | 通过 |
| `npm test` | 23 个文件 / 179 个用例通过 |
| `npm run build` | 通过 |

### 5. 第一次 CI 失败：Node 20 没有 `Promise.withResolvers`

首次推 `main`（`63dff6f`）后，新加的 CI 在 `Test` 步骤失败，`Lint` / `Typecheck` 都通过。原因不在测试逻辑，而在 Node 版本：

- 代码与测试大量使用 `Promise.withResolvers`（`task.ts`、`network-utils.ts`、`bulk.test.ts`、`file-task.test.ts` 等），**该 API 从 Node 22 才有**；
- 两个工作流原本都写死 `node-version: '20'`，而本地是 Node 24 → 本地全绿，CI 一到 `npm test` 就 `Promise.withResolvers is not a function`；
- 构建工作流一直没暴露它，是因为 `vite build` 只打包、不执行运行时代码。

修法是把工具链版本对齐，而不是回退代码：CI 改为 **Node 22 / 24 双版本矩阵**（22 = 声明下限，24 = 本地开发版本），`build-and-release.yml` 同步升到 24，`package.json` 补 `engines.node: ">=22"` 把这个下限变成契约。

### 6. Release 正文：GitHub 的自动说明不够用

`generate_release_notes` 是生效的（v1.12.0 的 Release 末尾有 `**Full Changelog**` 链接），但**它只统计 PR**。本项目提交直接进 `main`，没有 PR，所以「变更日志」区是空的——和原模板「请查看提交历史」差别不大。

于是补了一步 `Compose release body`：`git describe --tags --abbrev=0 HEAD^` 取上一个 tag，`git log --no-merges --pretty='- %s' "$PREV..HEAD"` 拼出提交清单，连同构建信息、产物说明、安装说明写成 `release-body.md`，再用 `body_path` 交给 `action-gh-release`；`generate_release_notes` 保留，只为拿 compare 链接。

生成脚本在 WSL（Ubuntu 24.04 + 仓库真实 git 历史）里跑过一遍：正确识别上一个 tag 为 `v1.11.5`，输出了 30 条提交。**注意 v1.12.0 已经用旧正文发布，这一步只对下一个版本生效。**

## 2026-12-03：任务与 provider 解耦（进行中）

方案见 [`design/provider-decoupling.md`](./design/provider-decoupling.md)。目标：任务不再与 provider 实例强绑定，一份列表可混合不同下载器，切换只影响新任务。

### 已完成

| 阶段 | 内容 | 提交 |
| --- | --- | --- |
| 0 | 抽出 `TaskStore`：任务列表、`removeTask`/`retryTask`/`retryFailed`/`activeBulkRetry` 归其所有；provider 改为委托，可注入共享 store | `d70e87c` |
| 2a | `task.provider` → `task.engine`（任务树创建时钉住，切换设置不影响已有任务）；任务行显示下载器徽标（子任务沿用父任务引擎，不重复显示） | `32b50cb` |
| 1 | 抽出 `Transport` 接口；三个 provider 的叶子实现改为传输器（`fsaTransport`/`browserTransport`/`aria2Transport`），新增具体类 `FileTask` 委托执行，aria2 句柄进 `AttemptContext` | `9bce7ab` |
| 3 | 热切换：设置变化只替换“当前默认下载器”，已有任务继续用原引擎；移除 `reload` 提示并更新三语言说明 | `823ffc6` |
| 2b | 能力模型拆成 primitive：`download/save/delete/pause/concurrency`；`Feature` 由能力派生（`FEATURE_CAPABILITY` 单一映射）；候选按写入通道（`kind`）过滤；aria2 不声明 `save` | `0f2a543` |
| 4 | 策略层：新增 `policy.ts` 的 `resolveFiles`（偏好 → 能力 → 选中 + 丢弃原因）；`FileSpec` 增加 `role`；适配器不再读 `noCoverFile`，封面候选交给策略层过滤 | `3507677` |
| 5 | 丢弃项 UI 提示（任务行「已跳过 N 项」+ 悬停文件名）；`DropReason`/`DroppedFile` 记录到 `TaskRuntimeState`；偏好改为框架注入 `ExpandFn` 与 `SiteAssets.fullFile`；适配器不再直接读 storage（`3dd192b`） | `3b4e796` |
| 6 | 「用当前下载器重新下载」：`engine.ts` 暴露 `currentEngine`/`getTransport`，`FileTask.rebind` 支持改绑引擎，任务菜单 + 确认框 | `9b6612b` |
| 7 | 候选 variants 模型：`FileCandidate { role, kind, variants }`；`textContent` 的 txt/html 与 `downloadOriginalImage` 的缩略图/原图都由策略层选择；`fullFile` → `fullFileVariants`，`ExpandFn`/`SiteAssets` 去掉 `preferences` | `9829523` |
| 8 | 容器级改绑：`BaseResourceTask.rebind` 换引擎并重建本层文件任务（复用已展开资源、不重新请求 API）；`rebindTask` 统一入口；子任务徽标；`task.engine` 移入响应式 state | `58e403c` |

### 容器级改绑（阶段 8）

**问题**：「用当前下载器重新下载」只对文件叶子生效。一个 aria2 创建的帖子任务，用户切到 fsa 后只能逐个文件改绑；如果当初被能力过滤掉了 `content.txt`，那些文件连叶子都没有，改绑也无从下手。

**关键观察**：阶段 7 之后，候选（`resource.files`）只依赖站点数据，**引擎能力只在 `resolveFiles` 这一步参与**。因此换引擎不需要重新请求 API——同一个 `Resource` 用新能力重跑一次 `resolveFiles` 就能得到新引擎下的文件列表。

**做法**：只换执行层，不动资源层。

```ts
// BaseResourceTask.rebind(transport)
interrupt()                                  // 打断在途展开/传输
await abort(false)                           // 用旧传输器级联清理，不删文件
await init.catch(...)                        // 等仍在进行的展开收尾，避免交错
applyTransportRecursively(transport)         // engine/capabilities/叶子工厂，递归子资源
  └─ rebuildFileTasks()                      // 本层按新能力重跑 resolveFiles（编号随之变化）
reset()                                      // ready → 只重置子任务，不重新展开
await run()
```

- **展开为什么不重来**：资源数据还在内存里，`reset()` 对 `phase='ready'` 只重置子任务；只有“展开失败过”或“正在展开”的子资源会被打回 `init` 自行重展——和普通「重新下载」完全同一条规则，没有新增判断；
- 子资源任务对象原地保留（不重建整棵树），只有文件任务重建；
- `createFileTaskFactory(transport)` 抽出来给三个 provider 与改绑共用，避免“工厂指向旧引擎”；
- 决策：**已下载的文件也全部重下**（与文件级改绑语义一致），旧引擎目的地的文件不删除。

**顺带修掉的坑**：`task.engine` 原本是 `markRaw` 实例上的普通字段，Vue 不会追踪——改绑后徽标和菜单项不会更新。现在 `engine` 放进响应式 `state`（`BaseTask` 用 getter/setter 保持 `task.engine` 的读写写法不变），徽标与「用当前下载器重新下载」菜单项能立即反映。

**徽标规则**：根任务恒显示；子任务只在 `engine !== parent.engine`（即被单独改绑过）时显示，避免正常子树每行重复标注；徽标带悬停说明「此任务使用的下载器」。

### 脚本菜单按需显示（2026-12-04）

「一键重试」原本常驻脚本菜单，即使没有任何失败任务也在，点了才弹一句“没有失败任务”。现在改为：**没有可重试的失败单元时根本不注册这个菜单项**（自然也就从菜单里消失）。

- `registerLocalizedMenuCommand` 新增可选 `visible` 访问器：脚本菜单没有“禁用”能力，所以用注册/注销实现；内部 `watch` 该访问器读取的响应式状态自动切换；
- 语言切换的“整体重注册”循环会跳过隐藏项，菜单顺序保持不变；
- 判定口径与 `retryFailed` 一致（新增 `TaskStore.hasRetryableTargets()`，经 provider 暴露）：失败项**全都不可重试**时也不显示——否则菜单项会出现、点了却什么都做不了；
- 菜单处理器里保留一次同样的校验，覆盖“菜单已打开、失败项刚好被重试完”的竞态；
- 可见性访问器抛错时按“可见”处理，避免一个坏判断把菜单项永久藏起来。

**验证**：`npm test` 23 个文件 / 176 用例通过（新增 `utils/helpers/menu.test.ts` 5 例、`hasRetryableTargets` 5 例）；typecheck / eslint / build 通过。实机安装待补（见下方「验证」里的说明）。

### 改绑前的通道校验（2026-12-04，用户实测反馈）

**问题**：文件级改绑只判断“引擎不同”，没判断“目标引擎能不能做这个文件”。用户把 fsa 下好的 `content.txt` 用「用当前下载器重新下载」改绑到 aria2 后，aria2 传输器里那段“内存资源回退到浏览器保存”的兜底被命中，于是 **aria2 引擎下用浏览器把 txt 下载了**——既违反能力表（aria2 没有 `save`），也让用户以为 aria2 支持了。

**改法**（三层，任何一层单独都能挡住）：

1. `canRebindWith(task, capabilities)`（`types/base/task.ts`）：文件任务要求目标引擎支持 `target.kind`；资源任务恒可（文件列表会按新能力重新解析，不支持的项本来就不会生成子任务）；
2. `FileTask.rebind` / `BaseResourceTask.rebind` 改为返回 `boolean`：文件任务在 `rebind` 内部再校验一次，不通过就不换引擎、不启动；`rebindTask` 返回 `RebindOutcome`（`done` / `same-engine` / `unsupported` / `unknown-engine`）；
3. 菜单在**弹确认框之前**校验：不支持直接 toast「{引擎} 无法处理这个文件…已取消改绑」（`$rebindUnsupported`，三语言），不再让用户白确认一次。

**同时删掉 aria2 的浏览器保存兜底**：那才是“不该发生的事悄悄发生”的根源。现在 aria2 收到 `save` 目标会明确抛 `unsupported`（不可重试），能力表因此不再是谎言。

**验证**：`npm test` 23 文件 / 179 用例（新增：文件任务改绑被拒、`canRebindWith` 两种任务类型）；typecheck / eslint / build 通过；实机（Pawchive，当前引擎 aria2）正常下载完成 1 项，证明移除兜底没有影响 `download` 路径。toast 分支的实机复测需要“fsa 建的任务 + 当前引擎 aria2”这一组合，待用户按原步骤复跑确认。

### 用户文案去掉内部术语（2026-12-04，用户反馈）

用户指出：**改绑/绑定/引擎/子树/Provider 这些是我们的内部词，用户脑子里没有这些概念**。他看到的只是“我上次用 A 下载了这个资源，现在想用 B 下”。同理内部叫 Provider，用户只知道“下载器”。

**关键区分（第一次改错了，已修正）**：要去掉的是“术语”，不是“正式感”。**不等于把话说得口语化**。

- ✅ 去掉术语：「整棵子树」→「该任务及其包含的所有文件」；「已取消改绑」→ 不复存在；
- ✅ 说清具体限制：「无法处理这个文件（不支持保存文字内容一类的本地数据）」→「不支持直接下载文字内容」；
- ❌ 只是改语体（已回退）：「此任务使用的下载器」→「这个任务用的下载器」——这句本来就没有术语，改它等于降低专业度。

最终文案：

| 位置 | 改前 | 改后 |
| --- | --- | --- |
| 改绑被拒的提示 | `Aria2 RPC 无法处理这个文件（不支持保存文字内容一类的本地数据），已取消改绑` | `Aria2 RPC 不支持直接下载文字内容，该文件无法用当前下载器重新下载`（按文件类型分两条：文字内容 / 文件下载） |
| 确认框正文 | `整棵子树都会用新下载器从头下载，文件保存到新下载器的目录；若新下载器支持的项不同，文件数量与编号也会变化` | `该任务及其包含的所有文件都会使用新下载器从头下载，文件将保存至新下载器的目录；不同下载器可下载的内容不同，下载的文件数量与编号可能发生变化` |
| 徽标悬停 | `此任务使用的下载器` | **不变**（保留原正式措辞） |
| 英文（历史遗留） | `Provider` / `The current provider…` / `Provider: Aria2` | `Downloader` / `The current downloader…` / `Downloader: Aria2`（英文原本把内部词漏给了用户，与中文「下载器」统一） |

**沉淀为规则**：`.continue/rules/i18n.md` 末尾新增「用户文案用词规则」，第一条就是「去术语 ≠ 去正式感」，并给出对照表（改绑→用下载器重新下载、引擎/Provider→下载器、子树/通道/候选/策略/变体→任务/文件…）；`AGENTS.md` 的编码规范一节指向它。键名/注释/日志不受此约束，只有字符串值受影响。

### 候选 variants 模型（阶段 7）

**问题**：阶段 5 只是把偏好“传进去”，选择动作仍在适配器里（`formatContentText`/`formatContentHTML` 二选一、`fullFile` 内部决定缩略图还是原图）。适配器仍然知道偏好，因此仍可能按偏好裁剪产出（如 `textContent='none'` 时不产生 content 候选），策略层的判定沦为兜底。

**改法**：候选不再携带“已选好的结果”，而是携带多个版本，由策略层挑一个。

```ts
interface FileVariant { id: 'default' | 'txt' | 'html' | 'thumbnail' | 'original'; name: string; create(): FileSpec }
interface FileCandidate { role?: FileRole; kind: 'download' | 'save'; variants: FileVariant[] }
```

- `kind` 提到候选层：同一候选的各版本不会改变写入通道，因此能力判定无需先构造版本；
- `resolveFiles` 变成三步：偏好（要不要）→ 能力（能不能）→ 版本（哪个）；偏好版本缺失时按 `default → thumbnail → original → txt → html` 退让（“要原图但没有原图”退到缩略图，视频只有 `default` 总能命中）；
- `SiteAssets.fullFile` → `fullFileVariants(file, data): { default?, thumbnail?, original? }`，站点只拼 URL；
- 文字内容同时给出 `content.txt`/`content.html` 两个版本；
- `ExpandFn` 去掉第三个参数 `preferences`：适配器在类型层面就无法按偏好裁剪产出（阶段 5 的注入被此模型取代）；
- `FileSpec` 去掉 `role`（角色只属于候选，最终文件不需要）。

**惰性构造**：`create()` 只在被选中时调用 —— `formatContentText` 需要往 `document.body` 插一个 div 读 `innerText`（一次 DOM 解析），若两种格式都急切构造，就会为没选中的格式付代价、在无 DOM 环境下直接抛错。`name` 单独给出，丢弃提示不需要构造文件内容。

**顺带修掉的两处语义问题**：

- `resource.available` 不再受用户偏好影响（只看附件/封面是否全都拿不到可用版本）——“是否仅预览”是站点事实，与偏好无关；
- 完全没有文字的纯文件帖不再产生空内容候选（以前 `textContent≠none` 时会存一个 `content.txt`）。

**取舍**：站点测试从“断言最终 URL”改为“断言候选与版本”，选择逻辑由 `policy.test.ts` 覆盖，另加一个适配器+策略层联动用例（`pawchive.test.ts`）防止两层脱节。

**后续修正（跳过提示的语义）**：阶段 7 落地后，aria2 用户每篇帖子的任务行都会多一行「已跳过 1 项（当前下载器不支持）」——因为文字内容候选存在、而 aria2 无 `save`。但设置页在这种情况下已经把「同时下载帖子的文字内容」禁用、并把选择框显示成「不下载文字内容」，用户的有效预期就是“不会有这个文件”，再逐行提示等于噪声。

改法：`resolveFiles` 先用 `effectivePreferences()` 把**引擎做不到的偏好**归为“不要”（`featureSupported(capabilities, 'textContent')` 为假时视作 `textContent='none'`，复用 `FEATURE_CAPABILITY` 的单一映射），因此这类丢弃记成 `preference` 而不是 `engine-capability`，不再触发提示。`engine-capability` 仍保留给“偏好解释不了的能力缺口”（如某引擎不支持 `download`），提示机制不删。这样 `DropReason` 的语义也更实在：`preference` = “用户的有效预期里本来就没有这个文件”。

### 能力模型（新增决策）

- **能力（primitive）**：`download`（URL→文件）、`save`（内存→文件）、`delete`、`pause`、`concurrency`，由传输器声明；
- **功能（feature）**：`textContent` / `abortFiles` / `pause` / `concurrent`，只用于设置界面，由 `FEATURE_CAPABILITY` 从能力派生；
- **偏好（preference）**：用户要不要/要哪个版本（文字内容与格式、封面、原图），与能力无关；只由策略层读取（`readDownloadPreferences()` + `resolveFiles`），适配器既不读也不接收；
- 候选过滤只看写入通道：`candidate.kind` 必须在引擎能力内。aria2 明确**不声明 `save`**（`saveAs` 只会存到浏览器下载目录，不属于 aria2 服务端保存），因此文字内容文件被过滤、附件编号从 1 开始。

### 顺序调整说明

设计文档里 Transport 抽象排在 engine 标识之前。实际先做 engine 重命名与徽标，原因：

- 纯机械替换（字段改名 + 徽标），不改变执行路径，风险最低；
- Transport 抽象会直接使用 `task.engine`，先把标识落地可以减少一次返工；
- 徽标是用户可见收益，尽早可用。

### 下一步

- 混合列表的 UI 增强（按下载器筛选/分组）——目前仅数据层支持 + 任务行徽标；
- 容器级改绑（连同 `fileTaskFactory` 一起替换）；目前「用当前下载器重新下载」只支持文件任务。

### 验证

- `npm test`：23 个文件 / 179 个用例通过（新增 `file-task.test.ts`、`capabilities.test.ts`、`policy.test.ts`、`task-rebind.test.ts`、`gui/utils.test.ts`、`utils/helpers/menu.test.ts`，以及 `tests/helpers/candidates.ts`）；
- `npm run typecheck`、`eslint`、`npm run build` 通过；
- 实机（aria2）：合成请求 `content + attachment + cover` → 子任务为 `1_a.jpg`、`2_cover.png`，文字内容被能力过滤；测试任务已清理。
- 脚本已写入 Violentmonkey（id 327）并在页面确认加载（5 个 Shadow 宿主）。
- 阶段 7 实机复核（post `9998726`）：页面加载 5 个 Shadow 宿主、无新增报错；点「下载」后任务树正常创建（`resolveFiles` + 版本构造 + 传输器派发均未抛错）。本机 aria2 守护进程未运行，因此下载本身失败（任务行显示错误、页脚「失败任务 1 个 · 失败文件 1 个」），**未**观察到最终文件名与下载 URL；这两点由单测（站点候选/版本、策略选择、适配器+策略层联动）覆盖。
- 跳过提示修正实机复核（同一 post，aria2）：任务行变为 `「湿気」原寸サイズ · Aria2 RPC · 下载中 共 1 项，已下载 0 项`，**不再出现**「已跳过 1 项（当前下载器不支持）」（文字内容被 `preference` 丢弃）；随后取消并刷新页面清理任务。
- 阶段 8 实机复核（同一 post，aria2）：页面加载正常、任务行徽标带新悬停说明「此任务使用的下载器」；「更多」菜单为 `重新下载 / 移除下载任务`——**没有**「用当前下载器重新下载」，因为该任务引擎（aria2）与当前默认引擎一致，符合 `canRebind` 的判定。
- 阶段 8 的**跨引擎**实机验证未完成：设置面板只能从用户脚本管理器的菜单命令（`kd-settings`）打开，Playwright 无法点击浏览器扩展 UI，因此在页面内无法切换默认引擎制造“引擎不一致”。容器改绑（不重新展开、能力重算、递归子资源）与文件级改绑由单测覆盖，徽标/菜单判定由 `gui/utils.test.ts` 覆盖。**需要用户手动复核一次**：切到另一个下载器 → 任务行「更多」→「用当前下载器重新下载」→ 确认整棵子树重下、徽标变为新引擎。
- 「脚本菜单按需显示」的实机安装未完成：Violentmonkey MCP 连接已断开（只有 `vm_status` 可用），构建产物（`dist/kemono-downloader.user.js`）已生成但未写回脚本 id 327。需要用户在 `https://violentmonkey.github.io/mcp_connect.html?port=5678&token=…` 重新授权后再写入并刷新页面复核：没有失败任务时脚本菜单里应看不到「一键重试」，出现可重试失败后自动出现。
- `FileTask.rebind` 由单测覆盖（切换 engine 与 transport 后下一次运行走新传输器）；菜单点击交互未做实机点击验证。

---

## 2026-11-30 ~ 2026-12-02：下载器状态机 / 重试体系重构 + GUI 修复

**基线**：`12a3656`（1.11.5）。本轮改动全部在未提交的工作区中，未升版本号。

### 1. 背景

用户反馈两类问题：

1. 创建者页批量下载时，子任务永远停在「排队中」，没有任何报错；
2. 重试/错误展示语义混乱：错误文案是原始英文、父任务显示子任务错误、重试次数与“一键重试”行为不符合直觉。

排查后发现根因不止是 UI：**容器状态有多个写入者、错误没有分类、重试没有统一策略**。于是做了一轮结构性重构，再逐个修 GUI 问题。

### 2. 结构性改造（新文件/新机制）

| 机制 | 位置 | 说明 |
| --- | --- | --- |
| 状态派生 | `types/base/state.ts` | 容器状态只由子任务派生（`deriveContainerStatus`），优先级：取消 > 自身展开失败 > init/expanding > 暂停 > 未开始 > 有活动子任务 > 有错误 > 全部完成 |
| 错误分类 | `types/base/classify.ts` | 任意异常收敛成 `TaskError { kind, retryable, httpStatus, retryAfterMs, message }` |
| 重试策略 | `types/base/retry.ts` | 指数退避 + 抖动 + `retryAfterMs` 优先；`waitForRetry` / `cancelRetry` / `cancelRetrySubtree` |
| 一键重试 | `types/base/provider.ts` | `retryFailed()` 返回 reactive 报告 + 可取消句柄；同一时刻只允许一个批量重试 |
| 状态→UI 注册表 | `gui/status-view.ts` | 颜色/进度条/所属 tab/可用操作集中在一处，新增状态只改这里 |
| 错误摘要 | `gui/error-view.ts` + `gui/composables/useTaskView.ts` | 父任务只展示统计，不把子任务原始错误当成自己的错误 |
| 列表分桶 | `gui/composables/useTaskBuckets.ts` | 一次遍历生成 5 个 tab 与计数 |
| 主/详情共享 UI 状态 | `gui/store.ts`、`gui/task-menu.ts`、`gui/task-confirm.ts` | 弹窗、更多菜单、确认框的主列表与详情窗复用 |

### 3. 缺陷修复清单

| # | 现象 | 根因 | 修复 |
| --- | --- | --- | --- |
| 1 | 创建者页批量下载，子任务永远「排队中」 | `isRunnable()` 把 `ongoing` 排除，父任务在子资源展开期间启动 `run()` 会永久跳过它 | 接受 `init \| queue \| ongoing`（`run()` 本身单飞，重复调用安全） |
| 2 | FSA 从 CDN 下载偶发永久挂起 | 连接已死但没有超时，`fetch`/GM_xhr 永不结束 | 引入“无进度即超时”（`inactivityTimeoutMs`），并区分「总超时」与「空闲超时」 |
| 3 | 错误提示是原始英文/对象 | 没有错误种类，只能显示 `message` | `classifyError` 分类 + i18n 的 kind→文案映射，缺翻译时回退到 kind 本身 |
| 4 | 父任务直接显示某个子任务的原始错误 | 父/子错误混用 | `summarizeTaskErrors` 区分「自身错误 / 文件成功失败数 / 子资源展开失败数 / 按 kind 聚合」 |
| 5 | 详情窗返回按钮独占一行 | — | 改为图标按钮，放到 Dialog `#header` 最左侧 |
| 6 | 任务「更多」菜单透明、hover 变蓝、带原生圆点 | 弹层被 teleport 到 `document.body`，脱离 Shadow DOM 的 Tailwind 作用域；原因是 `computed` 在首渲染读取 `root.vnode.el`（此时为 null）并永久缓存 | 改为 `onMounted` 后解析容器 + `v-if="overlayParent"`，让 Portal 直接挂进 Shadow DOM 内的应用根元素 |
| 7 | 一键重试失败后仍按 `autoRetry` 后台续命（`-1` 时永不停止） | `retryOnce` 走同一个 `runLoop`，且 `resetForRetry()` 把 `attempt` 清零，等于重新拿到完整额度 | `runLoop(oneShot)`：一次性模式把额度视为 0；`retryFailed({ oneShot })` 默认 `true` |
| 8 | 重试报告出现「根失败、文件成功」的矛盾；只有展开失败时提示全是 0 | 报告有 `roots`/`files` 两套口径，且 `files` 用的是**重试前**的快照 | 统一为「下载单元」单口径，并在**重试后**结算（展开成功后新长出的文件也计入） |
| 9 | 根任务还在下载时，一键重试点完毫无反应却报告“已重试” | `BaseResourceTask.retryOnce` 对 `ongoing` 状态直接 `return` | 新增 `collectRetryTargets()`：不再看根状态，直接下钻找出错误文件与展开失败的容器 |
| 10 | 取消重试后 `pending` 被减成负数 | `cancel()` 把 `pending` 清零，正在 `await` 的 worker 回来后继续 `--` | 取消后 worker 不再写任何计数；`cancel()` 改为等 worker 收尾再 resolve |
| 11 | 取消重试不打断在途下载/展开，报告与事实脱节 | `cancel()` 只取消退避定时器 | 新增 `interrupt()`：中断传输但不改变任务状态；展开请求通过 `AbortSignal` 透传到底层请求 |

### 4. 关键决策

| 决策 | 备选方案 | 理由 |
| --- | --- | --- |
| 报告只保留**一个口径**（下载单元） | 保留 `roots` + `files` 双维度 | 双维度必然出现“根说失败、文件说成功”，用户无法理解；单口径下「展开失败但没有文件」按任务本身算 1 个单元，信息不丢 |
| 一键重试默认**一次性**（`oneShot: true`） | 失败后继续按 `autoRetry` 续命 | 用户对「一键重试」的预期是“现在再试一次”；自动重试属于下载阶段的行为。保留 `retryFailed({ oneShot: false })` 作为逃生口 |
| 取消 = **软取消 + 硬中断** | 只停调度 / 直接 `abort` 任务 | 只停调度会让在途传输继续跑几分钟；直接 `abort` 会把任务从错误列表移除、无法再重试。中断传输但保持 `intent` 不变是唯一符合预期的组合 |
| 被中断的单元**恢复原错误** | 记录成新的 `AbortError` | 否则用户会看到“下载已取消”这种一次性错误；原本没有错误的（刚展开的文件）才补一个可重试的 `aborted` 错误，避免“状态是 error 却没有原因”的死角 |
| 重试目标选择用 `collectRetryTargets`（下钻） | 依赖根任务状态分支 | 根任务状态无法表达“部分文件已失败、其他还在下” |
| 未知异常默认可重试 | 默认不可重试 | 宁可多试几次，也不因为异常被包了一层就直接判死；真正不可重试的由 HTTP 状态/DOMException 分类覆盖 |
| 根任务并发 3 | 与 provider `concurrent` 共用 | 根任务级并发与文件级并发是两件事：前者限制“同时救几个任务”，后者限制“同时下几个文件” |

### 5. 已知边界 / 未做

- **会留下部分文件**：中断在途传输后，fsa 下个轮次会覆盖写，aria2 用 `continue=true` 续传，`GM_download` 可能留半截文件。与“手动取消单个任务”的既有行为一致。
- **aria2 的 `aria2.remove` 是 fire-and-forget**：RPC 失败（守护进程不可达、gid 已不存在）时只停本地轮询，远端可能继续下载；下次重试会续传，不会重复下载。中断早于 `gid` 就绪的窗口已补一次 `remove`。
- **一次性重试与自动重试的取舍**：目前没有“重试并继续自动重试”的 UI 入口，只保留 API 逃生口；如需要再加。
- **历史文档已过时**：`docs/history/` 里的分析与方案写于改造前（当时报告还是 `roots`/`files` 双口径），只作决策留痕，**不要照抄其中的接口**。

### 6. 验证

| 项目 | 结果 |
| --- | --- |
| `npm test` | 17 个文件 / 131 个用例通过 |
| `npm run typecheck` | 通过 |
| `npx eslint`（改动目录） | 通过 |
| `npm run build` | 通过（原始 ~1559 KB，压缩 ~845 KB） |
| 浏览器实测 | 「更多」菜单样式、批量重试报告、取消中断均按预期（Playwright + Violentmonkey 注入脚本） |

### 7. 文件索引

新增（主要）：

- `types/base/state.ts`、`classify.ts`、`retry.ts`、`bulk.test.ts`、`task-state.test.ts`、`classify.test.ts`
- `gui/status-view.ts`、`error-view.ts`、`store.ts`、`task-menu.ts`、`task-confirm.ts`
- `gui/composables/useTaskBuckets.ts`、`useTaskView.ts`、`useTaskActions.ts`
- `gui/components/TaskMenuHost.vue`、`TaskConfirmDialog.vue`
- `gui/error-i18n.test.ts`、`error-view.test.ts`、`task-host-state.test.ts`
- `utils/types/errors.ts`、`utils/helpers/throttle.ts`

改动（主要）：

- `types/base/task.ts`（状态机、重试、中断、展开信号）、`provider.ts`（批量重试）、`model.ts`（`TaskError`、`ExpandFn`、`TaskLike`）
- 三个 provider（`fsa` / `browser` / `aria2`）：错误映射、超时、`doInterrupt`
- `utils/helpers/network-utils.ts`（请求层：超时/中断/状态码）
- `gui/app.vue`、`app-taskdetail.vue`、`components/BaseTaskItem.vue`、`FileTaskItem.vue`、`ResourceTaskItem.vue`
- `sites/kemono-family/api.ts`、`post-resource.ts`、`types.ts`、`sites/kemono.ts`、`sites/pawchive.ts`（`signal` 透传）
- i18n 三套语言文件（错误文案、重试报告文案）

### 8. 文档整理

- 新增根目录 `AGENTS.md`（Agent/贡献者入口：命令、架构约束、常见陷阱、发布流程）；
- 新增 `docs/README.md`（文档索引）与本文件（开发留痕）；
- `DESIGN.md` → `docs/design/provider-features.md`；
- 四份重构前文档移入 `docs/history/`，保留原文件名以维持互相引用，并在索引中标注「接口已过时」；
- `README.md` / `readme/` 保持原位（由 `README.src.md` 生成）；`TODO.md` 保持原位（活文档）。
