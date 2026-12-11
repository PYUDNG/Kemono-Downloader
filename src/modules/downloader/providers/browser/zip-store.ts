import { logger as globalLogger } from "@/utils/main.js";
import { openDB, type DBSchema, type IDBPDatabase } from "idb";

/**
 * zip 条目暂存
 *
 * 目的：打包前把已下载的条目字节放在「不是 JS 堆」的地方，尽量别把大文件压在内存里。
 * 顺序：OPFS（真磁盘、可流式写）→ IndexedDB（浏览器托管、可持久化）→ 内存 Blob（最后兜底）。
 * 三者行为一致：`begin` 覆盖同名条目，`read` 返回 Blob，`dispose` 只清数据且之后仍可继续使用。
 *
 * 命名空间：所有持久化数据都放在本项目专属的命名空间下（OPFS 目录 / IndexedDB 库名 + 对象存储名），
 * 避免与站点代码或将来其它脚本抢用同名资源。
 */

const logger = globalLogger.withPath('downloader', 'provider', 'browser', 'zip-store');

/** OPFS 根目录（本项目专属命名空间） */
const OPFS_NAMESPACE = 'kemono-downloader';
/** OPFS 根目录下的暂存目录 */
const OPFS_STAGING = 'zip-staging';

/** IndexedDB 库名（本项目专属命名空间） */
const IDB_NAME = 'kemono-downloader.provider.browser.zip';
/** IndexedDB 对象存储名 */
const IDB_STORE = 'zip-chunks';

/** 旧会话的保留时长：超过它的暂存目录/记录会在下次启动时被清理 */
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

/** IndexedDB 写入的攒批大小：把"每块一次事务"压到"每 4 MiB 一次事务" */
const IDB_FLUSH_BYTES = 4 * 1024 * 1024;

/** 会话 id 的上界字符串（用于构造 IndexedDB 范围查询） */
const SESSION_KEY_MAX = '\uffff';

/**
 * 一个条目的写入句柄
 */
export interface ZipEntryWriter {
    /** 追加一块数据 */
    write(chunk: Uint8Array): Promise<void>;

    /** 追加一整块数据（避免再切片） */
    writeBlob(blob: Blob): Promise<void>;

    /** 关闭写入（提交已写入的内容） */
    close(): Promise<void>;
}

/**
 * zip 条目暂存
 */
export interface ZipEntryStore {
    /** 实际使用的后端，便于日志与界面提示 */
    readonly kind: 'opfs' | 'idb' | 'memory';

    /**
     * 打开一个条目用于写入（同名条目会被清空重写）
     * @param key 条目键（使用文件任务 id，重试时复用同一条目）
     */
    begin(key: string): Promise<ZipEntryWriter>;

    /**
     * 读回一个完整条目
     * @param key 条目键
     */
    read(key: string): Promise<Blob>;

    /**
     * 删除一个条目（忽略不存在）
     * @param key 条目键
     */
    delete(key: string): Promise<void>;

    /** 清空本会话的全部暂存数据（之后仍可继续使用） */
    dispose(): Promise<void>;

    /**
     * 清理过期会话（模块内部使用；内存后端没有需要清理的持久化数据）  
     * @param ttlMs 会话保留时长
     */
    sweep?(ttlMs: number): Promise<void>;
}

/**
 * 可替换的后端工厂（测试注入用）
 */
export interface ZipStoreBackends {
    opfs: () => Promise<ZipEntryStore>;
    idb: () => Promise<ZipEntryStore>;
    memory: () => ZipEntryStore;
}

/** 当前会话 id（<创建时间戳>-<随机后缀>，时间戳用于清理旧会话） */
const sessionId = `${ Date.now() }-${ Math.random().toString(36).slice(2, 8) }`;

/** 会话缓存：一次会话只探测一次，避免每次下载都试一遍 OPFS */
let cached: Promise<ZipEntryStore> | null = null;

/** pagehide 清理是否已注册 */
let unloadRegistered = false;

/**
 * 取本会话的暂存实现（首次调用时按 OPFS → IndexedDB → 内存 顺序探测）  
 * 探测结果在本会话内缓存；`backends` 仅供测试注入
 */
export function createZipEntryStore(backends?: Partial<ZipStoreBackends>): Promise<ZipEntryStore> {
    if (cached) return cached;

    const factories: ZipStoreBackends = {
        opfs: backends?.opfs ?? createOpfsStore,
        idb: backends?.idb ?? createIdbStore,
        memory: backends?.memory ?? createMemoryStore,
    };

    cached = (async () => {
        for (const [kind, create] of [
            ['opfs', factories.opfs],
            ['idb', factories.idb],
        ] as const) {
            try {
                const store = await create();
                logger.simple('Detail', `zip staging backend: ${ store.kind }`);
                registerUnloadCleanup();
                void sweepExpiredSessions(store).catch(() => undefined);
                return store;
            } catch (err) {
                logger.simple('Warning', `zip staging backend "${ kind }" unavailable, falling back`);
                logger.asLevel('Warning', err);
            }
        }

        const store = factories.memory();
        logger.simple('Detail', `zip staging backend: ${ store.kind }`);
        registerUnloadCleanup();
        return store;
    })().catch(err => {
        // 连内存后端都失败（理论上不会）：清掉缓存，下次重新探测
        cached = null;
        throw err;
    });

    return cached;
}

