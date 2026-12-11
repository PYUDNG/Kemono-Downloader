import { logger as globalLogger, Queue, requestBufferInfo, saveAs, toast } from "@/utils/main.js";
import { TransportError } from "@/utils/types/errors.js";
import i18n, { i18nKeys } from "@/i18n/main.js";
import { createProgressThrottler } from "../../utils/throttle.js";
import { sanitizeFilename } from "../../utils/main.js";
import { ACTIVE_STATUSES, collectFileLeaves, hasPendingRetry } from "../../types/base/state.js";
import { buildZip, ZipLimitError, type ZipEntryInput } from "./zip-writer.js";
import { createZipEntryStore, type ZipEntryStore, type ZipEntryWriter } from "./zip-store.js";
import { browserCapabilities, browserQueue, isZipEnabled } from "./common.js";
import type { AttemptContext, Transport } from "../../types/base/transport.js";
import type { EngineCapability } from "../../types/base/capabilities.js";
import type { BaseFileTask, BaseResourceTask } from "../../types/base/task.js";
import type { DownloadTarget, Resource, TaskLike } from "../../types/model.js";

/**
 * 浏览器内置下载器的「下载为 zip」实现
 *
 * 组成：
 * - {@link ZipPackager}：把每个文件任务的字节收进暂存，在**整棵树全部成功**时打成一个 zip 交付；
 *   失败时不自动交付，改由任务菜单手动打包当前已成功的部分。
 * - {@link createZipTransport}：替代 browserTransport 的叶子传输器，把字节写进暂存而不是逐个下载。
 * - {@link downloadToBlob}：取字节（原生 fetch 真流式；CORS 失败时退回 GM_xmlhttpRequest）。
 */

const t = i18n.global.t;
const logger = globalLogger.withPath('downloader', 'provider', 'browser', 'zip');

/** 设置项文案前缀 */
const $zip = i18nKeys.$downloader.$provider.$browser.$settings.$zip;

/**
 * 交付成功后延迟多久才删除暂存数据  
 * 浏览器下载 Blob 是异步读取的，而我们的 Blob 由暂存文件支撑：删早了下载会中断
 */
const DELIVER_CLEANUP_DELAY_MS = 10 * 60 * 1000;

/** 根任务 → 打包器（供任务的「更多」菜单手动打包） */
const packagers = new WeakMap<object, ZipPackager>();

/**
 * 取某个任务所属下载的打包器（只有根任务注册过）
 * @param task 任务
 */
export function getZipPackager(task: TaskLike): ZipPackager | null {
    return packagers.get(task) ?? null;
}

/** 单个条目的元数据（内容在暂存里，这里只留打包需要的信息） */
interface EntryMeta {
    /** 包内路径（文件命名模板渲染结果） */
    path: string;
    /** 条目时间（毫秒） */
    mtime: number;
    /** 已写入字节数 */
    bytes: number;
    /** 是否已完整写入 */
    complete: boolean;
}

/**
 * zip 打包器：一个下载任务一个
 */
export interface ZipPackager {
    /** 是否可以手动打包（有完整条目、不在打包、没有进行中的下载） */
    readonly canExport: boolean;

    /** 是否已经打包交付过（决定菜单文案） */
    readonly exported: boolean;

    /**
     * 绑定本次下载的根任务（并登记到 WeakMap 供菜单查找）
     * @param root 根资源任务
     */
    attach(root: BaseResourceTask): void;

    /**
     * 打开一个条目的写入句柄（重试会复用同一条目并清空旧内容）
     * @param taskId 文件任务 id
     */
    createWriter(taskId: string): Promise<ZipEntryWriter>;

    /**
     * 标记条目已完整写入
     * @param taskId 文件任务 id
     * @param path 包内路径
     * @param mtime 条目时间（毫秒）
     */
    markComplete(taskId: string, path: string, mtime: number): void;

    /**
     * 丢弃一个条目的暂存（传输失败时用）
     * @param taskId 文件任务 id
     */
    dropEntry(taskId: string): Promise<void>;

    /** 安排一次落定后的自动检查（放在宏任务里，确保任务状态已经更新） */
    scheduleCheck(): void;

    /** 自动检查：整棵树全部成功时自动打包交付 */
    maybeAutoSave(): Promise<void>;

    /** 手动打包当前已成功的全部条目（任务菜单入口） */
    exportNow(): Promise<void>;

