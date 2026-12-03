import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/i18n/main.js', () => ({
    default: { global: { t: (key: string) => key } },
}));
vi.mock('@/utils/helpers/toast/main.js', () => ({
    toast: Object.assign(() => {}, { add: () => {}, remove: () => {} }),
}));
vi.mock('@/styling.js', () => ({
    styling: { applyTo: () => () => {} },
}));

import { globalStorage } from '@/storage.js';
import { BaseFileTask, BaseResourceTask } from './task.js';
import { singleCandidate } from '../../policy.js';
import type { DownloadTarget, ExpandFn } from '../model.js';

const storage = globalStorage.withKeys('downloader');

class FlakyFileTask extends BaseFileTask {
    public engine = 'fake';
    public attempts = 0;

    constructor(parent: BaseResourceTask | null, target: DownloadTarget, private readonly failures: number) {
        super(parent, target);
    }

    protected async doRun(): Promise<void> {
        this.attempts++;
        if (this.attempts <= this.failures) throw new Error('network flaky');
    }
    protected async doAbort(): Promise<void> {}
    pause(): void {}
    unpause(): void {}
}

function makeTask(fileTaskFactory: (parent: BaseResourceTask, target: DownloadTarget) => BaseFileTask) {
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

describe('retry policy', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        // 固定 jitter，让退避时间可预测
        vi.spyOn(Math, 'random').mockReturnValue(0.5);
        storage.set('autoRetry', 2);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('autoRetry=2 时失败叶子最多尝试 3 次（首次 + 2 次重试）', async () => {
        const task = makeTask((parent, target) => new FlakyFileTask(parent, target, 2));
        const run = task.run();

        // 首次失败 -> 800ms 后第 2 次 -> 再 1600ms 后第 3 次成功
        await vi.advanceTimersByTimeAsync(0);
        expect(task.progress.status).toBe('error');
        const leaf = task.subTasks[0] as FlakyFileTask;
        expect(leaf.attempts).toBe(1);
        expect(leaf.state.retryAt).not.toBeNull();

        await vi.advanceTimersByTimeAsync(800);
        expect(leaf.attempts).toBe(2);
        await vi.advanceTimersByTimeAsync(1600);

        await run;
        expect(leaf.attempts).toBe(3);
        expect(task.progress.status).toBe('complete');
    });

    it('autoRetry=3 且一直失败时共尝试 4 次后停在 error', async () => {
        storage.set('autoRetry', 3);
        const task = makeTask((parent, target) => new FlakyFileTask(parent, target, Number.POSITIVE_INFINITY));
        const run = task.run();

        // 800 + 1600 + 3200
        await vi.advanceTimersByTimeAsync(5600);
        await run;

        const leaf = task.subTasks[0] as FlakyFileTask;
        expect(leaf.attempts).toBe(4);
        expect(leaf.state.maxRetries).toBe(3);
        expect(task.progress.status).toBe('error');
    });

    it('退避期间 abort 会唤醒等待并停止后续重试', async () => {
        storage.set('autoRetry', -1);
        const task = makeTask((parent, target) => new FlakyFileTask(parent, target, Number.POSITIVE_INFINITY));
        const run = task.run();

        await vi.advanceTimersByTimeAsync(0);
        const leaf = task.subTasks[0] as FlakyFileTask;
        expect(leaf.attempts).toBe(1);
        expect(leaf.state.retryAt).not.toBeNull();

        await task.abort(false);
        await run;

        expect(leaf.attempts).toBe(1);
        expect(task.progress.status).toBe('aborted');
    });

    it('expand 失败也按 autoRetry 退避重试', async () => {
        let attempts = 0;
        const expand: ExpandFn = async resource => {
            attempts++;
            if (attempts <= 2) throw new Error('api down');
            resource.name = 'root';
            resource.meta = {};
            resource.files = [singleCandidate({ kind: 'download', name: 'a.jpg', path: '/a.jpg', url: 'https://x/a.jpg' })];
        };
        const task = new BaseResourceTask(null, { id: 'root', type: 'post', name: null, meta: {}, source: {} }, {
            engine: 'fake',
            capabilities: ['download'],
            template: '{Name}',
            expand,
            fileTaskFactory: (parent, target) => new FlakyFileTask(parent, target, 0),
        });

        const run = task.run();
        await vi.advanceTimersByTimeAsync(800);
        await vi.advanceTimersByTimeAsync(1600);
        await run;

        expect(attempts).toBe(3);
        expect(task.progress.status).toBe('complete');
    });
});
