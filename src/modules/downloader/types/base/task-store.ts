import { markRaw, reactive, shallowRef } from 'vue';
import type { TaskLike } from '../model.js';
import { collectRetryTargets, firstError, outcomeUnitsOf } from './state.js';
import { cancelRetrySubtree } from './retry.js';

/**
 * 一键重试的计数（单一口径）  
 * “下载单元”= 出错的文件叶子；展开失败且没有文件时，把任务本身算作 1 个单元  
 * 这样展开失败、子资源失败都能在同一个数字里体现，不会出现“成功0/失败0”的空报告
 */
export interface BulkCounts {
    total: number;
    retried: number;
    succeeded: number;
    failed: number;
    skipped: number;
    cancelled: number;
    /** 重试后仍未落定（正常为 0，取消时可能残留） */
    pending: number;
}

export interface BulkRetryReport {
    status: 'running' | 'done' | 'cancelled';
    /** 进度：已处理的根任务数 / 待处理的根任务数 */
    tasksDone: number;
    tasksTotal: number;
    /** 结果：按下载单元统计 */
    counts: BulkCounts;
    startedAt: number;
    finishedAt: number | null;
}

export interface BulkRetryHandle {
    readonly report: BulkRetryReport;
    /** 首轮重试全部落定（或取消）时 resolve */
    readonly done: Promise<BulkRetryReport>;
    cancel(): void;
}

function emptyBulkCounts(): BulkCounts {
    return {
        total: 0,
        retried: 0,
        succeeded: 0,
        failed: 0,
        skipped: 0,
        cancelled: 0,
        pending: 0,
    };
}

/**
 * 任务存储（唯一所有权）  
 * - 持有任务列表：不再由某个 provider 实例私有，多个 provider 可以共享同一份列表  
 * - 提供与任务集合有关的操作：移除、重试、批量重试  
 * 设计目标见 `docs/design/provider-decoupling.md`
 */
export class TaskStore {
    /**
     * 任务树根列表（响应式）
     */
    public readonly tasks: TaskLike[] = reactive([]);

    /** 当前运行中的一键重试句柄（重复点击返回同一个） */
    private readonly bulkRetry = shallowRef<BulkRetryHandle | null>(null);

    constructor() {
        // 实例本身可能被放进 reactive(provider) 里；markRaw 避免 shallowRef 被 Vue 解包
        markRaw(this);
    }

    /** 供 UI 读取当前一键重试句柄 */
    public get activeBulkRetry(): BulkRetryHandle | null {
        return this.bulkRetry.value;
    }

    /**
     * 移除一个任务（终止并移出列表）
     * @param deleteFiles 是否删除已下载的文件
     */
    public async removeTask(taskId: string, deleteFiles: boolean = false): Promise<boolean> {
        const index = this.tasks.findIndex(t => t.id === taskId);
        if (index < 0) return false;

        const task = this.tasks[index];
        // 标记为已移除，所有 run/retry 循环在下一个检查点退出
        task.state.disposed = true;

        // 终止任务（覆盖 init/queue/ongoing/paused/error）
        await task.abort(deleteFiles);

        // 移除任务
        const currentIndex = this.tasks.indexOf(task);
        currentIndex >= 0 && this.tasks.splice(currentIndex, 1);
        return true;
    }

    /**
     * 重试单个任务（等价 UI 行内重试）
     */
    public async retryTask(taskId: string): Promise<void> {
        const task = this.tasks.find(item => item.id === taskId);
        if (task) await task.retry();
    }

    /**
     * 是否存在“可重试的失败单元”  
     * 口径与 {@link retryFailed} 一致：默认跳过不可重试项，因此当失败项全都不可重试时这里返回 `false`  
     * 供脚本菜单决定是否显示「一键重试」（没有可操作对象时不该出现）
     */
    public hasRetryableTargets(): boolean {
        return this.tasks.some(task => firstError(task) !== null
            && collectRetryTargets(task).some(unit => unit.state.error?.retryable !== false));
    }

