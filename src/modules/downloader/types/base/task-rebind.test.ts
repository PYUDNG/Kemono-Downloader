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
import { BaseResourceTask, FileTask, canRebindWith } from './task.js';
import { singleCandidate } from '../../policy.js';
import type { BaseFileTask } from './task.js';
import type { AttemptContext, Transport } from './transport.js';
import type { EngineCapability } from './capabilities.js';
import type { DownloadTarget, ExpandFn, Resource, TaskLike } from '../model.js';

const storage = globalStorage.withKeys('downloader');

/** 记录调用的传输器（能按能力集区分“旧引擎”与“新引擎”） */
class RecordingTransport implements Transport {
    public runs = 0;
    public aborts: boolean[] = [];

    constructor(
        public readonly id: string,
        public readonly capabilities: readonly EngineCapability[],
    ) {}

    async run(task: BaseFileTask): Promise<void> {
        this.runs++;
        task.progress.status = 'complete';
        task.progress.total = task.progress.finished = 1;
    }

    async abort(_task: BaseFileTask, _ctx: AttemptContext, deleteFiles: boolean): Promise<void> {
        this.aborts.push(deleteFiles);
    }
}

const aria2Like = new RecordingTransport('aria2', ['download']);
const fsaLike = new RecordingTransport('fsa', ['download', 'save']);

/** 文字内容候选（save）+ 一个附件候选 */
function postExpand(expandCalls: { count: number }): ExpandFn {
    return async (resource: Resource) => {
        expandCalls.count++;
        resource.name = 'Post';
        resource.meta = { Title: 'T' };
        resource.files = [
            singleCandidate(
                { kind: 'save', name: 'content.txt', path: '__internal_content__', data: 'hello' },
                'content',
            ),
            singleCandidate({
                kind: 'download', name: 'a.jpg', path: '/a.jpg', url: 'https://x/a.jpg',
            }, 'attachment'),
        ];
    };
}

function makeTask(transport: Transport, expand: ExpandFn) {
    return new BaseResourceTask(null, { id: 'root', type: 'post', name: null, meta: {}, source: {} }, {
        engine: transport.id,
        capabilities: transport.capabilities,
        template: '{P}_{Name}',
        expand,
        fileTaskFactory: (parent, target: DownloadTarget) => new FileTask(parent, target, transport),
    });
}

beforeEach(() => {
    vi.restoreAllMocks();
    storage.set('autoRetry', 0);
    // 文字内容：偏好要（能否真的产出由引擎能力决定）
    storage.set('textContent', 'txt');
    aria2Like.runs = 0;
    aria2Like.aborts = [];
    fsaLike.runs = 0;
    fsaLike.aborts = [];
});

describe('BaseResourceTask.rebind（容器级改绑）', () => {
    it('复用已展开的资源：不重新请求 API，文件按新引擎能力重算并全部重下', async () => {
        const expandCalls = { count: 0 };
        const task = makeTask(aria2Like, postExpand(expandCalls));
        await task.init;

        // 旧引擎没有 save：只剩附件，`{P}` 从 1 开始
        expect(expandCalls.count).toBe(1);
        expect(task.subTasks).toHaveLength(1);
        expect((task.subTasks[0] as BaseFileTask).target.path).toBe('1_a.jpg');

        await task.rebind(fsaLike);

        // 不重新展开：expand 仍然只调用过一次
        expect(expandCalls.count).toBe(1);
        // 新引擎支持 save：文字内容回来了，附件顺延到 2
        expect(task.engine).toBe('fsa');
        expect(task.subTasks).toHaveLength(2);
        expect(task.subTasks.map(subTask => (subTask as BaseFileTask).target.path))
            .toEqual(['1_content.txt', '2_a.jpg']);
        // 全部重下：两个叶子都真的跑了一遍
        expect(fsaLike.runs).toBe(2);
        expect(aria2Like.runs).toBe(0);
        // 旧文件不删除
        expect(aria2Like.aborts.every(deleteFiles => deleteFiles === false)).toBe(true);
        // 丢弃记录按新能力重算：没有“被跳过”的项了
        expect(task.state.dropped).toEqual([]);
    });

    it('从支持的引擎换回不支持的引擎：文字内容重新被过滤，编号回到 1', async () => {
        const expandCalls = { count: 0 };
        const task = makeTask(fsaLike, postExpand(expandCalls));
        await task.init;

        expect(task.subTasks.map(subTask => (subTask as BaseFileTask).target.path))
            .toEqual(['1_content.txt', '2_a.jpg']);

        await task.rebind(aria2Like);

        expect(expandCalls.count).toBe(1);
        expect(task.subTasks.map(subTask => (subTask as BaseFileTask).target.path)).toEqual(['1_a.jpg']);
        // 能力不支持的项在设置页已被禁用，按“用户没要”记录，不产生跳过提示
        expect(task.state.dropped).toEqual([
            { name: 'content.txt', role: 'content', reason: 'preference' },
        ]);
    });

    it('递归到子资源任务：子资源的引擎与文件列表一起更新', async () => {
        const expandCalls = { count: 0 };
        const expand: ExpandFn = async (resource) => {
            if (resource.id === 'root') {
                expandCalls.count++;
                resource.name = 'Root';
                resource.meta = {};
                resource.children = [{ id: 'child', type: 'post', name: null, meta: {}, source: {} }];
                return;
            }
            expandCalls.count++;
            resource.name = 'Child';
            resource.meta = {};
            resource.files = [
                singleCandidate(
                    { kind: 'save', name: 'content.txt', path: '__internal_content__', data: 'hi' },
                    'content',
                ),
            ];
        };

        const task = makeTask(aria2Like, expand);
        await task.init;
        await task.init; // children 的 init 是各自独立启动的，这里等它落地

        const child = task.subTasks[0] as BaseResourceTask;
        await child.init;
        expect(child.engine).toBe('aria2');
        expect(child.subTasks).toHaveLength(0);

        await task.rebind(fsaLike);

        const reboundChild = task.subTasks[0] as BaseResourceTask;
        expect(reboundChild.engine).toBe('fsa');
        expect(reboundChild.subTasks).toHaveLength(1);
        expect((reboundChild.subTasks[0] as BaseFileTask).target.path).toBe('1_content.txt');
        // 两个资源都只展开过一次
        expect(expandCalls.count).toBe(2);
    });

    it('引擎相同时是空操作', async () => {
        const expandCalls = { count: 0 };
        const task = makeTask(aria2Like, postExpand(expandCalls));
        await task.init;

        const before = task.subTasks[0];
        expect(await task.rebind(aria2Like)).toBe(false);

        expect(task.subTasks[0]).toBe(before);
        expect(expandCalls.count).toBe(1);
    });
});

describe('canRebindWith（改绑前的通道校验）', () => {
    it('文件任务要求目标引擎支持该写入通道', () => {
        const saveFile = { type: 'file', target: { kind: 'save' } } as unknown as TaskLike;
        const downloadFile = { type: 'file', target: { kind: 'download' } } as unknown as TaskLike;

        expect(canRebindWith(saveFile, ['download', 'save'])).toBe(true);
        // aria2：只有 download，没有 save
        expect(canRebindWith(saveFile, ['download'])).toBe(false);
        expect(canRebindWith(downloadFile, ['download'])).toBe(true);
    });

    it('资源任务恒可改绑（文件列表会按新能力重算）', () => {
        const resource = { type: 'resource' } as unknown as TaskLike;
        expect(canRebindWith(resource, ['download'])).toBe(true);
        expect(canRebindWith(resource, [])).toBe(true);
    });
});
