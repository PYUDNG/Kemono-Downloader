import { globalStorage } from "@/storage.js";
import type { TaskError } from "../model.js";

/**
 * 自动重试策略  
 * `maxRetries` 每次失败后重新读取，保证设置运行中修改生效
 */
export interface RetryPolicy {
    /** 0 关闭，-1 无限 */
    maxRetries(): number;
    baseDelayMs: number;
    maxDelayMs: number;
    factor: number;
    /** 0.2 = ±20% */
    jitter: number;
    random(): number;
    now(): number;
    delayFor(attempt: number, error: TaskError | null): number;
}

export const defaultRetryPolicy: RetryPolicy = {
    maxRetries: () => globalStorage.withKeys('downloader').get('autoRetry'),
    baseDelayMs: 800,
    maxDelayMs: 30_000,
    factor: 2,
    jitter: 0.2,
    random: () => Math.random(),
    now: () => Date.now(),
    delayFor(attempt, error) {
        if (error?.retryAfterMs !== undefined && error.retryAfterMs > 0) {
            return Math.min(this.maxDelayMs, error.retryAfterMs);
        }
        const exponential = this.baseDelayMs * this.factor ** Math.max(0, attempt - 1);
        const capped = Math.min(this.maxDelayMs, exponential);
        const jitter = 1 + (this.random() * 2 - 1) * this.jitter;
        return Math.max(0, Math.round(capped * jitter));
    },
};

/**
 * 可取消的退避等待  
 * 返回 true 表示被取消（abort/remove/retryNow）
 */
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const waiters = new Map<string, (cancelled: boolean) => void>();

export function waitForRetry(taskId: string, ms: number): Promise<boolean> {
    return new Promise<boolean>(resolve => {
        const finish = (cancelled: boolean) => {
            const timer = timers.get(taskId);
            if (timer !== undefined) clearTimeout(timer);
            timers.delete(taskId);
            waiters.delete(taskId);
            resolve(cancelled);
        };

        const timer = setTimeout(() => finish(false), ms);
        timers.set(taskId, timer);
        waiters.set(taskId, finish);
    });
}

/**
 * 取消某个任务的待触发退避；若正在等待，会立即唤醒并返回 cancelled=true
 */
export function cancelRetry(taskId: string): void {
    const waiter = waiters.get(taskId);
    if (waiter) {
        waiter(true);
        return;
    }
    const timer = timers.get(taskId);
    if (timer !== undefined) {
        clearTimeout(timer);
        timers.delete(taskId);
    }
}

/**
 * 取消整棵子树的退避
 */
export function cancelRetrySubtree(task: { id: string; subTasks?: readonly { id: string; subTasks?: readonly unknown[] }[] }): void {
    cancelRetry(task.id);
    for (const child of task.subTasks ?? []) {
        cancelRetrySubtree(child as { id: string; subTasks?: readonly { id: string; subTasks?: readonly unknown[] }[] });
    }
}

/**
 * 取消所有待触发退避（provider 切换/页面卸载）
 */
export function cancelAllRetries(): void {
    for (const id of Array.from(waiters.keys())) cancelRetry(id);
    for (const id of Array.from(timers.keys())) cancelRetry(id);
}
