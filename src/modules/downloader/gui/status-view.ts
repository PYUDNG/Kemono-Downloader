import type { Status } from '../types/model.js';

/**
 * 任务操作类型（UI 只发意图，由 domain 决定合法性）
 */
export type TaskAction = 'retry' | 'forceRetry' | 'restart' | 'abort' | 'pause'
    | 'unpause' | 'remove';

/**
 * tab 分组  
 * init/queue 不再单列，避免任务瞬间离开后留下空白 tab
 */
export type TabBucket = 'active' | 'paused' | 'complete' | 'aborted' | 'error';

export interface StatusView {
    /** i18n key（相对 `$gui.$tabs` / `$common`，由使用方拼接） */
    i18n: string;
    color: string;
    bar: 'determinate' | 'indeterminate' | 'auto';
    bucket: TabBucket;
    rank: number;
    actions: readonly TaskAction[];
}

/**
 * 状态→UI 的唯一注册表  
 * 新增状态只改这里，不再散落在颜色/进度条/tab/按钮四处
 */
export const STATUS_VIEW: Record<Status, StatusView> = {
    init: {
        i18n: 'init',
        color: 'bg-gray-700',
        bar: 'indeterminate',
        bucket: 'active',
        rank: 0,
        actions: ['abort', 'remove'],
    },
    queue: {
        i18n: 'queue',
        color: 'bg-primary',
        bar: 'determinate',
        bucket: 'active',
        rank: 1,
        actions: ['abort', 'remove'],
    },
    ongoing: {
        i18n: 'ongoing',
        color: 'bg-primary',
        bar: 'auto',
        bucket: 'active',
        rank: 2,
        actions: ['pause', 'abort', 'restart', 'remove'],
    },
    paused: {
        i18n: 'paused',
        color: 'bg-gray-400 dark:bg-gray-500',
        bar: 'determinate',
        bucket: 'paused',
        rank: 3,
        actions: ['unpause', 'abort', 'restart', 'remove'],
    },
    complete: {
        i18n: 'complete',
        color: 'bg-green-600',
        bar: 'determinate',
        bucket: 'complete',
        rank: 4,
        actions: ['restart', 'remove'],
    },
    aborted: {
        i18n: 'aborted',
        color: 'bg-gray-400 dark:bg-gray-500',
        bar: 'determinate',
        bucket: 'aborted',
        rank: 5,
        actions: ['restart', 'remove'],
    },
    error: {
        i18n: 'error',
        color: 'bg-red-600',
        bar: 'determinate',
        bucket: 'error',
        rank: 6,
        actions: ['retry', 'forceRetry', 'restart', 'remove'],
    },
    finalizing: {
        i18n: 'finalizing',
        color: 'bg-primary',
        bar: 'determinate',
        bucket: 'active',
        rank: 2,
        actions: ['abort', 'remove'],
    },
};

export function bucketOf(status: Status): TabBucket {
    return STATUS_VIEW[status]?.bucket ?? 'active';
}

/**
 * tab 顺序与 i18n key
 */
export const TAB_VIEW: readonly { id: TabBucket; i18n: string }[] = [
    { id: 'active', i18n: 'active' },
    { id: 'paused', i18n: 'paused' },
    { id: 'complete', i18n: 'complete' },
    { id: 'aborted', i18n: 'aborted' },
    { id: 'error', i18n: 'error' },
];
