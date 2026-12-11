import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/utils/helpers/toast/main.js', () => ({
    toast: Object.assign(() => { }, { add: () => { }, remove: () => { } }),
}));
vi.mock('@/styling.js', () => ({
    styling: { applyTo: () => () => { } },
}));

import { createMemoryStore, createZipEntryStore, isExpiredSession, resetZipEntryStoreCache, type ZipEntryStore } from './zip-store.js';

const encoder = new TextEncoder();

describe('内存暂存后端', () => {
    it('写入后可原样读回，写入块与整块数据可以混用', async () => {
        const store = createMemoryStore();
        const writer = await store.begin('task-1');
        await writer.write(encoder.encode('hello '));
        await writer.writeBlob(new Blob(['world']));
        await writer.close();

        const blob = await store.read('task-1');
        expect(await blob.text()).toBe('hello world');
    });

    it('同一 key 再次 begin 会清空旧内容', async () => {
        const store = createMemoryStore();
        const first = await store.begin('task-1');
        await first.write(encoder.encode('old'));
        await first.close();

        const second = await store.begin('task-1');
        await second.write(encoder.encode('new'));
        await second.close();

        expect(await (await store.read('task-1')).text()).toBe('new');
    });

    it('delete 移除单个条目', async () => {
        const store = createMemoryStore();
        const writer = await store.begin('task-1');
        await writer.write(encoder.encode('x'));
        await writer.close();

        await store.delete('task-1');
        expect((await store.read('task-1')).size).toBe(0);
    });

    it('dispose 清空本会话数据，之后仍可继续使用', async () => {
        const store = createMemoryStore();
        const writer = await store.begin('task-1');
        await writer.write(encoder.encode('x'));
        await writer.close();

        await store.dispose();
        expect((await store.read('task-1')).size).toBe(0);

        const again = await store.begin('task-1');
        await again.write(encoder.encode('y'));
        await again.close();
        expect(await (await store.read('task-1')).text()).toBe('y');
    });
});

describe('createZipEntryStore 后端选择', () => {
    /**
     * 构造一个只用于断言 `kind` 的假暂存
     * @param kind 后端标识
     */
    const fakeStore = (kind: 'opfs' | 'idb' | 'memory'): ZipEntryStore => ({
        kind,
        begin: async () => ({
            write: async () => undefined,
            writeBlob: async () => undefined,
            close: async () => undefined,
        }),
        read: async () => new Blob([]),
        delete: async () => undefined,
        dispose: async () => undefined,
    });

    beforeEach(() => {
        resetZipEntryStoreCache();
    });

    it('OPFS 可用时优先使用 OPFS', async () => {
        const idb = vi.fn(async () => fakeStore('idb'));
        const store = await createZipEntryStore({ opfs: async () => fakeStore('opfs'), idb });
        expect(store.kind).toBe('opfs');
        expect(idb).not.toHaveBeenCalled();
    });

    it('OPFS 探测失败时退回 IndexedDB', async () => {
        const memory = vi.fn(() => fakeStore('memory'));
        const store = await createZipEntryStore({
            opfs: async () => { throw new Error('opfs unavailable'); },
            idb: async () => fakeStore('idb'),
            memory,
        });
        expect(store.kind).toBe('idb');
        expect(memory).not.toHaveBeenCalled();
    });

    it('OPFS 与 IndexedDB 都不可用时退回内存', async () => {
        const memory = vi.fn(() => fakeStore('memory'));
        const store = await createZipEntryStore({
            opfs: async () => { throw new Error('opfs unavailable'); },
            idb: async () => { throw new Error('idb unavailable'); },
            memory,
        });
        expect(store.kind).toBe('memory');
        expect(memory).toHaveBeenCalledTimes(1);
    });

    it('同一会话只探测一次', async () => {
        const opfs = vi.fn(async () => fakeStore('opfs'));
        await createZipEntryStore({ opfs, idb: async () => fakeStore('idb') });
        await createZipEntryStore({ opfs, idb: async () => fakeStore('idb') });
        expect(opfs).toHaveBeenCalledTimes(1);
    });
});

describe('isExpiredSession', () => {
    const now = 1_700_000_000_000;
    const hour = 60 * 60 * 1000;

    it('超过保留时长的会话视为过期', () => {
        expect(isExpiredSession(`${ now - 25 * hour }-abcd`, now, 24 * hour)).toBe(true);
    });

    it('保留时长内的会话不算过期', () => {
        expect(isExpiredSession(`${ now - hour }-abcd`, now, 24 * hour)).toBe(false);
    });

    it('解析不出时间戳的会话不清理', () => {
        expect(isExpiredSession('not-a-session', now, 24 * hour)).toBe(false);
    });
});