    /**
     * 放弃本打包器（任务被取消/移除，或改绑到别的下载器时调用）  
     * 之后不再打包；已收集的条目延迟清理（可能还有已交付的下载在读取它们）
     */
    abandon(): void;

    /**
     * 子树里有传输被中止时通知打包器  
     * 只有整棵树被取消（根任务 `intent === 'abort'`）才真正放弃；单个文件停止不影响
     */
    notifyAbort(): void;
}

/**
 * 创建一个打包器
 * @param store 条目暂存
 */
export function createZipPackager(store: ZipEntryStore): ZipPackager {
    return new BrowserZipPackager(store);
}

class BrowserZipPackager implements ZipPackager {
    private readonly entries = new Map<string, EntryMeta>();
    /** 每个条目延迟清理的计时器（重新下载同一条目时要取消，避免删掉新写入的数据） */
    private readonly cleanupTimers = new Map<string, ReturnType<typeof setTimeout>>();
    private root: BaseResourceTask | null = null;
    private saving: Promise<void> | null = null;
    private checkTimer: ReturnType<typeof setTimeout> | null = null;
    private hinted = false;
    /** 已被放弃（取消/移除/改绑）；下一次写入会重新启用 */
    private abandoned = false;
    /** 是否已经打包交付过 */
    public exported = false;

    constructor(private readonly store: ZipEntryStore) { }

    public get canExport(): boolean {
        if (this.saving || this.abandoned) return false;
        const root = this.root;
        if (!root || root.state.disposed) return false;
        // 取消了的任务不再提供打包入口（用户的意图就是不要这些文件了，也不该继续占着暂存）
        if (root.progress.status === 'aborted') return false;
        // 只要求「有已完整写入的条目」：下载还在进行时也允许手动打包当前已完成的部分
        return this.hasCompleteEntries();
    }

    public abandon(): void {
        if (this.abandoned) return;
        this.abandoned = true;
        const keys = [...this.entries.keys()];
        this.entries.clear();
        this.scheduleCleanup(keys);
    }

    public notifyAbort(): void {
        const root = this.root;
        // 单个文件被停止（叶子 intent 变化）不动整棵树的暂存
        if (!root || root.state.intent !== 'abort') return;
        this.abandon();
    }

    public attach(root: BaseResourceTask): void {
        this.root = root;
        packagers.set(root, this);
    }

    public async createWriter(taskId: string): Promise<ZipEntryWriter> {
        // 新的写入（含「重新下载」复用同一任务 id）会重新启用打包，并取消该条目的延迟清理
        this.abandoned = false;
        const pending = this.cleanupTimers.get(taskId);
        if (pending !== undefined) {
            clearTimeout(pending);
            this.cleanupTimers.delete(taskId);
        }

        const writer = await this.store.begin(taskId);
        const entry = this.entries.get(taskId) ?? { path: '', mtime: Date.now(), bytes: 0, complete: false };
        entry.bytes = 0;
        entry.complete = false;
        this.entries.set(taskId, entry);

        return {
            write: async chunk => {
                await writer.write(chunk);
                entry.bytes += chunk.byteLength;
            },
            writeBlob: async blob => {
                await writer.writeBlob(blob);
                entry.bytes += blob.size;
            },
            close: () => writer.close(),
        };
    }

    public markComplete(taskId: string, path: string, mtime: number): void {
        const entry = this.entries.get(taskId);
        if (!entry) return;
        entry.path = path;
        entry.mtime = mtime;
        entry.complete = true;
    }

    public async dropEntry(taskId: string): Promise<void> {
        this.entries.delete(taskId);
        await this.store.delete(taskId).catch(() => undefined);
    }

    public scheduleCheck(): void {
        if (this.checkTimer !== null) return;
        this.checkTimer = setTimeout(() => {
            this.checkTimer = null;
            void this.maybeAutoSave();
        }, 0);
    }

    public async maybeAutoSave(): Promise<void> {
        if (this.saving || this.abandoned) return;
        const root = this.root;
        if (!root || root.state.disposed || root.progress.status === 'aborted') return;
        if (!this.hasCompleteEntries()) return;
        if (!this.isTreeSettled()) return;
        if (!this.isTreeComplete()) {
            this.hintIncomplete();
            return;
        }
        await this.save();
    }

    public async exportNow(): Promise<void> {
        if (this.saving) return this.saving;
        if (!this.canExport) return;
        await this.save();
    }

