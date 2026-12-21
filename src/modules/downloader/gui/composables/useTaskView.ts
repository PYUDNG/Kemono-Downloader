import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { TaskError, TaskLike } from '../../types/model.js';
import { summarizeTaskErrors, type TaskErrorGroup } from '../error-view.js';
import { STATUS_VIEW } from '../status-view.js';
import { i18nKeys } from '@/i18n/utils.js';
import { categoryOfExtension, FILE_CATEGORIES } from '../../file-selection.js';

/**
 * 任务行的派生视图：状态样式、百分比、错误文案、重试计数  
 * 让模板只负责展示，不再各自拼公式
 */
export function useTaskView(task: TaskLike) {
    const { t } = useI18n();
    const $common = i18nKeys.$downloader.$gui.$taskComponent.$common;
    const $categories = i18nKeys.$downloader.$downloadOptions.$categories;
    const $errors = $common.$errors;

    const statusView = computed(() => STATUS_VIEW[task.progress.status] ?? STATUS_VIEW.ongoing);

    /**
     * 状态文案  
     * 收尾工作（如打包成 zip）由下载器自报名字，其余状态用通用文案
     */
    const statusText = computed(() =>
        task.state.finalizing?.label ?? t($common + '.' + task.progress.status),
    );

    const hasPercentage = computed(() =>
        task.progress.total > -1 && task.progress.finished > -1,
    );

    const percent = computed(() => {
        if (!hasPercentage.value) return 0;
        if (task.progress.total > 0) {
            return Math.min(100, task.progress.finished / task.progress.total * 100);
        }
        return task.progress.status === 'complete' ? 100 : 0;
    });

    /**
     * 错误类别文案；缺失翻译时退回 kind 本身，避免显示 i18n key
     */
    function kindLabel(kind: TaskError['kind']): string {
        const key = `${$errors}.${kind}`;
        const label = t(key);
        return label === key ? kind : label;
    }

    /**
     * 单条错误的用户可读文案  
     * 已知类别走本地化；unknown 保留原始 message（映射表外的情况）
     */
    function formatError(error: TaskError): string {
        if (error.kind === 'unknown' && error.message) return error.message;

        const label = kindLabel(error.kind);
        if (error.httpStatus !== undefined) {
            return t($common.$errorWithStatus, {
                label,
                status: error.httpStatus,
            });
        }
        return label;
    }

    /**
     * 聚合错误的原因文案：同一类就显示类别，多类则显示“首类 等 N 类”
     */
    function formatReason(group: TaskErrorGroup, totalKinds: number): string {
        const label = group.kind === 'unknown' && group.sample.message ?
            group.sample.message :
            kindLabel(group.kind);

        return totalKinds > 1 ?
            t($common.$errorReasonMixed, { label, count: totalKinds }) :
            label;
    }

    const errorSummary = computed(() => summarizeTaskErrors(task));

    /**
     * 父任务只展示“失败统计”，不直接把某个子任务的原始错误当成父任务错误  
     * 父任务自身错误（展开失败）才直接展示原因
     */
    const errorText = computed<string>(() => {
        const summary = errorSummary.value;

        if (summary.self) {
            const reason = formatError(summary.self);
            return task.type === 'resource' ?
                t($common.$errorExpand, { reason }) :
                reason;
        }

        if (summary.failedFiles === 0 && summary.failedResources === 0) return '';

        let text: string;
        if (summary.failedFiles > 0) {
            text = summary.abortedFiles > 0 ?
                t($common.$errorSummaryFilesAborted, {
                    succeeded: summary.succeededFiles,
                    failed: summary.failedFiles,
                    aborted: summary.abortedFiles,
                    total: summary.totalFiles,
                }) :
                t($common.$errorSummaryFiles, {
                    succeeded: summary.succeededFiles,
                    failed: summary.failedFiles,
                    total: summary.totalFiles,
                });

            if (summary.failedResources > 0) {
                text += t($common.$errorSummaryResourcesAppend, {
                    count: summary.failedResources,
                });
            }
        } else {
            text = t($common.$errorSummaryResources, {
                count: summary.failedResources,
            });
        }

        if (summary.groups.length === 0) return text;

        const reason = formatReason(summary.groups[0]!, summary.groups.length);
        return t($common.$errorSummaryWithReason, { summary: text, reason });
    });

    /**
     * tooltip 保留原始错误，方便定位；父任务按类别列出次数与样例
     */
    function errorTooltipOf(error: TaskError): string {
        const status = error.httpStatus !== undefined ? `HTTP ${error.httpStatus}` : '';
        const head = [kindLabel(error.kind), status].filter(Boolean).join(' · ');
        if (!error.message || error.message === head || error.message === status) return head;
        return `${head}\n${error.message}`;
    }

    const errorTooltip = computed<string>(() => {
        const summary = errorSummary.value;

        if (summary.self) return errorTooltipOf(summary.self);
        if (summary.groups.length === 0) return errorText.value;

        return summary.groups.map(group => {
            const status = group.sample.httpStatus !== undefined ?
                ` (HTTP ${group.sample.httpStatus})` :
                '';
            const head = `${kindLabel(group.kind)} × ${group.count}${status}`;
            const raw = group.sample.message;
            const rawIsStatus = group.sample.httpStatus !== undefined
                && raw === `HTTP ${group.sample.httpStatus}`;
            return raw && !rawIsStatus ? `${head}\n${raw}` : head;
        }).join('\n\n');
    });

    function findRetrying(current: TaskLike): TaskLike | null {
        if (current.state.retryAt !== null
            || (current.state.retrying && current.progress.status === 'error')) return current;
        for (const child of current.subTasks) {
            const found = findRetrying(child);
            if (found) return found;
        }
        return null;
    }

    const retryLabel = computed(() => {
        const state = findRetrying(task)?.state;
        if (!state) return '';
        if (state.maxRetries < 0) return t($common.$retryInfinite);
        return t($common.$retryCount, {
            used: Math.max(0, state.attempt - 1),
            max: state.maxRetries,
        });
    });

    /**
     * 被引擎能力丢弃的候选（按偏好丢弃的不提示，那是用户自己的选择）
     */
    const droppedByEngine = computed(() => task.state.dropped.filter(
        item => item.reason === 'engine-capability',
    ));

    const droppedHint = computed(() => {
        const count = droppedByEngine.value.length;
        return count > 0 ? t($common.$droppedByEngine, { count }) : '';
    });

    /** 悬停时列出被跳过的文件名 */
    const droppedTooltip = computed(() => droppedByEngine.value
        .map(item => item.name)
        .join('\n'));

    /**
     * 任务行上的本次选择标签（如「仅图片」）；未筛选时为空
     */
    const selectionTag = computed(() => {
        const options = task.state.downloadOptions;
        if (!options) return '';
        const extensions = options.extensions;
        if (extensions === null) return '';
        const categories = FILE_CATEGORIES.filter(category =>
            extensions.some(ext => categoryOfExtension(ext) === category),
        );
        if (categories.length === 0) return '';
        const names = categories.map(category => t(`${$categories}.${category}`));
        return t($common.$selectionTag, { types: names.join(t($common.$listSeparator)) });
    });

    return {
        statusView,
        statusText,
        hasPercentage,
        percent,
        errorText,
        errorTooltip,
        retryLabel,
        droppedHint,
        droppedTooltip,
        selectionTag,
    };
}
