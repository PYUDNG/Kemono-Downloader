import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/i18n/main.js', () => {
    // i18n key 代理：任意层级都返回自身，转成字符串时给出占位文本
    const node: unknown = new Proxy(function () { }, {
        get: (_target, prop) => (prop === Symbol.toPrimitive ? () => 'i18n.key' : node),
        apply: () => 'i18n.key',
    });
    return {
        default: { global: { t: (key: unknown) => String(key) } },
        i18nKeys: node,
    };
});
vi.mock('@/utils/helpers/toast/main.js', () => ({
    toast: Object.assign(() => { }, { add: () => { }, remove: () => { } }),
}));
vi.mock('@/styling.js', () => ({
    styling: { applyTo: () => () => { } },
}));

const mocks = vi.hoisted(() => ({
    saveAs: vi.fn(async (_blob: Blob, _name: string) => { }),
    toast: Object.assign(vi.fn(), { add: () => { }, remove: () => { } }),
    /** 保存瞬间的现场（用于断言收尾状态） */
    duringSave: null as null | { finalizing: unknown; status: string },
}));

vi.mock('@/utils/main.js', async importOriginal => {
    const actual = await importOriginal<typeof import('@/utils/main.js')>();
    return {
        ...actual,
        saveAs: async (blob: Blob, name: string) => {
            mocks.duringSave = { finalizing: currentRoot?.state.finalizing ?? null, status: currentRoot?.progress.status ?? '' };
            await mocks.saveAs(blob, name);
        },
        toast: mocks.toast,
    };
});

import { globalStorage } from '@/storage.js';
import { BaseFileTask, BaseResourceTask } from '../../types/base/task.js';
import { collectFileLeaves } from '../../types/base/state.js';
import { singleCandidate } from '../../policy.js';
import { createMemoryStore } from './zip-store.js';
import { createZipPackager, getZipPackager, prepareRebindTransport, resolveZipName, type ZipPackager } from './zip.js';
import { isZipEnabled } from './common.js';
import type { DownloadTarget, ExpandFn, Resource } from '../../types/model.js';

const storage = globalStorage.withKeys('downloader');
const encoder = new TextEncoder();
const ENTITY_TIME = new Date(2023, 0, 2, 3, 4, 5).getTime();

/** 当前测试的根任务（供 saveAs 桩读取现场） */
let currentRoot: BaseResourceTask | null = null;

/** 一定成功的文件任务 */
class OkFileTask extends BaseFileTask {
    protected async doRun(): Promise<void> {
        this.progress.total = 1;
        this.progress.finished = 1;
    }
    protected async doAbort(): Promise<void> { }
    pause(): void { }
    unpause(): void { }
}

/** 首次尝试失败、之后成功的文件任务（模拟「重试补齐」） */
class FlakyFileTask extends OkFileTask {
    public attempts = 0;
    protected override async doRun(): Promise<void> {
        if (++this.attempts === 1) throw new Error('first attempt fails');
        this.progress.total = 1;
        this.progress.finished = 1;
    }
}

/** 一直挂起、直到手动 release 的文件任务（模拟「还在下载」） */
class PendingFileTask extends OkFileTask {
    public release: () => void = () => { };
    protected override async doRun(): Promise<void> {
        await new Promise<void>(resolve => { this.release = resolve; });
        this.progress.total = 1;
        this.progress.finished = 1;
    }
}

/**
 * 等一个条件成立
 * @param predicate 条件
 * @param timeoutMs 超时
 */
async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
    const start = Date.now();
    while (!predicate()) {
        if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout');
        await new Promise(resolve => setTimeout(resolve, 5));
    }
}

/**
 * 设置「下载为 zip」开关（走与设置项相同的存储路径）
 * @param enabled 是否开启
 */
async function setZipEnabled(enabled: boolean): Promise<void> {
    storage.set('providerSettings', { browser: { zip: enabled }, fsa: {}, aria2: {} });
    await waitFor(() => isZipEnabled() === enabled);
}

/**
 * 构造一个资源任务树
 * @param makeLeaf 叶子工厂（按序号决定成功/失败）
 * @param fileCount 文件数
 */