    /** 是否有已完整写入的条目 */
    private hasCompleteEntries(): boolean {
        for (const entry of this.entries.values()) if (entry.complete) return true;
        return false;
    }

    /** 子树里是否还有正在下载/排队的文件 */
    private hasActiveLeaves(): boolean {
        const root = this.root;
        if (!root) return false;
        return collectFileLeaves(root).some(leaf => ACTIVE_STATUSES.has(leaf.progress.status));
    }

    /** 子树是否已经落定（没有在下载、没有等待自动重试的文件） */
    private isTreeSettled(): boolean {
        const root = this.root;
        if (!root) return false;
        if (root.state.disposed || root.progress.status === 'aborted') return false;
        if (this.hasActiveLeaves()) return false;
        return !hasPendingRetry(root);
    }

    /** 子树是否全部成功 */
    private isTreeComplete(): boolean {
        if (!this.isTreeSettled()) return false;
        const root = this.root;
        if (!root) return false;
        const leaves = collectFileLeaves(root);
        return leaves.length > 0 && leaves.every(leaf => leaf.progress.status === 'complete');
    }

    /** 失败文件数（用于提示与「已跳过 N 个」） */
    private countFailedLeaves(): number {
        const root = this.root;
        if (!root) return 0;
        return collectFileLeaves(root).filter(leaf => leaf.progress.status !== 'complete').length;
    }

    /**
     * 提示一次「有文件未成功，所以没有自动打包」
     */
    private hintIncomplete(): void {
        if (this.hinted) return;
        this.hinted = true;
        const failed = this.countFailedLeaves();
        if (!failed) return;
        toast({
            severity: 'info',
            life: 5000,
            summary: t($zip.$toast.$incomplete.$title, { count: failed }),
            detail: t($zip.$toast.$incomplete.$message),
        });
    }

    /**
     * 打包并交付（单飞）
     * @param mode 自动（要求全部成功）或手动（允许部分，允许已取消的任务）
     */
    private save(): Promise<void> {
        this.saving ??= this.doSave().finally(() => {
            this.saving = null;
        });
        return this.saving;
    }

    private async doSave(): Promise<void> {
        const root = this.root;
        if (!root || this.abandoned || root.state.disposed) return;
        // 取消了的任务不再打包（也不提供手动入口）：用户的意图就是不要这些文件
        if (root.progress.status === 'aborted') return;

        const entries = [...this.entries.entries()].filter(([, entry]) => entry.complete);
        if (!entries.length) return;

        const label = t($zip.$packing);
        const total = entries.reduce((sum, [, entry]) => sum + entry.bytes, 0);
        root.state.finalizing = { label, total, finished: 0 };

        try {
            const used = new Map<string, number>();
            const inputs: ZipEntryInput[] = [];
            for (const [taskId, entry] of entries) {
                const data = await this.store.read(taskId);
                inputs.push({
                    path: dedupeEntryPath(entry.path, used),
                    data,
                    mtime: entry.mtime,
                });
            }
            inputs.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

            const blob = await buildZip(inputs, {
                onProgress: (finished, bytes) => {
                    root.state.finalizing = { label, total: bytes, finished };
                },
                shouldAbort: () => root.state.disposed || root.state.intent === 'abort',
            });

            const name = resolveZipName(root.resource);
            await saveAs(blob, name);
            this.exported = true;

            const failed = this.countFailedLeaves();
            toast({
                severity: 'success',
                life: failed > 0 ? 5000 : 4000,
                summary: t($zip.$toast.$saved.$title),
                detail: failed > 0 ?
                    t($zip.$toast.$saved.$messageWithSkipped, { name, count: failed }) :
                    t($zip.$toast.$saved.$message, { name }),
            });

            // 全部成功时交付即完成：清空条目表，避免重复打包  
            // 但**不能立刻删除暂存数据**：交给浏览器的 Blob 是由这些暂存文件支撑的，
            // 浏览器是异步读取它的；立刻删掉会让下载以 `SERVER_BAD_CONTENT` 中断、一个字节也写不出来。
            // 因此延迟一段时间再逐条删除（只删本任务的条目，不能 dispose 整个会话，否则会误删同会话其它任务）。
            if (this.isTreeComplete()) {
                const deliveredKeys = entries.map(([taskId]) => taskId);
                this.entries.clear();
                this.scheduleCleanup(deliveredKeys);
            }
        } catch (err) {
            // 打包途中被取消/任务被移除：不算失败，也不再提示
            if (isAbortError(err) || root.state.disposed) return;

            logger.simple('Error', 'failed to build zip archive');
            logger.asLevel('Error', err);
            const tooLarge = err instanceof ZipLimitError;
            toast({
                severity: 'error',
                life: 6000,
                summary: t(tooLarge ? $zip.$toast.$tooLarge.$title : $zip.$toast.$failed.$title),
                detail: t(
                    tooLarge ? $zip.$toast.$tooLarge.$message : $zip.$toast.$failed.$message,
                    { reason: err instanceof Error ? err.message : String(err) },
                ),
            });
        } finally {
            root.state.finalizing = null;
        }
    }

