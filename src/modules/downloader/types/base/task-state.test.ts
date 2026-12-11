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

import { effect, nextTick } from 'vue';
import { globalStorage } from '@/storage.js';
import { BaseFileTask, BaseResourceTask } from './task.js';
import { singleCandidate } from '../../policy.js';
import { firstError } from './state.js';
import type { DownloadTarget, ExpandFn, Resource } from '../model.js';

class OkFileTask extends BaseFileTask {

    protected async doRun(): Promise<void> {
        this.progress.total = 1;
        this.progress.finished = 1;
    }
    protected async doAbort(): Promise<void> {}
    pause(): void {}
    unpause(): void {}
}

class FailFileTask extends OkFileTask {
    protected override async doRun(): Promise<void> {
        throw new Error('always fail');
    }
}

class PendingFileTask extends OkFileTask {
    public release: () => void = () => {};
    protected override async doRun(): Promise<void> {
        await new Promise<void>(resolve => { this.release = resolve; });
    }
}

function makeTask(options: {
    files?: Resource['files'];
    children?: Resource['children'];
    expand?: ExpandFn;
    fileTaskFactory?: (parent: BaseResourceTask, target: DownloadTarget) => BaseFileTask;
}) {
    const expand = options.expand ?? (async (resource: Resource) => {
        resource.name = 'Test Resource';
        resource.meta = {};
        resource.files = options.files ?? [
            singleCandidate({ kind: 'download', name: 'a.jpg', path: '/a.jpg', url: 'https://x/a.jpg' }),
        ];
        resource.children = options.children;
    });
    const resource: Resource = { id: 'root', type: 'post', name: null, meta: {}, source: {} };
    return new BaseResourceTask(null, resource, {
        engine: 'fake',
        capabilities: ['download'],
        template: '{Name}',
        expand,
        fileTaskFactory: options.fileTaskFactory ?? ((parent, target) => new OkFileTask(parent, target)),
    });
}