function makeRoot(makeLeaf: (index: number) => (parent: BaseResourceTask, target: DownloadTarget) => BaseFileTask, fileCount = 2): BaseResourceTask {
    const expand: ExpandFn = async resource => {
        resource.name = '测试帖子';
        resource.meta = { Timestamp: ENTITY_TIME };
        resource.files = Array.from({ length: fileCount }, (_, index) => singleCandidate({
            kind: 'download',
            name: `f${ index }.jpg`,
            path: `/f${ index }.jpg`,
            url: `https://example.com/f${ index }.jpg`,
        }));
    };
    const root: Resource = { id: 'root', type: 'post', name: null, meta: {}, source: {} };
    let index = 0;
    return new BaseResourceTask(null, root, {
        engine: 'browser',
        capabilities: ['download', 'save'],
        template: '{Name}',
        expand,
        fileTaskFactory: (parent, target) => makeLeaf(index++)(parent, target),
    });
}

/**
 * 模拟「zip 传输器」把已完成文件的字节写进暂存
 * @param packager 打包器
 * @param root 根任务
 */
async function fillEntries(packager: ZipPackager, root: BaseResourceTask): Promise<void> {
    for (const leaf of collectFileLeaves(root) as BaseFileTask[]) {
        if (leaf.progress.status !== 'complete') continue;
        const writer = await packager.createWriter(leaf.id);
        await writer.write(encoder.encode(`content of ${ leaf.target.path }`));
        await writer.close();
        packager.markComplete(leaf.id, leaf.target.path, ENTITY_TIME);
    }
}

/**
 * 读取 zip 内的条目名（只解析中央目录）
 * @param blob zip 内容
 */
async function zipEntryNames(blob: Blob): Promise<string[]> {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocd = -1;
    for (let i = bytes.byteLength - 22; i >= 0; i--) {
        if (view.getUint32(i, true) === 0x06054b50) {
            eocd = i;
            break;
        }
    }
    if (eocd < 0) throw new Error('EOCD not found');

    const count = view.getUint16(eocd + 10, true);
    let cursor = view.getUint32(eocd + 16, true);
    const names: string[] = [];
    for (let i = 0; i < count; i++) {
        const nameLength = view.getUint16(cursor + 28, true);
        const extraLength = view.getUint16(cursor + 30, true);
        const commentLength = view.getUint16(cursor + 32, true);
        names.push(new TextDecoder().decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength)));
        cursor += 46 + nameLength + extraLength + commentLength;
    }
    return names;
}

/**
 * 取 saveAs 最近一次调用的参数
 */
function lastSaved(): { blob: Blob; name: string } {
    const calls = mocks.saveAs.mock.calls;
    const [blob, name] = calls[calls.length - 1]!;
    return { blob: blob as Blob, name: name as string };
}

describe('resolveZipName', () => {
    it('优先使用资源名', () => {
        expect(resolveZipName({ name: '帖子标题', type: 'post', id: '42' })).toBe('帖子标题.zip');
    });

    it('资源名为空时退回类型-id', () => {
        expect(resolveZipName({ name: null, type: 'posts', id: 'abc' })).toBe('posts-abc.zip');
    });

    it('名字为空字符串时也退回类型-id', () => {
        expect(resolveZipName({ name: '   ', type: 'post', id: 'x' })).toBe('post-x.zip');
    });

    it('清洗不能保存的字符并压平空白', () => {
        expect(resolveZipName({ name: 'a/b:c*?  d', type: 'post', id: '1' }))
            .toBe('a／b：c＊？ d.zip');
    });

    it('已经以 .zip 结尾时不重复补', () => {
        expect(resolveZipName({ name: 'archive.zip', type: 'post', id: '1' })).toBe('archive.zip');
    });

    it('超长名字会被截断', () => {
        const name = resolveZipName({ name: 'a'.repeat(300), type: 'post', id: '1' });
        expect(name.length).toBeLessThanOrEqual(104);
        expect(name.endsWith('.zip')).toBe(true);
    });
});