    /**
     * 延迟清理一批条目的暂存  
     * 必须延后：已经交给浏览器的 Blob 仍可能在被读取  
     * 逐个条目单独计时；同一条目重新开始时由 {@link createWriter} 取消计时
     * @param taskIds 条目键
     */
    private scheduleCleanup(taskIds: readonly string[]): void {
        for (const taskId of taskIds) {
            const existing = this.cleanupTimers.get(taskId);
            if (existing !== undefined) clearTimeout(existing);

            this.cleanupTimers.set(taskId, setTimeout(() => {
                this.cleanupTimers.delete(taskId);
                void this.store.delete(taskId).catch(() => undefined);
            }, DELIVER_CLEANUP_DELAY_MS));
        }
    }
}

/**
 * 判断是否中止类错误
 * @param err 异常
 */
function isAbortError(err: unknown): boolean {
    return typeof DOMException !== 'undefined'
        && err instanceof DOMException
        && err.name === 'AbortError';
}

/**
 * 生成 zip 文件名（资源名 → 类型-id → archive；清洗后补 `.zip`）
 * @param resource 本次下载的根资源
 */
export function resolveZipName(resource: Pick<Resource, 'name' | 'type' | 'id'>): string {
    const fallback = `${ resource.type || 'post' }-${ resource.id || Date.now() }`;
    let name = sanitizeFilename((resource.name ?? '').trim() || fallback)
        .replaceAll(/\s+/g, ' ')
        .replaceAll(/-{2,}/g, '-')
        .replaceAll(/^[\s.-]+|[\s.-]+$/g, '')
        .slice(0, 100);
    if (!name) name = fallback;
    return name.toLowerCase().endsWith('.zip') ? name : `${ name }.zip`;
}

/**
 * 规范化包内路径并处理重名
 * @param path 文件命名模板渲染出的路径
 * @param used 已占用的路径
 */
function dedupeEntryPath(path: string, used: Map<string, number>): string {
    const normalized = normalizeEntryPath(path);
    const count = used.get(normalized) ?? 0;
    used.set(normalized, count + 1);
    if (count === 0) return normalized;

    const dot = normalized.lastIndexOf('.');
    const slash = normalized.lastIndexOf('/');
    if (dot > slash) return `${ normalized.slice(0, dot) } (${ count + 1 })${ normalized.slice(dot) }`;
    return `${ normalized } (${ count + 1 })`;
}

/**
 * 规范化包内路径：统一分隔符、去掉绝对路径与 `.`/`..` 段
 * @param path 原始路径
 */
function normalizeEntryPath(path: string): string {
    const segments = path
        .replaceAll('\\', '/')
        .split('/')
        .map(segment => segment.trim())
        .filter(segment => segment && segment !== '.' && segment !== '..');
    return segments.join('/') || 'file';
}

/**
 * 取条目所属资源的发布时间（毫秒）  
 * 就近优先（每个帖子用自己的时间），逐级退到祖先资源，最后用当前时间
 * @param task 文件任务
 */
function resourceTimestamp(task: BaseFileTask): number {
    let node: BaseResourceTask | null = task.parent;
    while (node) {
        const value = Number(node.resource.meta.Timestamp);
        if (Number.isFinite(value) && value > 0) return value;
        node = node.parent;
    }
    return Date.now();
}

/**
 * 内存数据 / 文件句柄 → Blob
 * @param data 内存资源数据
 */
