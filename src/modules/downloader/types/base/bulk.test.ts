import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/i18n/main.js', () => ({
    default: { global: { t: (key: string) => key } },
}));
vi.mock('@/utils/helpers/toast/main.js', () => ({
    toast: Object.assign(() => {}, { add: () => {}, remove: () => {} }),
}));
vi.mock('@/styling.js', () => ({
    styling: { applyTo: () => () => {} },
}));

import { reactive } from 'vue';
import { globalStorage } from '@/storage.js';
import { TransportError } from '@/utils/types/errors.js';
import { BaseDownloadProvider } from './provider.js';
import type { BulkRetryHandle } from './provider.js';
import { TaskStore } from './task-store.js';
import { BaseFileTask, BaseResourceTask } from './task.js';
import { defaultRetryPolicy } from './retry.js';
import { singleCandidate } from '../../policy.js';
import type { DownloadTarget, ExpandFn } from '../model.js';
import type { ProviderType } from './provider.js';

const storage = globalStorage.withKeys('downloader');

class FailFileTask extends BaseFileTask {
    public attempts = 0;
    protected async doRun(): Promise<void> {
        this.attempts++;
        throw new Error('always fail');
    }
    protected async doAbort(): Promise<void> {}
    pause(): void {}
    unpause(): void {}
}

class NonRetryableFileTask extends FailFileTask {
    protected override async doRun(): Promise<void> {
        this.attempts++;
        throw new TransportError('permission', 'no permission', { retryable: false });
    }
}

class OkFileTask extends BaseFileTask {
    protected async doRun(): Promise<void> {}
    protected async doAbort(): Promise<void> {}
    pause(): void {}
    unpause(): void {}
}

let releaseSlow: () => void = () => {};
let slowGate: Promise<void> = new Promise(resolve => { releaseSlow = resolve; });

class SlowFileTask extends BaseFileTask {
    protected async doRun(): Promise<void> {
        await slowGate;
    }
    protected async doAbort(): Promise<void> {}
    pause(): void {}
    unpause(): void {}
}

/**
 * 首次立即失败，重试时挂起，直到被 interrupt 打断
 */
class HangingRetryFileTask extends BaseFileTask {
    public attempts = 0;
    private gate = Promise.withResolvers<void>();

    protected async doRun(): Promise<void> {
        this.attempts++;
        if (this.attempts === 1) throw new Error('first attempt fails');
        await this.gate.promise;
    }

    protected override doInterrupt(): boolean {
        this.gate.reject(new DOMException('interrupted by bulk cancel', 'AbortError'));
        return true;
    }

    protected async doAbort(): Promise<void> {}
    pause(): void {}
    unpause(): void {}
}

class FakeProvider extends BaseDownloadProvider {
    public name: ProviderType = 'browser';
    download(): string {
        return '';
    }
}

function makeTask(fileTaskFactory: (parent: BaseResourceTask, target: DownloadTarget) => BaseFileTask): BaseResourceTask {
    const expand: ExpandFn = async resource => {
        resource.name = 'root';
        resource.meta = {};
        resource.files = [singleCandidate({ kind: 'download', name: 'a.jpg', path: '/a.jpg', url: 'https://x/a.jpg' })];
    };
    return new BaseResourceTask(null, { id: 'root', type: 'post', name: null, meta: {}, source: {} }, {
        engine: 'fake',
        capabilities: ['download'],
        template: '{Name}',
        expand,
        fileTaskFactory,
    });
}