describe('zip 打包器', () => {
    beforeEach(async () => {
        vi.clearAllMocks();
        mocks.duringSave = null;
        currentRoot = null;
        storage.set('autoRetry', 0);
        await setZipEnabled(false);
    });

    it('整棵树全部成功时自动打包一次并清空暂存', async () => {
        const store = createMemoryStore();
        const packager = createZipPackager(store);
        const root = makeRoot(() => (parent, target) => new OkFileTask(parent, target));
        currentRoot = root;
        packager.attach(root);

        await root.run();
        await fillEntries(packager, root);
        await packager.maybeAutoSave();

        expect(mocks.saveAs).toHaveBeenCalledTimes(1);
        const { blob, name } = lastSaved();
        expect(name).toBe('测试帖子.zip');
        expect(await zipEntryNames(blob)).toEqual(['f0.jpg', 'f1.jpg']);
        // 保存瞬间处于收尾状态
        expect(mocks.duringSave).toEqual({ finalizing: expect.anything(), status: 'finalizing' });
        // 交付完成后不应再能手动打包
        expect(packager.canExport).toBe(false);
        expect(packager.exported).toBe(true);
        expect(root.state.finalizing).toBeNull();
    });

    it('有文件失败时不自动打包，但可以手动打包已成功的部分', async () => {
        const store = createMemoryStore();
        const packager = createZipPackager(store);
        const root = makeRoot(index => index === 0 ?
            (parent, target) => new OkFileTask(parent, target) :
            (parent, target) => new FlakyFileTask(parent, target));
        currentRoot = root;
        packager.attach(root);

        await root.run();
        await fillEntries(packager, root);

        await packager.maybeAutoSave();
        expect(mocks.saveAs).not.toHaveBeenCalled();
        // 给一次「有文件未成功」的提示
        expect(mocks.toast).toHaveBeenCalledTimes(1);

        expect(packager.canExport).toBe(true);
        await packager.exportNow();
        expect(mocks.saveAs).toHaveBeenCalledTimes(1);
        expect(await zipEntryNames(lastSaved().blob)).toEqual(['f0.jpg']);
        // 部分包交付后暂存要保留，供补齐后重新打包
        expect(packager.canExport).toBe(true);
    });

    it('补齐成全部成功后自动再打包一次完整包', async () => {
        const store = createMemoryStore();
        const packager = createZipPackager(store);
        const root = makeRoot(index => index === 0 ?
            (parent, target) => new OkFileTask(parent, target) :
            (parent, target) => new FlakyFileTask(parent, target));
        currentRoot = root;
        packager.attach(root);

        await root.run();
        await fillEntries(packager, root);
        await packager.exportNow();
        expect(await zipEntryNames(lastSaved().blob)).toEqual(['f0.jpg']);

        // 重试失败的那个文件，使其成功
        const failed = (collectFileLeaves(root) as BaseFileTask[]).find(leaf => leaf.progress.status === 'error')!;
        await failed.retry();
        await fillEntries(packager, root);
        await packager.maybeAutoSave();

        expect(mocks.saveAs).toHaveBeenCalledTimes(2);
        expect(await zipEntryNames(lastSaved().blob)).toEqual(['f0.jpg', 'f1.jpg']);
        expect(packager.canExport).toBe(false);
    });

    it('取消后既不自动打包，也不提供手动入口', async () => {
        const store = createMemoryStore();
        const packager = createZipPackager(store);
        const root = makeRoot(() => (parent, target) => new OkFileTask(parent, target));
        currentRoot = root;
        packager.attach(root);

        await root.run();
        await fillEntries(packager, root);
        await root.abort();

        expect(packager.canExport).toBe(false);
        await packager.maybeAutoSave();
        await packager.exportNow();
        expect(mocks.saveAs).not.toHaveBeenCalled();
    });

    it('整棵树被取消时放弃暂存；重新下载会重新启用打包', async () => {
        const store = createMemoryStore();
        const packager = createZipPackager(store);
        const root = makeRoot(() => (parent, target) => new OkFileTask(parent, target), 1);
        currentRoot = root;
        packager.attach(root);
        await root.run();
        await fillEntries(packager, root);
        expect(packager.canExport).toBe(true);

        await root.abort();
        packager.notifyAbort();
        expect(packager.canExport).toBe(false);

        // 模拟「重新下载」：restart 会重置意图并重新开始下载
        root.state.intent = 'none';
        const leaf = (collectFileLeaves(root) as BaseFileTask[])[0]!;
        const writer = await packager.createWriter(leaf.id);
        await writer.write(encoder.encode('again'));
        await writer.close();
        packager.markComplete(leaf.id, leaf.target.path, ENTITY_TIME);
        expect(packager.canExport).toBe(true);
    });

    it('只有整棵树取消才丢弃暂存（单个文件停止不影响）', async () => {
        const store = createMemoryStore();
        const packager = createZipPackager(store);
        const root = makeRoot(() => (parent, target) => new OkFileTask(parent, target), 1);
        currentRoot = root;
        packager.attach(root);
        await root.run();
        await fillEntries(packager, root);

        // 根任务未被取消：通知不应该丢弃暂存
        packager.notifyAbort();
        expect(packager.canExport).toBe(true);
    });

    it('条目路径重复时补序号，不丢数据', async () => {
        const store = createMemoryStore();
        const packager = createZipPackager(store);
        const root = makeRoot(() => (parent, target) => new OkFileTask(parent, target), 1);
        currentRoot = root;
        packager.attach(root);

        await root.run();
        const leaves = collectFileLeaves(root) as BaseFileTask[];
        const first = await packager.createWriter(leaves[0]!.id);
        await first.write(encoder.encode('a'));
        await first.close();
        packager.markComplete(leaves[0]!.id, 'same.jpg', ENTITY_TIME);

        const second = await packager.createWriter('another-task');
        await second.write(encoder.encode('b'));
        await second.close();
        packager.markComplete('another-task', 'same.jpg', ENTITY_TIME);

        await packager.exportNow();
        expect(await zipEntryNames(lastSaved().blob)).toEqual(['same (2).jpg', 'same.jpg']);
    });

    it('条目路径会去掉绝对路径与上级目录', async () => {
        const store = createMemoryStore();
        const packager = createZipPackager(store);
        const root = makeRoot(() => (parent, target) => new OkFileTask(parent, target), 1);
        currentRoot = root;
        packager.attach(root);

        await root.run();
        const leaf = (collectFileLeaves(root) as BaseFileTask[])[0]!;
        const writer = await packager.createWriter(leaf.id);
        await writer.write(encoder.encode('a'));
        await writer.close();
        packager.markComplete(leaf.id, '/../evil/../../a.jpg', ENTITY_TIME);

        await packager.exportNow();
        expect(await zipEntryNames(lastSaved().blob)).toEqual(['evil/a.jpg']);
    });

    it('没有完整条目时不能手动打包', async () => {
        const store = createMemoryStore();
        const packager = createZipPackager(store);
        const root = makeRoot(() => (parent, target) => new OkFileTask(parent, target), 1);
        packager.attach(root);
        await root.run();

        expect(packager.canExport).toBe(false);
        await packager.exportNow();
        expect(mocks.saveAs).not.toHaveBeenCalled();
    });

    it('下载进行中也能手动打包已完成的文件', async () => {
        const store = createMemoryStore();
        const packager = createZipPackager(store);
        // 用容器对象保存，避免 TS 把闭包里的赋值当成没发生（窄化成 never）
        const holder: { pending: PendingFileTask | null } = { pending: null };
        const root = makeRoot(index => index === 0 ?
            (parent, target) => new OkFileTask(parent, target) :
            (parent, target) => (holder.pending = new PendingFileTask(parent, target)), 2);
        currentRoot = root;
        packager.attach(root);

        const running = root.run();
        try {
            await waitFor(() => {
                const leaves = collectFileLeaves(root);
                return leaves[0]?.progress.status === 'complete';
            });
            await fillEntries(packager, root);

            expect(packager.canExport).toBe(true);
            await packager.exportNow();
            expect(mocks.saveAs).toHaveBeenCalledTimes(1);
            expect(await zipEntryNames(lastSaved().blob)).toEqual(['f0.jpg']);
        } finally {
            holder.pending?.release();
            await running;
        }
    }, 15_000);

    it('放弃打包（改绑下载器）后不再打包，也不再提供入口', async () => {
        const store = createMemoryStore();
        const packager = createZipPackager(store);
        const root = makeRoot(() => (parent, target) => new OkFileTask(parent, target), 1);
        currentRoot = root;
        packager.attach(root);
        await root.run();
        await fillEntries(packager, root);

        packager.abandon();
        expect(packager.canExport).toBe(false);
        await packager.exportNow();
        await packager.maybeAutoSave();
        expect(mocks.saveAs).not.toHaveBeenCalled();
    });
});

describe('prepareRebindTransport（改绑到浏览器内置下载器时是否继续打包）', () => {
    beforeEach(async () => {
        vi.clearAllMocks();
        currentRoot = null;
        storage.set('autoRetry', 0);
        await setZipEnabled(false);
    });

    it('开启 zip 时准备打包交付，并标记任务', async () => {
        await setZipEnabled(true);
        const root = makeRoot(() => (parent, target) => new OkFileTask(parent, target), 1);

        const transport = await prepareRebindTransport(root, createMemoryStore());

        expect(transport?.id).toBe('browser');
        expect(root.state.bundled).toBe(true);
        expect(getZipPackager(root)).not.toBeNull();
    });

    it('未开启 zip 时返回 null，不改动任务', async () => {
        const root = makeRoot(() => (parent, target) => new OkFileTask(parent, target), 1);

        expect(await prepareRebindTransport(root, createMemoryStore())).toBeNull();
        expect(root.state.bundled).toBe(false);
        expect(getZipPackager(root)).toBeNull();
    });
});