async function toBlob(data: NonNullable<DownloadTarget['data']>): Promise<Blob> {
    if (typeof data === 'string') return new Blob([data], { type: 'text/plain;charset=utf-8' });
    if (typeof FileSystemFileHandle !== 'undefined' && data instanceof FileSystemFileHandle)
        return data.getFile();
    return data as Blob;
}

/** 取字节的落点 */
interface BlobSink {
    /** 追加一块数据 */
    write(chunk: Uint8Array): Promise<void>;
    /** 追加一整块数据 */
    writeBlob(blob: Blob): Promise<void>;
}

/**
 * 把网络资源取成字节并写入落点  
 * 原生 fetch 可真正流式；脚本管理器从扩展发起请求不受 CORS 限制，但拿不到可靠的分块回调，
 * 因此 GM 兜底是一次性拿到整包再写入（只在原生 fetch 因 CORS/网络失败时使用）。
 * @param url 下载地址
 * @param sink 落点
 * @param options 进度与中止
 */
export async function downloadToBlob(
    url: string,
    sink: BlobSink,
    options: { signal?: AbortSignal; onProgress?: (received: number, total: number) => void } = {},
): Promise<void> {
    const { signal, onProgress } = options;

    try {
        await fetchToSink(url, sink, { signal, onProgress, idleTimeoutMs: 30_000 });
        return;
    } catch (err) {
        // 只有原生 fetch 的 TypeError（CORS/网络）才兜底；HTTP/超时等继续向上抛，保持错误语义
        if (!(err instanceof TypeError)) throw err;
        logger.simple('Warning', 'native fetch failed while staging zip entry, using GM_xmlhttpRequest');
        logger.asLevel('Warning', err);
    }

    const info = await requestBufferInfo({
        url,
        // 大文件用「无进度才超时」，避免合法慢速下载被总时长截断
        timeout: 0,
        inactivityTimeoutMs: 10_000,
        onprogress: event => {
            const e = event as { done?: number; loaded?: number; total?: number; totalSize?: number };
            onProgress?.(
                (e.done ?? e.loaded ?? -1) || -1,
                (e.total ?? e.totalSize ?? -1) || -1,
            );
        },
    }, signal);

    if (info.status >= 400) {
        throw new TransportError('http', `HTTP ${ info.status }`, { status: info.status });
    }

    const blob = new Blob([info.response]);
    onProgress?.(blob.size, blob.size);
    await sink.writeBlob(blob);
}

/**
 * 原生 fetch 流式取字节
 * @param url 下载地址
 * @param sink 落点
 * @param options 进度、中止与空闲超时
 */
async function fetchToSink(
    url: string,
    sink: BlobSink,
    options: {
        signal?: AbortSignal;
        onProgress?: (received: number, total: number) => void;
        idleTimeoutMs: number;
    },
): Promise<void> {
    const { signal, onProgress, idleTimeoutMs } = options;
    const controller = new AbortController();
    let idleTimer: ReturnType<typeof setTimeout> | null = null;

    const clearIdle = () => {
        if (idleTimer !== null) {
            clearTimeout(idleTimer);
            idleTimer = null;
        }
    };
    const resetIdle = () => {
        clearIdle();
        idleTimer = setTimeout(
            () => controller.abort(new DOMException('request timeout', 'TimeoutError')),
            idleTimeoutMs,
        );
    };
    const onAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', onAbort);

    try {
        if (signal?.aborted) onAbort();
        resetIdle();

        const response = await fetch(url, { mode: 'cors', signal: controller.signal });
        resetIdle();

        if (!response.ok) {
            // Retry-After 可能是秒数；解析失败则忽略
            const retryAfter = Number(response.headers.get('Retry-After'));
            throw new TransportError('http', `HTTP ${ response.status } ${ response.statusText }`, {
                status: response.status,
                retryAfterMs: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined,
            });
        }

        const headerTotal = Number(response.headers.get('Content-Length')) || -1;
        const reader = response.body?.getReader();
        if (!reader) {
            // 少数实现不提供 body：一次性取回
            const blob = await response.blob();
            onProgress?.(blob.size, headerTotal > 0 ? headerTotal : blob.size);
            await sink.writeBlob(blob);
            return;
        }

        let received = 0;
        try {
            for (;;) {
                resetIdle();
                const { done, value } = await reader.read();
                if (done) break;
                if (!value) continue;
                await sink.write(value);
                received += value.byteLength;
                onProgress?.(received, headerTotal > 0 ? headerTotal : received);
            }
        } finally {
            reader.releaseLock();
        }
    } finally {
        clearIdle();
        signal?.removeEventListener('abort', onAbort);
    }
}