    /**
     * 一键重试所有失败任务  
     * - 目标：把每棵失败子树里的“错误单元”找出来（错误文件；自身展开失败的容器）  
     * - 与根任务当前是什么状态无关：根还在下载，也照样救已经失败的文件
     * - 每个目标只尝试一次（`oneShot`，默认开启），失败即停，不再按 `autoRetry` 续命
     * - 报告只有一个口径：按“下载单元”统计（展开失败但没有文件时，任务本身算 1 个单元）
     * @param opts.includeNonRetryable 是否连不可重试项一起重试（默认 false）
     * @param opts.oneShot 一次性重试（默认 true）；传 false 则失败后仍按 `autoRetry` 后台续命
     * @param opts.concurrency 同时重试的根任务数（默认 3）
     */
    public retryFailed(opts: {
        includeNonRetryable?: boolean;
        oneShot?: boolean;
        concurrency?: number;
    } = {}): BulkRetryHandle {
        // 运行中重复点击返回同一个句柄
        if (this.bulkRetry.value?.report.status === 'running') return this.bulkRetry.value;

        const includeNonRetryable = opts.includeNonRetryable ?? false;
        const oneShot = opts.oneShot ?? true;
        const concurrency = Math.max(1, opts.concurrency ?? 3);
        const targets = this.tasks.filter(task => firstError(task) !== null);

        const report = reactive<BulkRetryReport>({
            status: 'running',
            tasksDone: 0,
            tasksTotal: targets.length,
            counts: emptyBulkCounts(),
            startedAt: Date.now(),
            finishedAt: null,
        });

        let cancelled = false;
        /** 正在重试的单元：取消时逐个中断，让在途传输立刻停 */
        const running = new Set<TaskLike>();
        const { promise: done, resolve: resolveDone } = Promise.withResolvers<BulkRetryReport>();

        const handle: BulkRetryHandle = markRaw({
            report,
            done,
            cancel: () => {
                if (cancelled || report.finishedAt !== null) return;
                cancelled = true;
                report.status = 'cancelled';
                // 先停退避，再中断在途传输；不在这里 resolve，等 worker 退出后统一结算
                for (const task of targets) cancelRetrySubtree(task);
                for (const unit of running) unit.interrupt();
            },
        });

        this.bulkRetry.value = handle;

        void (async () => {
            await this.processBulkRetry(targets, report, running, includeNonRetryable, oneShot, concurrency, () => cancelled);

            report.status = cancelled ? 'cancelled' : 'done';
            report.finishedAt = Date.now();
            resolveDone(report);

            if (this.bulkRetry.value === handle) this.bulkRetry.value = null;
        })();

        return handle;
    }

    private async processBulkRetry(
        targets: TaskLike[],
        report: BulkRetryReport,
        running: Set<TaskLike>,
        includeNonRetryable: boolean,
        oneShot: boolean,
        concurrency: number,
        isCancelled: () => boolean,
    ): Promise<void> {
        let index = 0;

        const worker = async () => {
            for (;;) {
                if (isCancelled()) return;
                const current = index++;
                if (current >= targets.length) return;

                const task = targets[current];
                // 与根任务当前状态无关：直接找出这棵子树里所有出错单元
                const units = collectRetryTargets(task);
                const retryable = units.filter(unit =>
                    includeNonRetryable || unit.state.error?.retryable !== false,
                );
                const skipped = units.length - retryable.length;

                if (retryable.length === 0) {
                    report.counts.total += units.length;
                    report.counts.skipped += units.length;
                    report.tasksDone++;
                    continue;
                }

                for (const unit of retryable) running.add(unit);
                try {
                    await Promise.allSettled(retryable.map(unit => unit.retryOnce(!includeNonRetryable, oneShot)));
                } catch (err) {
                    console.error('bulk retry failed', task.name, err);
                } finally {
                    for (const unit of retryable) running.delete(unit);
                }

                // 取消导致的中断：这些单元没跑完，统一记成“已取消”
                if (isCancelled()) {
                    const cancelledUnits = retryable.flatMap(unit => outcomeUnitsOf(unit));
                    report.counts.total += cancelledUnits.length;
                    report.counts.cancelled += cancelledUnits.length;
                    report.tasksDone++;
                    return;
                }

                // 结算：以重试后的实际状态为准（展开失败后新长出来的文件也算进来）
                for (const unit of retryable) {
                    for (const outcome of outcomeUnitsOf(unit)) {
                        report.counts.total++;
                        report.counts.retried++;
                        const status = outcome.progress.status;
                        if (status === 'complete') report.counts.succeeded++;
                        else if (status === 'error') report.counts.failed++;
                        else if (status === 'aborted') report.counts.cancelled++;
                        else report.counts.pending++;
                    }
                }

                report.counts.total += skipped;
                report.counts.skipped += skipped;
                report.tasksDone++;
            }
        };

        await Promise.all(Array.from(
            { length: Math.min(concurrency, Math.max(1, targets.length)) },
            () => worker(),
        ));
    }
}