describe('task state regression', () => {
    beforeEach(() => {
        // 这些用例只验证单次执行/手动重试，关闭自动重试避免退避拖慢测试
        globalStorage.withKeys('downloader').set('autoRetry', 0);
    });

    it('重试仍失败时父任务保持 error，不能被标成 complete', async () => {
        const task = makeTask({
            files: [
                singleCandidate({ kind: 'download', name: 'a.jpg', path: '/a.jpg', url: 'https://x/a.jpg' }),
                singleCandidate({ kind: 'download', name: 'b.jpg', path: '/b.jpg', url: 'https://x/b.jpg' }),
            ],
            fileTaskFactory: (parent, target) =>
                target.path.includes('a.jpg') ? new OkFileTask(parent, target) : new FailFileTask(parent, target),
        });

        await task.init;
        await task.run();
        expect(task.progress.status).toBe('error');
        expect(task.progress.finished).toBe(1);

        await task.retry();
        expect(task.progress.status).toBe('error');
        expect(task.progress.finished).toBe(1);
        expect(task.subTasks.map(subTask => subTask.progress.status)).toEqual(['complete', 'error']);
    });

    it('子资源重新展开成功时根任务收敛为 complete', async () => {
        let childAttempts = 0;
        const expand: ExpandFn = async resource => {
            if (resource.id === 'root') {
                resource.name = 'root';
                resource.meta = {};
                resource.children = [{ id: 'child', type: 'post', name: null, meta: {}, source: {} }];
            } else {
                childAttempts++;
                if (childAttempts === 1) throw new Error('api down once');
                resource.name = 'child';
                resource.meta = {};
                resource.files = [
                    singleCandidate({ kind: 'download', name: 'a.jpg', path: '/a.jpg', url: 'https://x/a.jpg' }),
                ];
            }
        };
        const task = makeTask({ expand });

        await task.init;
        await task.run();
        expect(task.progress.status).toBe('error');

        await task.retry();
        expect(task.progress.status).toBe('complete');
        expect(task.progress.finished).toBe(1);
    });

    it('展开失败 + 0 子任务时是 error，不是 complete', async () => {
        const task = makeTask({ expand: async () => { throw new Error('404'); } });
        await task.init;
        expect(task.progress.status).toBe('error');
        await task.retry();
        expect(task.progress.status).toBe('error');
    });

    it('展开完成但尚未 run 时是 queue，不是 complete', async () => {
        const task = makeTask({ files: [] });
        await task.init;
        expect(task.progress.status).toBe('queue');

        await task.run();
        expect(task.progress.status).toBe('complete');
    });

    it('name 只通过 state 更新也能触发 UI effect', async () => {
        const task = makeTask({});
        let runs = 0;
        let observed: string | null = null;
        effect(() => {
            runs++;
            observed = task.name;
        });

        await task.init;
        await nextTick();

        expect(runs).toBeGreaterThan(1);
        expect(observed).toBe('Test Resource');
    });

    it('叶子真正开始传输前保持 queue，不会被提前标成 ongoing', async () => {
        const task = makeTask({
            fileTaskFactory: (parent, target) => new PendingFileTask(parent, target),
        });
        await task.init;

        const run = task.run();
        const leaf = task.subTasks[0] as PendingFileTask;
        await Promise.resolve();

        expect(leaf.progress.status).toBe('queue');

        leaf.release();
        await run;
        expect(leaf.progress.status).toBe('complete');
    });

    it('子资源仍在展开时，父任务 run() 也必须把它纳入编排', async () => {
        let releaseChild: () => void = () => {};
        const expand: ExpandFn = async resource => {
            if (resource.id === 'root') {
                resource.name = 'root';
                resource.meta = {};
                resource.children = [{ id: 'child', type: 'post', name: null, meta: {}, source: {} }];
                return;
            }
            // 子资源展开故意晚于父 run() 开始
            await new Promise<void>(resolve => { releaseChild = resolve; });
            resource.name = 'child';
            resource.meta = {};
            resource.files = [
                singleCandidate({ kind: 'download', name: 'a.jpg', path: '/a.jpg', url: 'https://x/a.jpg' }),
            ];
        };

        const task = makeTask({ expand });
        await task.init;

        const run = task.run();
        // 让父任务先进入 map（此时子资源仍在 expanding，状态为 ongoing）
        await Promise.resolve();
        await Promise.resolve();
        releaseChild();
        await run;

        expect(task.progress.status).toBe('complete');
        expect(task.subTasks[0]?.progress.status).toBe('complete');
    });

    it('error 状态可以被 abort 覆盖（不再只处理 queue/ongoing）', async () => {
        const task = makeTask({
            fileTaskFactory: (parent, target) => new FailFileTask(parent, target),
        });
        await task.init;
        await task.run();
        expect(task.progress.status).toBe('error');
        expect(firstError(task)).not.toBeNull();

        await task.abort(false);
        expect(task.progress.status).toBe('aborted');
        // 取消后保留的旧错误不能继续被当成失败任务
        expect(firstError(task)).toBeNull();
    });
});

describe('finalizing（下载后的收尾阶段）', () => {
    beforeEach(() => {
        globalStorage.withKeys('downloader').set('autoRetry', 0);
    });

    it('收尾进度覆盖派生状态与进度数值', async () => {
        const task = makeTask({
            fileTaskFactory: (parent, target) => new OkFileTask(parent, target),
        });
        await task.init;
        await task.run();
        expect(task.progress.status).toBe('complete');

        task.state.finalizing = { label: '打包中', total: 200, finished: 50 };
        expect(task.progress.status).toBe('finalizing');
        expect(task.progress.total).toBe(200);
        expect(task.progress.finished).toBe(50);

        task.state.finalizing = { label: '打包中', total: 200, finished: 200 };
        expect(task.progress.finished).toBe(200);

        // 收尾结束后回到派生状态
        task.state.finalizing = null;
        expect(task.progress.status).toBe('complete');
        expect(task.progress.total).toBe(1);
    });

    it('取消优先于收尾阶段', async () => {
        const task = makeTask({
            fileTaskFactory: (parent, target) => new OkFileTask(parent, target),
        });
        await task.init;
        await task.run();

        task.state.finalizing = { label: '打包中', total: 10, finished: 1 };
        await task.abort(false);
        expect(task.progress.status).toBe('aborted');
    });
});