/**
 * 构造「下载为 zip」时使用的叶子传输器  
 * 与 browserTransport 的唯一区别：字节写进暂存，不逐个触发浏览器下载
 * @param packager 本次下载的打包器
 * @param queue 本下载器的并发队列（沿用「最大并行下载数量」设置）
 * @param capabilities 引擎能力（与 browserTransport 一致，由 provider 传入避免循环依赖）
 */
export function createZipTransport(
    packager: ZipPackager,
    queue: Queue,
    capabilities: readonly EngineCapability[],
): Transport {
    return {
        id: 'browser',
        capabilities,

        async run(task, ctx) {
            if (task.aborted) return;

            // 上次中断后控制器已 abort：本次尝试需要新的
            if (ctx.controller.signal.aborted) ctx.controller = new AbortController();
            const signal = ctx.controller.signal;

            const progress = createProgressThrottler((total, finished) => {
                task.progress.total = total;
                task.progress.finished = finished;
            });

            try {
                // 内存资源：直接写进暂存（瞬时完成）
                if (task.target.kind === 'save') {
                    task.markOngoing();
                    task.progress.total = 1;
                    task.progress.finished = 0;

                    const writer = await packager.createWriter(task.id);
                    try {
                        await writer.writeBlob(await toBlob(task.target.data!));
                        await writer.close();
                    } catch (err) {
                        await writer.close().catch(() => undefined);
                        await packager.dropEntry(task.id);
                        throw err;
                    }

                    packager.markComplete(task.id, task.target.path, resourceTimestamp(task));
                    if (task.aborted) return;
                    task.progress.finished = 1;
                    return;
                }

                await queue.enqueue(async () => {
                    if (task.aborted) return;

                    task.markOngoing();
                    task.progress.total = task.progress.finished = -1;

                    const writer = await packager.createWriter(task.id);
                    try {
                        await downloadToBlob(task.target.url!, {
                            write: chunk => writer.write(chunk),
                            writeBlob: blob => writer.writeBlob(blob),
                        }, {
                            signal,
                            onProgress: (received, total) => progress.update(total, received),
                        });
                        progress.flush();
                        await writer.close();
                    } catch (err) {
                        // 半成品不进包，顺手释放暂存空间
                        await writer.close().catch(() => undefined);
                        await packager.dropEntry(task.id);
                        throw err;
                    }

                    packager.markComplete(task.id, task.target.path, resourceTimestamp(task));
                    if (task.aborted) return;
                    // onprogress 未必以 100% 收尾，这里手动对齐
                    task.progress.finished = task.progress.total;
                }, signal);
            } finally {
                // 每次尝试结束都检查一次：最后一个文件成功时就是自动打包的触发点
                packager.scheduleCheck();
            }
        },

        async abort(_task: BaseFileTask, ctx: AttemptContext, _deleteFiles: boolean, _wasSettled: boolean) {
            ctx.controller.abort();
            // 整棵树被取消/移除时顺手丢弃暂存，避免"取消后还占着缓存"
            packager.notifyAbort();
        },

        interrupt(_task, ctx) {
            ctx.controller.abort();
            return true;
        },
    };
}

/**
 * 为「把任务改绑到浏览器内置下载器」准备本下载器的交付方式
 *
 * 改绑是引擎级操作，不会经过 `BrowserDownloadProvider.download()`，所以必须在这里
 * 按当前设置再判断一次：开启了「下载为 zip」就用打包交付，否则返回 `null` 让调用方用普通传输器。
 * 名称刻意保持"本下载器的交付方式"这一语义，引擎层不需要知道它是 zip。
 * @param root 要改绑的根资源任务
 * @param store 条目暂存（测试注入用；默认按环境探测）
 * @returns 打包交付用的传输器；未开启 zip 时返回 `null`
 */
export async function prepareRebindTransport(
    root: BaseResourceTask,
    store?: ZipEntryStore,
): Promise<Transport | null> {
    if (!isZipEnabled()) return null;

    const entryStore = store ?? await createZipEntryStore();
    const packager = createZipPackager(entryStore);
    const transport = createZipTransport(packager, browserQueue, browserCapabilities);
    packager.attach(root);
    root.state.bundled = true;
    return transport;
}