describe('bulk retry', () => {
    beforeEach(() => {
        storage.set('autoRetry', 0);
        slowGate = new Promise(resolve => { releaseSlow = resolve; });
    });

    it('报告按“下载单元”统计：每个失败文件算 1 个单元', async () => {
        const provider = new FakeProvider();
        const t1 = makeTask((parent, target) => new FailFileTask(parent, target));
        const t2 = makeTask((parent, target) => new FailFileTask(parent, target));
        provider.tasks.push(t1, t2);
        await Promise.all([t1.run(), t2.run()]);

        const handle = provider.retryFailed();
        const report = await handle.done;

        expect(report.status).toBe('done');
        expect(report.tasksTotal).toBe(2);
        expect(report.tasksDone).toBe(2);
        expect(report.counts.total).toBe(2);
        expect(report.counts.retried).toBe(2);
        expect(report.counts.failed).toBe(2);
        expect(report.counts.pending).toBe(0);
    });

    it('默认跳过不可重试项并计入 skipped', async () => {
        const provider = new FakeProvider();
        const task = makeTask((parent, target) => new NonRetryableFileTask(parent, target));
        provider.tasks.push(task);
        await task.run();

        const handle = provider.retryFailed();
        const report = await handle.done;

        expect(report.counts.total).toBe(1);
        expect(report.counts.skipped).toBe(1);
        expect(report.counts.retried).toBe(0);
        expect(report.tasksDone).toBe(1);
    });

    it('重复点击返回同一个句柄', async () => {
        const provider = new FakeProvider();
        const task = makeTask((parent, target) => new FailFileTask(parent, target));
        provider.tasks.push(task);
        await task.run();

        const first = provider.retryFailed();
        const second = provider.retryFailed();
        expect(second).toBe(first);

        await first.done;
    });

    it('cancel 会结束报告并标记 cancelled', async () => {
        const provider = new FakeProvider();
        const task = makeTask((parent, target) => new FailFileTask(parent, target));
        provider.tasks.push(task);
        await task.run();

        // 首轮失败后再开启无限重试，避免初始 run 永不结束
        storage.set('autoRetry', -1);
        const handle: BulkRetryHandle = provider.retryFailed();
        handle.cancel();
        // 避免后台无限重试留下定时器
        storage.set('autoRetry', 0);
        const report = await handle.done;
        // 取消不会把计数减成负数
        expect(report.status).toBe('cancelled');
        expect(report.finishedAt).not.toBeNull();
        expect(report.counts.pending).toBeGreaterThanOrEqual(0);
        expect(report.tasksDone).toBeLessThanOrEqual(report.tasksTotal);
    });

    it('reactive provider 上的 activeBulkRetry 不会被 Vue 解包', async () => {
        const provider = reactive(new FakeProvider());
        const task = makeTask((parent, target) => new FailFileTask(parent, target));
        provider.tasks.push(task);
        await task.run();

        const handle = provider.retryFailed();
        expect(provider.activeBulkRetry).toBe(handle);
        await handle.done;
        expect(provider.activeBulkRetry).toBeNull();
    });

    it('子资源展开失败没有文件叶子时，也要纳入一键重试', async () => {
        const provider = new FakeProvider();
        const expand: ExpandFn = async resource => {
            if (resource.id === 'root') {
                resource.name = 'root';
                resource.meta = {};
                resource.children = [{ id: 'child', type: 'post', name: null, meta: {}, source: {} }];
                return;
            }
            throw new Error('child expand failed');
        };
        const task = new BaseResourceTask(null, { id: 'root', type: 'post', name: null, meta: {}, source: {} }, {
            engine: 'fake',
            capabilities: ['download'],
            template: '{Name}',
            expand,
            fileTaskFactory: (parent, target) => new FailFileTask(parent, target),
        });
        provider.tasks.push(task);
        await task.init;
        await task.run();
        expect(task.progress.status).toBe('error');

        const report = await provider.retryFailed().done;

        // 展开失败的子容器算 1 个下载单元，而不是“0 个文件”
        expect(report.counts.total).toBe(1);
        expect(report.counts.retried).toBe(1);
        expect(report.counts.skipped).toBe(0);
        expect(report.counts.failed).toBe(1);
    });

    it('includeNonRetryable 时强制重试不可重试项', async () => {
        const provider = new FakeProvider();
        const task = makeTask((parent, target) => new NonRetryableFileTask(parent, target));
        provider.tasks.push(task);
        await task.run();

        const report = await provider.retryFailed({ includeNonRetryable: true }).done;

        expect(report.counts.retried).toBe(1);
        expect(report.counts.failed).toBe(1);
        expect(report.counts.skipped).toBe(0);
    });

    it('根任务还在下载时，已失败的文件也会被重试', async () => {
        const provider = new FakeProvider();
        const expand: ExpandFn = async resource => {
            resource.name = 'root';
            resource.meta = {};
            resource.files = [
                singleCandidate({ kind: 'download', name: 'a.jpg', path: '/a.jpg', url: 'https://x/a.jpg' }),
                singleCandidate({ kind: 'download', name: 'b.jpg', path: '/b.jpg', url: 'https://x/b.jpg' }),
            ];
        };
        let failLeaf: FailFileTask | null = null;
        const task = new BaseResourceTask(null, { id: 'root', type: 'post', name: null, meta: {}, source: {} }, {
            engine: 'fake',
            capabilities: ['download'],
            template: '{Name}',
            expand,
            fileTaskFactory: (parent, target) => {
                if (!failLeaf) {
                    const leaf = new FailFileTask(parent, target);
                    failLeaf = leaf;
                    return leaf;
                }
                return new SlowFileTask(parent, target);
            },
        });
        provider.tasks.push(task);

        const running = task.run();
        await task.init;
        const failedLeaf = task.subTasks[0] as FailFileTask;
        for (let i = 0; i < 200; i++) {
            if (failedLeaf.progress.status === 'error') break;
            await new Promise(resolve => setTimeout(resolve, 5));
        }
        // 根还在下载（另一个文件没结束）
        expect(task.progress.status).toBe('ongoing');
        expect(failedLeaf.attempts).toBe(1);

        const report = await provider.retryFailed().done;
        expect(failedLeaf.attempts).toBe(2);
        expect(report.counts.total).toBe(1);
        expect(report.counts.retried).toBe(1);
        expect(report.counts.failed).toBe(1);

        releaseSlow();
        await running;
    });

    it('展开失败后重试展开成功：新长出的文件按最终状态计入结果', async () => {
        const provider = new FakeProvider();
        let expandCount = 0;
        const expand: ExpandFn = async resource => {
            expandCount++;
            if (expandCount === 1) throw new Error('expand boom');
            resource.name = 'root';
            resource.meta = {};
            resource.files = [
                singleCandidate({ kind: 'download', name: 'ok.jpg', path: '/ok.jpg', url: 'https://x/ok.jpg' }),
                singleCandidate({ kind: 'download', name: 'bad.jpg', path: '/bad.jpg', url: 'https://x/bad.jpg' }),
            ];
        };
        const task = new BaseResourceTask(null, { id: 'root', type: 'post', name: null, meta: {}, source: {} }, {
            engine: 'fake',
            capabilities: ['download'],
            template: '{Name}',
            expand,
            fileTaskFactory: (parent, target) =>
                target.path.includes('bad') ? new FailFileTask(parent, target) : new OkFileTask(parent, target),
        });
        provider.tasks.push(task);
        await task.init;
        await task.run();
        expect(task.progress.status).toBe('error');

        const report = await provider.retryFailed().done;

        // 展开成功后新产生的 1 成功 + 1 失败都进入结果
        expect(report.counts.total).toBe(2);
        expect(report.counts.retried).toBe(2);
        expect(report.counts.succeeded).toBe(1);
        expect(report.counts.failed).toBe(1);
    });

    it('一键重试默认一次性：即便 autoRetry>0 也不后台续命', async () => {
        const provider = new FakeProvider();
        const task = makeTask((parent, target) => new FailFileTask(parent, target));
        provider.tasks.push(task);
        await task.run();

        // 首次下载只跑一轮，之后把额度调到 2，验证一键重试不吃这份额度
        storage.set('autoRetry', 2);
        const leaf = task.subTasks[0] as FailFileTask;

        const report = await provider.retryFailed().done;
        // 给后台自动重试留出足够时间；一次性模式下不应再有任何尝试
        await new Promise(resolve => setTimeout(resolve, 50));

        expect(leaf.attempts).toBe(2);
        expect(leaf.state.retrying).toBe(false);
        expect(leaf.state.retryAt).toBeNull();
        expect(report.counts.failed).toBe(1);
    });

    it('oneShot:false 时仍按 autoRetry 续命（逃生口）', async () => {
        const provider = new FakeProvider();
        const task = makeTask((parent, target) => new FailFileTask(parent, target));
        provider.tasks.push(task);
        await task.run();

        const baseDelayMs = defaultRetryPolicy.baseDelayMs;
        const maxDelayMs = defaultRetryPolicy.maxDelayMs;
        defaultRetryPolicy.baseDelayMs = 1;
        defaultRetryPolicy.maxDelayMs = 2;
        storage.set('autoRetry', 2);

        try {
            const leaf = task.subTasks[0] as FailFileTask;
            await provider.retryFailed({ oneShot: false }).done;
            await new Promise(resolve => setTimeout(resolve, 100));

            // 1 次首次 + 1 次首轮重试 + 2 次后台自动重试
            expect(leaf.attempts).toBe(4);
        } finally {
            defaultRetryPolicy.baseDelayMs = baseDelayMs;
            defaultRetryPolicy.maxDelayMs = maxDelayMs;
            storage.set('autoRetry', 0);
        }
    });

    it('取消会中断正在进行的传输，并记为已取消', async () => {
        const provider = new FakeProvider();
        const task = makeTask((parent, target) => new HangingRetryFileTask(parent, target));
        provider.tasks.push(task);
        await task.run();
        const leaf = task.subTasks[0] as HangingRetryFileTask;
        expect(leaf.attempts).toBe(1);

        const handle = provider.retryFailed();
        // 等重试那次真正开始（挂起中）
        for (let i = 0; i < 200 && leaf.attempts < 2; i++) {
            await new Promise(resolve => setTimeout(resolve, 5));
        }
        expect(leaf.attempts).toBe(2);

        handle.cancel();
        const report = await handle.done;

        expect(report.status).toBe('cancelled');
        expect(report.counts.cancelled).toBe(1);
        expect(report.counts.pending).toBe(0);
        // 任务没被标记成“已取消”，仍留在错误列表里，可以再次重试
        expect(leaf.progress.status).toBe('error');
        // 错误恢复成重试前的那一个（而不是“被中断”）
        expect(leaf.state.error?.kind).toBe('unknown');
        expect(task.state.intent).toBe('none');
    });

    it('取消会中断正在进行的展开', async () => {
        storage.set('autoRetry', 0);
        const provider = new FakeProvider();
        let expandCalls = 0;
        const expand: ExpandFn = async (_resource, signal) => {
            expandCalls++;
            if (expandCalls === 1) throw new Error('expand boom');
            await new Promise<void>((_resolve, reject) => {
                signal?.addEventListener('abort', () => {
                    reject(new DOMException('interrupted', 'AbortError'));
                }, { once: true });
            });
        };
        const task = new BaseResourceTask(null, { id: 'root', type: 'post', name: null, meta: {}, source: {} }, {
            engine: 'fake',
            capabilities: ['download'],
            template: '{Name}',
            expand,
            fileTaskFactory: (parent, target) => new FailFileTask(parent, target),
        });
        provider.tasks.push(task);
        await task.init;
        await task.run();
        expect(task.progress.status).toBe('error');

        const handle = provider.retryFailed();
        for (let i = 0; i < 200 && expandCalls < 2; i++) {
            await new Promise(resolve => setTimeout(resolve, 5));
        }
        expect(expandCalls).toBe(2);

        handle.cancel();
        const report = await handle.done;

        expect(report.status).toBe('cancelled');
        expect(report.counts.cancelled).toBe(1);
        expect(task.state.phase).toBe('failed');
        expect(task.state.intent).toBe('none');
        expect(task.progress.status).toBe('error');
    });

    it('多个 provider 共享同一个 TaskStore 时，看到并操作同一份任务列表', async () => {
        const store = new TaskStore();
        const a = new FakeProvider(store);
        const b = new FakeProvider(store);

        const task = makeTask((parent, target) => new FailFileTask(parent, target));
        a.tasks.push(task);
        await task.run();

        // 另一个 provider 立刻能看到同一份任务
        expect(b.tasks).toHaveLength(1);
        expect(b.tasks[0]).toBe(task);

        // 通过任意一个 provider 触发的一键重试，覆盖整份列表
        const report = await b.retryFailed().done;
        expect(report.counts.failed).toBe(1);
        expect(a.tasks[0]).toBe(task);
    });

    describe('hasRetryableTargets（脚本菜单是否显示「一键重试」）', () => {
        it('没有任务时为 false', () => {
            expect(new FakeProvider().hasRetryableTargets()).toBe(false);
        });

        it('存在可重试的失败文件时为 true', async () => {
            const provider = new FakeProvider();
            const task = makeTask((parent, target) => new FailFileTask(parent, target));
            provider.tasks.push(task);
            await task.run();

            expect(provider.hasRetryableTargets()).toBe(true);
        });

        it('失败项全都不可重试时为 false（与 retryFailed 的跳过口径一致）', async () => {
            const provider = new FakeProvider();
            const task = makeTask((parent, target) => new NonRetryableFileTask(parent, target));
            provider.tasks.push(task);
            await task.run();

            expect(provider.hasRetryableTargets()).toBe(false);
        });

        it('全部成功后为 false', async () => {
            const provider = new FakeProvider();
            const task = makeTask((parent, target) => new OkFileTask(parent, target));
            provider.tasks.push(task);
            await task.run();

            expect(provider.hasRetryableTargets()).toBe(false);
        });

        it('可重试与不可重试混合时为 true', async () => {
            const provider = new FakeProvider();
            const retryable = makeTask((parent, target) => new FailFileTask(parent, target));
            const fatal = makeTask((parent, target) => new NonRetryableFileTask(parent, target));
            provider.tasks.push(retryable, fatal);
            await Promise.all([retryable.run(), fatal.run()]);

            expect(provider.hasRetryableTargets()).toBe(true);
        });
    });
});
