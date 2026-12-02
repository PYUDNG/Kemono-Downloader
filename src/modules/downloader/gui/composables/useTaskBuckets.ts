import { computed } from 'vue';
import type { TaskLike } from '../../types/model.js';
import { bucketOf, type TabBucket } from '../status-view.js';

/**
 * 一次遍历生成按 bucket 分组的任务与计数  
 * 替代 app.vue 里 5 个独立 filter，主列表/详情可复用
 */
export function useTaskBuckets(getTasks: () => readonly TaskLike[]) {
    const byBucket = computed<Record<TabBucket, TaskLike[]>>(() => {
        const result: Record<TabBucket, TaskLike[]> = {
            active: [],
            paused: [],
            complete: [],
            aborted: [],
            error: [],
        };
        for (const task of getTasks()) result[bucketOf(task.progress.status)].push(task);
        return result;
    });

    const counts = computed<Record<TabBucket, number>>(() => ({
        active: byBucket.value.active.length,
        paused: byBucket.value.paused.length,
        complete: byBucket.value.complete.length,
        aborted: byBucket.value.aborted.length,
        error: byBucket.value.error.length,
    }));

    return { byBucket, counts };
}
