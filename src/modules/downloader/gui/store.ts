import { computed, reactive } from 'vue';
import type { TaskLike } from '../types/model.js';
import type { TabBucket } from './status-view.js';

/**
 * 下载器 UI 状态（模块级单例）  
 * 替代 `root.tab = ...` 这种通过 Shadow App 暴露 ref 的魔法
 */
export const downloaderUI = reactive({
    visible: false,
    tab: 'active' as TabBucket,
    /** 详情栈：main → 子资源 → 子资源…；最后一项是当前展示的任务 */
    detailStack: [] as TaskLike[],

    open(tab?: TabBucket): void {
        if (tab) this.tab = tab;
        this.visible = true;
    },

    close(): void {
        this.visible = false;
    },

    showDetail(task: TaskLike): void {
        this.detailStack = [task];
    },

    pushDetail(task: TaskLike): void {
        this.detailStack.push(task);
    },

    popDetail(): void {
        this.detailStack.pop();
    },

    clearDetail(): void {
        this.detailStack = [];
    },
});

/** 详情栈顶（当前展示的任务） */
export const detailTop = computed<TaskLike | null>(() =>
    downloaderUI.detailStack[downloaderUI.detailStack.length - 1] ?? null,
);