/**
 * 清空会话缓存（测试用）
 */
export function resetZipEntryStoreCache(): void {
    cached = null;
}

/**
 * 只在页面存活期间清理本会话暂存，避免用户"下完直接关标签页"留下残留
 */
function registerUnloadCleanup(): void {
    if (unloadRegistered) return;
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    unloadRegistered = true;
    window.addEventListener('pagehide', () => {
        // 页面卸载时不做任何等待，尽力而为
        void cached?.then(store => store.dispose()).catch(() => undefined);
    });
}

/**
 * 会话目录名/键里是否带创建时间戳
 * @param name 会话 id
 */
function sessionCreatedAt(name: string): number | null {
    const value = Number(name.split('-')[0]);
    return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * 会话是否已经过期（超过保留时长）  
 * 无法解析出时间戳的会话不清理，避免误删
 * @param name 会话 id
 * @param now 当前时间
 * @param ttlMs 保留时长
 */
export function isExpiredSession(name: string, now: number = Date.now(), ttlMs: number = SESSION_TTL_MS): boolean {
    const createdAt = sessionCreatedAt(name);
    if (createdAt === null) return false;
    return now - createdAt >= ttlMs;
}

/**
 * 清理过期会话（超过 {@link SESSION_TTL_MS} 的旧会话；不动当前会话与其它存活会话）
 * @param store 暂存实现
 */
async function sweepExpiredSessions(store: ZipEntryStore): Promise<void> {
    if (typeof store.sweep === 'function') await store.sweep(SESSION_TTL_MS);
}

// #region OPFS 后端

/**
 * OPFS 后端：条目按文件写到本项目的暂存目录，逐块落盘、不占 JS 堆
 */
async function createOpfsStore(): Promise<ZipEntryStore> {
    const storage = navigator.storage;
    if (!storage || typeof storage.getDirectory !== 'function')
        throw new Error('navigator.storage.getDirectory is unavailable');

    const root = await storage.getDirectory();
    const appDir = await root.getDirectoryHandle(OPFS_NAMESPACE, { create: true });
    const stagingDir = await appDir.getDirectoryHandle(OPFS_STAGING, { create: true });

    /** 本会话目录：首次写入时创建；dispose 后置空，下次写入重建 */
    let dir: FileSystemDirectoryHandle | null = null;

    const ensureDir = async (): Promise<FileSystemDirectoryHandle> =>
        dir ??= await stagingDir.getDirectoryHandle(sessionId, { create: true });

    /** 探测：建目录 + 写 1 字节 + 读回校验（只靠 API 存在性判断不可靠） */
    const probe = async (): Promise<void> => {
        const sessionDir = await ensureDir();
        const file = await sessionDir.getFileHandle('probe', { create: true });
        const writable = await file.createWritable({ keepExistingData: false });
        await writable.write(new Uint8Array([0x7a]));
        await writable.close();
        const bytes = new Uint8Array(await (await file.getFile()).arrayBuffer());
        if (bytes.byteLength !== 1 || bytes[0] !== 0x7a)
            throw new Error('opfs probe readback mismatch');
        await sessionDir.removeEntry('probe');
    };

    await probe();

    const store: ZipEntryStore = {
        kind: 'opfs',

        async begin(key: string): Promise<ZipEntryWriter> {
            const sessionDir = await ensureDir();
            const file = await sessionDir.getFileHandle(key, { create: true });
            const writable = await file.createWritable({ keepExistingData: false });
            return {
                write: chunk => writable.write(chunk as unknown as FileSystemWriteChunkType),
                writeBlob: blob => writable.write(blob),
                close: () => writable.close(),
            };
        },

        async read(key: string): Promise<Blob> {
            const sessionDir = await ensureDir();
            const file = await sessionDir.getFileHandle(key);
            return file.getFile();
        },

        async delete(key: string): Promise<void> {
            const sessionDir = await ensureDir();
            await sessionDir.removeEntry(key).catch(() => undefined);
        },

        async dispose(): Promise<void> {
            if (!dir) return;
            const current = dir;
            dir = null;
            await stagingDir.removeEntry(current.name, { recursive: true }).catch(() => undefined);
        },

        async sweep(ttlMs: number): Promise<void> {
            const now = Date.now();
            for await (const name of stagingDir.keys()) {
                if (name === sessionId) continue;
                if (!isExpiredSession(name, now, ttlMs)) continue;
                await stagingDir.removeEntry(name, { recursive: true }).catch(() => undefined);
            }
        },
    };

    return store;
}

// #endregion

// #region IndexedDB 后端

/** 一条分片记录 */
interface ZipChunkRecord {
    /** 分片内容（攒批后写入） */
    blob: Blob;
}

interface ZipDB extends DBSchema {
    'zip-chunks': {
        key: [string, string, number];
        value: ZipChunkRecord;
    };
}

/**
 * IndexedDB 后端：按 `[会话, 条目, 序号]` 分片存储，攒批写入
 */
async function createIdbStore(): Promise<ZipEntryStore> {
    if (typeof indexedDB === 'undefined') throw new Error('indexedDB is unavailable');

    const db: IDBPDatabase<ZipDB> = await openDB<ZipDB>(IDB_NAME, 1, {
        upgrade(database) {
            if (!database.objectStoreNames.contains(IDB_STORE)) database.createObjectStore(IDB_STORE);
        },
    });

    /** 探测：写入 + 读回 + 删除 */
    const probeKey: [string, string, number] = [sessionId, 'probe', 0];
    await db.put(IDB_STORE, { blob: new Blob([new Uint8Array([0x7a])]) }, probeKey);
    const probeBack = await db.get(IDB_STORE, probeKey);
    await db.delete(IDB_STORE, probeKey);
    if (!probeBack || probeBack.blob.size !== 1) throw new Error('idb probe readback mismatch');

    /** 某个条目全部分片的键范围 */
    const entryRange = (key: string): IDBKeyRange =>
        IDBKeyRange.bound([sessionId, key, 0], [sessionId, key, Number.MAX_SAFE_INTEGER]);

    /** 本会话全部分片的键范围 */
    const sessionRange = (): IDBKeyRange =>
        IDBKeyRange.bound([sessionId, '', 0], [sessionId, SESSION_KEY_MAX, Number.MAX_SAFE_INTEGER]);

    const store: ZipEntryStore = {
        kind: 'idb',

        async begin(key: string): Promise<ZipEntryWriter> {
            // 重试会复用同一个条目键：先清掉旧分片，再从 0 开始编号
            await db.delete(IDB_STORE, entryRange(key));
            let seq = 0;
            let buffered: BlobPart[] = [];
            let bufferedBytes = 0;

            const flush = async (): Promise<void> => {
                if (!buffered.length) return;
                const blob = new Blob(buffered);
                buffered = [];
                bufferedBytes = 0;
                await db.put(IDB_STORE, { blob }, [sessionId, key, seq++]);
            };

            return {
                async write(chunk: Uint8Array): Promise<void> {
                    buffered.push(chunk as unknown as BlobPart);
                    bufferedBytes += chunk.byteLength;
                    if (bufferedBytes >= IDB_FLUSH_BYTES) await flush();
                },
                async writeBlob(blob: Blob): Promise<void> {
                    buffered.push(blob);
                    bufferedBytes += blob.size;
                    if (bufferedBytes >= IDB_FLUSH_BYTES) await flush();
                },
                close: flush,
            };
        },

        async read(key: string): Promise<Blob> {
            const records = await db.getAll(IDB_STORE, entryRange(key));
            return new Blob(records.map(record => record.blob));
        },

        async delete(key: string): Promise<void> {
            await db.delete(IDB_STORE, entryRange(key));
        },

        async dispose(): Promise<void> {
            await db.delete(IDB_STORE, sessionRange());
        },

        async sweep(ttlMs: number): Promise<void> {
            const now = Date.now();
            const keys = await db.getAllKeys(IDB_STORE);
            const sessions = new Set(keys.map(key => key[0]));
            for (const session of sessions) {
                if (session === sessionId) continue;
                if (!isExpiredSession(session, now, ttlMs)) continue;
                await db.delete(IDB_STORE, IDBKeyRange.bound(
                    [session, '', 0],
                    [session, SESSION_KEY_MAX, Number.MAX_SAFE_INTEGER],
                ));
            }
        },
    };

    return store;
}

// #endregion

// #region 内存后端

/**
 * 内存后端（最后兜底）：分块 Blob 累加，交付时拼成复合 Blob（不复制底层数据）
 */
export function createMemoryStore(): ZipEntryStore {
    const entries = new Map<string, Blob[]>();

    return {
        kind: 'memory',

        async begin(key: string): Promise<ZipEntryWriter> {
            entries.set(key, []);
            const chunks = entries.get(key)!;
            return {
                async write(chunk: Uint8Array): Promise<void> {
                    chunks.push(new Blob([chunk as unknown as BlobPart]));
                },
                async writeBlob(blob: Blob): Promise<void> {
                    chunks.push(blob);
                },
                async close(): Promise<void> {
                    // 内存后端无需提交
                },
            };
        },

        async read(key: string): Promise<Blob> {
            return new Blob(entries.get(key) ?? []);
        },

        async delete(key: string): Promise<void> {
            entries.delete(key);
        },

        async dispose(): Promise<void> {
            entries.clear();
        },
    };
}

// #endregion
