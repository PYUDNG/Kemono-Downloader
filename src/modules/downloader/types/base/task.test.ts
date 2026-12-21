import { beforeEach, describe, expect, it, vi } from 'vitest';

// #region mock：避免加载浏览器UI/i18n相关模块

vi.mock('@/i18n/main.js', () => ({
    default: { global: { t: (key: string) => key } },
}));
vi.mock('@/utils/helpers/toast/main.js', () => ({
    toast: Object.assign(() => {}, { add: () => {}, remove: () => {} }),
}));
vi.mock('@/styling.js', () => ({
    styling: { applyTo: () => () => {} },
}));

// #endregion

import { globalStorage } from '@/storage.js';
import { BaseFileTask, BaseResourceTask } from './task.js';
import { singleCandidate } from '../../policy.js';
import type { DownloadOptions, DownloadTarget, ExpandFn, Resource } from '../model.js';

const storage = globalStorage.withKeys('downloader');

/** 测试用叶子任务：立即完成 */
class FakeFileTask extends BaseFileTask {
    public runCalls = 0;

    protected async doRun(): Promise<void> {
        this.progress.status = 'complete';
        this.progress.finished = this.progress.total = 1;
    }
    protected async doAbort(): Promise<void> {
        this.progress.status = 'aborted';
    }
    async run(): Promise<void> {
        this.runCalls++;
        this.progress.status = 'complete';
        this.progress.finished = this.progress.total = 1;
    }
    pause(): void {}
    unpause(): void {}
    async abort(_deleteFiles?: boolean): Promise<void> {
        this.progress.status = 'aborted';
    }
    async retry(): Promise<void> {
        this.progress.status = 'complete';
    }
}

/** 测试用叶子任务：可配置失败 */
class FailingFileTask extends FakeFileTask {
    async run(): Promise<void> {
        this.progress.status = 'error';
    }
}

/** 测试用叶子任务：run挂起直至abort，用于测试终止级联 */
class HangingFileTask extends FakeFileTask {
    private resolveRun: () => void = () => {};

    async run(): Promise<void> {
        await new Promise<void>(resolve => { this.resolveRun = resolve; });
        // 与真实文件任务一致：终止后不再标记完成
        if (this.progress.status !== 'aborted') {
            this.progress.status = 'complete';
        }
    }

    abort(_deleteFiles?: boolean): Promise<void> {
        this.progress.status = 'aborted';
        this.resolveRun();
        return Promise.resolve();
    }
}

/** 构造一个资源任务，展开时填充指定文件与子资源 */
function makeResourceTask(options?: {
    files?: Resource['files'];
    children?: Resource['children'];
    expand?: ExpandFn;
    template?: string;
    capabilities?: string[];
    fileTaskFactory?: (parent: BaseResourceTask, target: DownloadTarget) => BaseFileTask;
    downloadOptions?: DownloadOptions;
}) {
    const expand = options?.expand ?? vi.fn(async (resource: Resource) => {
        resource.name = 'Test Resource';
        resource.meta = { Title: 'T', Creator: 'C' };
        resource.files = options?.files ?? [
            singleCandidate({ kind: 'download', name: 'a.jpg', path: '/a.jpg', url: 'https://x/a.jpg' }),
        ];
        resource.children = options?.children;
    });
    const resource: Resource = {
        id: 'r1', type: 'post', name: null, meta: {}, source: {},
    };
    const task = new BaseResourceTask(null, resource, {
        engine: 'fake',
        capabilities: (options?.capabilities ?? ['download', 'save']) as never,
        template: options?.template ?? '{Name}',
        expand,
        fileTaskFactory: options?.fileTaskFactory ?? ((parent, target) => new FakeFileTask(parent, target)),
        downloadOptions: options?.downloadOptions,
    });
    return { task, resource, expand };
}

beforeEach(() => {
    vi.restoreAllMocks();
});

