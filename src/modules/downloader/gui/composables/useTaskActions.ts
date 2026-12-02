import { computed, inject, reactive } from 'vue';
import type { TaskLike } from '../../types/model.js';
import { providerInjectionKey } from '../utils.js';

/**
 * 按 taskId 共享的 pending 计数（主列表与详情窗共享单飞）
 */
const pending = reactive(new Map<string, number>());
/** taskId:action -> in-flight promise */
const inflight = new Map<string, Promise<void>>();

/**
 * 任务操作组合式函数  
 * - `try/finally` 保证 loading 一定复位
 * - 同一 task + action 单飞，避免主列表/详情并发
 * - 只发领域命令，不拼状态机
 */
export function useTaskActions(task: TaskLike) {
    const provider = inject(providerInjectionKey)!;

    const loading = computed(() => (pending.get(task.id) ?? 0) > 0);

    function exec(action: string, run: () => Promise<unknown> | unknown): Promise<void> {
        const key = `${task.id}:${action}`;
        const existing = inflight.get(key);
        if (existing) return existing;

        const promise = (async () => {
            pending.set(task.id, (pending.get(task.id) ?? 0) + 1);
            try {
                await run();
            } catch (err) {
                console.error('task action failed', action, task.name, err);
            } finally {
                const next = (pending.get(task.id) ?? 1) - 1;
                if (next > 0) pending.set(task.id, next);
                else pending.delete(task.id);
                inflight.delete(key);
            }
        })();

        inflight.set(key, promise);
        return promise;
    }

    const abort = (deleteFiles: boolean) => exec('abort', () => task.abort(deleteFiles));
    const remove = (deleteFiles: boolean) => exec('remove', () => provider.removeTask(task.id, deleteFiles));
    const restart = (deleteFiles: boolean) => exec('restart', () => task.restart(deleteFiles));
    const pause = () => exec('pause', () => task.pause());
    const unpause = () => exec('unpause', () => task.unpause());
    const retry = () => exec('retry', () => task.retry());

    return { loading, abort, remove, restart, pause, unpause, retry };
}
