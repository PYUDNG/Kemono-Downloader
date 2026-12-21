# 文档索引

> 本目录存放**设计说明**与**开发留痕**。面向贡献者/AI Agent 的入口是根目录的 [`AGENTS.md`](../AGENTS.md)。

| 文档 | 状态 | 内容 |
| --- | --- | --- |
| [`development-log.md`](./development-log.md) | ✅ 权威 | 开发留痕：按时间记录改动、根因、决策、验证与已知边界。**接手前先读这个** |
| [`design/provider-features.md`](./design/provider-features.md) | ✅ 有效 | provider 能力（features）兼容性设计：`pause`、`abortFiles` 等如何声明与展示 |
| [`design/provider-decoupling.md`](./design/provider-decoupling.md) | 🚧 实施中 | 任务与 provider 解耦：混合任务列表、引擎钉住策略、下载器热切换的分阶段方案 |
| [`design/mockups/file-selection-panel.html`](./design/mockups/file-selection-panel.html) | 🎨 界面稿 | 「下载选项」弹窗的静态交互稿（类型多选 / 扩展名细调 / 上次选择） |
| [`history/DOWNLOADER_STATE_AND_RETRY_ANALYSIS.md`](./history/DOWNLOADER_STATE_AND_RETRY_ANALYSIS.md) | 🗄 历史 | 改造前的状态/响应式/重试机制分析（含问题分级与验收标准），基线 `12a3656` |
| [`history/UI_RETRY_ARCHITECTURE_PROPOSAL.md`](./history/UI_RETRY_ARCHITECTURE_PROPOSAL.md) | 🗄 历史 | 第一版架构方案（未读分析报告时独立完成） |
| [`history/UI_RETRY_ARCHITECTURE_REVIEW.md`](./history/UI_RETRY_ARCHITECTURE_REVIEW.md) | 🗄 历史 | 对上述方案的逐行评审与细化 |
| [`history/UI_RETRY_AUDIT_AND_FINAL_PLAN.md`](./history/UI_RETRY_AUDIT_AND_FINAL_PLAN.md) | 🗄 历史 | 三份方案审计后的最终实施裁定 |

## 关于历史文档

`history/` 下四份文档写于重构**之前**，其中的接口与数据形状（例如重试报告的 `roots` / `files` 双口径）已被实现推翻：

- 现状请以源码 + [`development-log.md`](./development-log.md) 为准；
- 历史文档的价值在于**决策过程**（为什么这样设计、评审时发现了什么坑），不要照抄接口。

## 其他文档位置

| 位置 | 说明 |
| --- | --- |
| [`README.md`](../README.md) / [`readme/`](../readme/) | 用户文档（由 `npm run readme` 从 `README.src.md` 生成，勿手改生成物） |
| [`TODO.md`](../TODO.md) | 仍在维护的待办清单（活文档，保留在根目录方便随手记） |
| `.continue/rules/` | 项目编码规范（i18n、logger、Vue 组件结构、测试等），见 [`AGENTS.md`](../AGENTS.md) |