describe('BaseResourceTask', () => {
    it('init时展开资源并构建文件子任务（应用文件名模板）', async () => {
        const { task, resource, expand } = makeResourceTask({ template: '{Title}_{Name}' });
        await task.init;

        // 第二个参数是本次展开的中断信号（一键重试取消时用）
        expect(expand).toHaveBeenCalledWith(resource, expect.any(AbortSignal));
        expect(task.name).toBe('Test Resource');
        expect(task.subTasks).toHaveLength(1);
        expect(task.subTasks[0].type).toBe('file');
        // 文件名模板已应用（meta链 + 文件信息）
        expect((task.subTasks[0] as BaseFileTask).target.path).toBe('T_a.jpg');
        expect(task.progress.total).toBe(1);
    });

    it('引擎不支持 textContent 时过滤文字内容文件，{P} 从 1 开始', async () => {
        storage.set('textContent', 'txt');
        const { task } = makeResourceTask({
            template: '{P}_{Name}',
            capabilities: ['download'],
            files: [
                singleCandidate(
                    { kind: 'save', name: 'content.txt', path: '__internal_content__', data: 'hello' },
                    'content',
                ),
                singleCandidate({ kind: 'download', name: 'a.jpg', path: '/a.jpg', url: 'https://x/a.jpg' }),
            ],
        });
        await task.init;

        expect(task.subTasks).toHaveLength(1);
        expect((task.subTasks[0] as BaseFileTask).target.path).toBe('1_a.jpg');
        // 引擎不支持时该设置项在设置页已被禁用并显示为“不下载”，因此按“用户没要”记录（不产生跳过提示）
        expect(task.state.dropped).toEqual([
            { name: 'content.txt', role: 'content', reason: 'preference' },
        ]);
    });

    it('引擎支持 textContent 时保留文字内容文件，附件从 2 开始编号', async () => {
        storage.set('textContent', 'txt');
        const { task } = makeResourceTask({
            template: '{P}_{Name}',
            capabilities: ['download', 'save'],
            files: [
                singleCandidate(
                    { kind: 'save', name: 'content.txt', path: '__internal_content__', data: 'hello' },
                    'content',
                ),
                singleCandidate({ kind: 'download', name: 'a.jpg', path: '/a.jpg', url: 'https://x/a.jpg' }),
            ],
        });
        await task.init;

        expect(task.subTasks).toHaveLength(2);
        expect((task.subTasks[0] as BaseFileTask).target.path).toBe('1_content.txt');
        expect((task.subTasks[1] as BaseFileTask).target.path).toBe('2_a.jpg');
    });

    it('run递归执行子任务并聚合进度与状态', async () => {
        const { task } = makeResourceTask({ files: [
            singleCandidate({ kind: 'download', name: 'a.jpg', path: '/a.jpg', url: 'https://x/a.jpg' }),
            singleCandidate({ kind: 'download', name: 'b.jpg', path: '/b.jpg', url: 'https://x/b.jpg' }),
        ] });
        await task.init;
        await task.run();

        expect(task.progress.status).toBe('complete');
        expect(task.progress.finished).toBe(2);
        expect((task.subTasks[0] as FakeFileTask).runCalls).toBe(1);
    });

    it('任一子任务失败时任务整体为error', async () => {
        const { task } = makeResourceTask({
            files: [
                singleCandidate({ kind: 'download', name: 'a.jpg', path: '/a.jpg', url: 'https://x/a.jpg' }),
                singleCandidate({ kind: 'download', name: 'b.jpg', path: '/b.jpg', url: 'https://x/b.jpg' }),
            ],
            fileTaskFactory: (parent, target) =>
                target.path === 'a.jpg' ?
                    new FakeFileTask(parent, target) :
                    new FailingFileTask(parent, target),
        });
        await task.init;
        await task.run();

        expect(task.progress.status).toBe('error');
        expect(task.progress.finished).toBe(1);
    });

    it('abort级联终止子任务并保持aborted状态', async () => {
        const { task } = makeResourceTask({
            fileTaskFactory: (parent, target) => new HangingFileTask(parent, target),
        });
        await task.init;

        // 开始运行（子任务挂起）
        const runPromise = task.run();
        await new Promise(resolve => setTimeout(resolve, 10));
        await task.abort(false);
        await runPromise;

        expect(task.progress.status).toBe('aborted');
        expect(task.subTasks[0].progress.status).toBe('aborted');
    });

    it('展开失败时任务进入error，retry重新展开并执行', async () => {
        let fail = true;
        const expand: ExpandFn = async (resource) => {
            if (fail) throw new Error('network error');
            resource.name = 'Retried';
            resource.meta = {};
            resource.files = [
                singleCandidate({ kind: 'download', name: 'a.jpg', path: '/a.jpg', url: 'https://x/a.jpg' }),
            ];
        };
        const { task } = makeResourceTask({ expand });

        await task.init;
        expect(task.progress.status).toBe('error');
        expect(task.subTasks).toHaveLength(0);

        // 恢复网络并重试
        fail = false;
        await task.retry();

        expect(task.progress.status).toBe('complete');
        expect(task.name).toBe('Retried');
        expect(task.subTasks).toHaveLength(1);
    });

    it('pause在不支持pause feature时抛出FeatureNotSupportedError', async () => {
        const { task } = makeResourceTask({ capabilities: [] });
        await task.init;
        expect(() => task.pause()).toThrow('Feature not supported');
    });

    it('pause在支持pause feature时转发给子任务并置为paused', async () => {
        const { task } = makeResourceTask({ capabilities: ['download', 'pause'] });
        await task.init;
        await task.pause();
        expect(task.progress.status).toBe('paused');
    });

    it('支持嵌套子资源：children递归构建子任务', async () => {
        const { task } = makeResourceTask({
            expand: async (resource) => {
                resource.name = 'Root';
                resource.meta = {};
                if (resource.id === 'r1') {
                    // 根资源：声明一个子资源
                    resource.children = [{
                        id: 'child', type: 'post', name: null, meta: {}, source: {},
                    }];
                } else {
                    // 子资源：填充文件
                    resource.name = 'Child';
                    resource.files = [
                        singleCandidate({ kind: 'download', name: 'c.jpg', path: '/c.jpg', url: 'https://x/c.jpg' }),
                    ];
                }
            },
        });
        await task.init;

        expect(task.subTasks).toHaveLength(1);
        expect(task.subTasks[0].type).toBe('resource');
        await task.run();
        expect(task.progress.status).toBe('complete');
        expect(task.progress.finished).toBe(1);
        // 子资源的文件任务也存在
        expect((task.subTasks[0] as BaseResourceTask).subTasks).toHaveLength(1);
    });

    it('下载选项按扩展名构建文件子任务，并在 state 上保留（供任务行展示）', async () => {
        const { task } = makeResourceTask({
            files: [
                singleCandidate({ kind: 'download', name: 'a.jpg', path: '/a.jpg', url: 'https://x/a.jpg' }),
                singleCandidate({ kind: 'download', name: 'b.mp4', path: '/b.mp4', url: 'https://x/b.mp4' }),
            ],
            downloadOptions: { extensions: ['jpg'] },
        });
        await task.init;

        expect(task.subTasks).toHaveLength(1);
        expect((task.subTasks[0] as BaseFileTask).target.path).toBe('a.jpg');
        expect(task.state.downloadOptions).toEqual({ extensions: ['jpg'] });
        expect(task.state.dropped).toHaveLength(1);
    });
});
