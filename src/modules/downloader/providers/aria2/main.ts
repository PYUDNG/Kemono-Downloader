import { debounce, logger as globalLogger, Nullable, toast } from "@/utils/main.js";
import { BaseResourceTask, createFileTaskFactory } from "../../types/base/task.js";
import { BaseDownloadProvider, createResourceTask } from "../../types/base/provider.js";
import type { Transport, AttemptContext } from "../../types/base/transport.js";
import { globalStorage, makeStorageRef } from "@/storage.js";
import { onModuleRegistered, registerGroup, registerItem } from "@/modules/settings/main.js";
import i18n, { i18nKeys } from "@/i18n/main.js";
import { open, createWebSocket, createHTTP, Aria2RpcWebSocketUrl, Aria2RpcHTTPUrl, Aria2ServerVersion, OpenOptions, close, Conn } from "maria2";
import { buildPath, path2DirFile, ARIA2_STATUS_MAP, Aria2Status, aria2ErrorToTransport } from "./utils.js";
import { TransportError } from "@/utils/types/errors.js";
import { Aria2IntervalCallsManager } from "../../utils/main.js";
import mitt from "mitt";
import { computed, watch } from "vue";
import type { DownloadOptions, ExpandFn, Resource } from "../../types/model.js";
import type { ProviderType } from "../../types/base/provider.js";
import ServerIcon from '~icons/prime/server'
import WifiIcon from '~icons/prime/wifi'
import FolderIcon from '~icons/prime/folder'
import KeyIcon from '~icons/prime/key'
import ClockIcon from '~icons/prime/clock'

const t = i18n.global.t;
const logger = globalLogger.withPath('downloader', 'provider', 'aria2');
const providerStorage = globalStorage.withKeys('downloader').withKeys('providerSettings').withKeys('aria2');

/**
 * 轮询操作的时间周期（毫秒）
 * @todo 实现对此常量的用户设置
 */
const ARIA2_INTERVAL = providerStorage.get('interval') * 1000;
const manager = new Aria2IntervalCallsManager(null, ARIA2_INTERVAL);

// 设置
const $settings = i18nKeys.$downloader.$provider.$aria2.$settings;

onModuleRegistered('downloader', () => {
    registerGroup('downloader', {
        id: 'aria2',
        index: 2,
        name: computed(() => t($settings.$label)),
    });

    registerItem('downloader', [{
        id: 'endpoint',
        type: 'text',
        label: computed(() => t($settings.$endpoint.$label)),
        caption: computed(() => t($settings.$endpoint.$caption)),
        icon: ServerIcon,
        props: {
            placeholder: providerStorage.default('endpoint'),
        },
        value: makeStorageRef('endpoint', providerStorage, true, false),
        group: 'aria2',
    }, {
        id: 'secret',
        type: 'password',
        label: computed(() => t($settings.$secret.$label)),
        caption: computed(() => t($settings.$secret.$caption)),
        icon: KeyIcon,
        props: {
            feedback: false,
        },
        value: makeStorageRef('secret', providerStorage, true, false),
        group: 'aria2',
    }, {
        id: 'dir',
        type: 'text',
        label: computed(() => t($settings.$dir.$label)),
        caption: computed(() => t($settings.$dir.$caption)),
        help: computed(() => t($settings.$dir.$help)),
        icon: FolderIcon,
        value: makeStorageRef('dir', providerStorage, true, false),
        group: 'aria2',
    }, {
        id: 'interval',
        type: 'number',
        label: computed(() => t($settings.$interval.$label)),
        caption: computed(() => t($settings.$interval.$caption)),
        icon: ClockIcon,
        value: makeStorageRef('interval', providerStorage, true, false),
        props: {
            placeholder: providerStorage.default('interval').toString(),
            maxFractionDigits: 3,
        },
        group: 'aria2',
    }, {
        id: 'connection-test',
        type: 'button',
        label: computed(() => t($settings.$connectionTest.$label)),
        caption: computed(() => t($settings.$connectionTest.$caption)),
        icon: WifiIcon,
        value: computed(() => t($settings.$connectionTest.$button)),
        props: {
            async onClick() {
                const $toast = $settings.$connectionTest.$toast;
                // 使用当前配置创建临时连接测试，不依赖当前下载器是否为aria2
                let conn: Nullable<Conn> = null;
                try {
                    conn = await createAria2Connection(
                        providerStorage.get('endpoint'),
                        { secret: providerStorage.get('secret') || undefined },
                    );
                    const version = await conn.sendRequest<Aria2ServerVersion>(
                        { method: 'aria2.getVersion' },
                    );
                    // 连接成功
                    logger.simple('Detail', 'aria2 server connection ok');
                    logger.asLevel('Detail', version);
                    toast({
                        severity: 'success',
                        life: 3000,
                        summary: t($toast.$granted.$title),
                        detail: t($toast.$granted.$message, { version: version.version }),
                    });
                } catch (err) {
                    // 存在授权或其他问题
                    logger.simple('Error', 'error connecting aria2 server');
                    logger.asLevel('Error', err);
                    toast({
                        severity: 'error',
                        life: 3000,
                        summary: t($toast.$failed.$title),
                        detail: t($toast.$failed.$message),
                    });
                } finally {
                    conn && close(conn);
                }
            }
        },
        group: 'aria2',
    }, ]);
});

providerStorage.watch('interval', (_key, _oldVal, newVal, _remote) => {
    newVal && manager.setInterval(newVal * 1000);
});

// 连接Aria2服务端，并开启Aria2周期任务循环
const currentProvider = makeStorageRef('provider', globalStorage.withKeys('downloader'));
const serverUrl = makeStorageRef('endpoint', providerStorage);
const secret = makeStorageRef('secret', providerStorage);

/**
 * 创建Aria2 RPC连接  
 * 协议由URL决定：ws://wss://使用WebSocket，其余使用HTTP
 * @param serverUrl RPC服务器地址
 * @param options 连接选项（secret、超时、错误回调等）
 */
function createAria2Connection(serverUrl: string, options: Partial<OpenOptions> = {}): Promise<Conn> {
    const isWebSocket = serverUrl.startsWith('ws://') || serverUrl.startsWith('wss://');
    return open(
        isWebSocket ?
            createWebSocket(serverUrl as Aria2RpcWebSocketUrl, options) :
            createHTTP(serverUrl as Aria2RpcHTTPUrl, options)
    );
}

/**
 * Aria2实例
 */
let aria2: Nullable<Conn> = null;
watch(() => ({
    currentProvider: currentProvider.value,
    serverUrl: serverUrl.value,
    secret: secret.value,
}), debounce(async ({ currentProvider, serverUrl, secret }: {
    currentProvider: ProviderType;
    serverUrl: string;
    secret: string;
}) => {
    // 关闭先前的连接（如果有）
    if (aria2) {
        manager.stop();
        close(aria2);
        aria2 = null;
        manager.aria2 = null;
    }

    // 如果aria2是当前provder，开启新连接
    if (currentProvider === 'aria2') {
        aria2 = await createAria2Connection(serverUrl, {
            secret: secret || undefined,
            onServerError(err) {
                logger.simple('Error', 'aria2 server error');
                logger.asLevel('Error', err);
            },
        });
        manager.aria2 = aria2;
        manager.run();
    }
}, 500), { immediate: true, deep: true });

/**
 * Aria2 传输器
 * 网络资源交由 aria2 服务端下载并轮询进度；内存资源回退到浏览器保存
 */
export const aria2Transport: Transport = {
    id: 'aria2',
    capabilities: ['download', 'pause'],

    /**
     * 一次传输：创建 aria2 任务并轮询到终态
     */
    async run(task, ctx) {
        if (task.aborted) return;
        const handle = getAria2Handle(ctx);
        // 清掉上一次遗留的中断标记，避免误伤本轮
        handle.interruptRequested = false;
        task.markOngoing();

        // aria2 无法保存内存数据（能力表里没有 `save`）：创建候选与改绑都会在进入这里之前拦下，
        // 万一漏过来就明确失败，而不是偷偷换成浏览器保存
        if (task.target.kind === 'save') {
            throw new TransportError('unsupported', 'Aria2 cannot save in-memory data', { retryable: false });
        }

        if (!aria2) {
            throw new TransportError('network', 'Aria2 not initialized. Check if aria2 provider is the active provider.');
        }

        // 构建保存路径
        const userDir = providerStorage.get('dir');
        let fullPath: string;
        if (userDir) {
            fullPath = buildPath(userDir, task.target.path);
        } else {
            // dir 为空时直接使用目标路径，避免 buildPath 在“无分隔符”时抛错
            fullPath = task.target.path;
        }
        const { dir, file: out } = path2DirFile(fullPath);

        const options: Record<string, string> = {
            out,
            // 应用层已经负责重试；关闭 aria2 内部重试，避免叠加
            'max-tries': '1',
            // 重试必须幂等：覆盖同名文件、不生成 file.1.jpg、允许续传
            'allow-overwrite': 'true',
            'auto-file-renaming': 'false',
            'continue': 'true',
        };
        if (dir) options.dir = dir;

        // 创建Aria2任务
        let gid: string;
        try {
            gid = await aria2.sendRequest(
                { method: 'aria2.addUri' },
                [ task.target.url! ],
                options,
            );
        } catch (err) {
            const e = err as { code?: string; message?: string };
            throw aria2ErrorToTransport(e?.code, e?.message ?? String(err));
        }
        handle.gid = gid;

        // 取消发生在 addUri 之后、轮询注册之前：直接清理远端任务
        if (task.aborted) {
            await Promise.resolve(aria2.sendRequest({ method: 'aria2.remove' }, gid)).catch(() => undefined);
            return;
        }

        // 中断早于 gid 就绪：远端任务已经建好，必须补一次 remove 再退出本轮
        if (handle.interruptRequested) {
            handle.interruptRequested = false;
            await Promise.resolve(aria2.sendRequest({ method: 'aria2.remove' }, gid)).catch(() => undefined);
            throw new DOMException('interrupted by bulk cancel', 'AbortError');
        }

        const { promise, resolve, reject } = Promise.withResolvers<void>();

        // 实时更新进度
        // 即使是WebSocket连接，服务端通知也没有进度通知，因此通过轮询更新进度
        const intervalTaskId = manager.add({
            call: {
                methodName: 'aria2.tellStatus',
                params: [
                    gid,
                    ['status', 'totalLength', 'completedLength', 'errorCode', 'errorMessage'],
                ],
            },
            callback: (
                status: {
                    status: Aria2Status;
                    totalLength: number;
                    completedLength: number;
                    errorCode?: string;
                    errorMessage?: string;
                }
            ) => {
                // 更新到本地数据
                task.progress.status = ARIA2_STATUS_MAP[status.status] ?? 'ongoing';
                task.progress.total = status.totalLength;
                task.progress.finished = status.completedLength;

                // 当下载不再进行时停止轮询
                if (!['active', 'waiting', 'paused'].includes(status.status)) {
                    manager.remove(intervalTaskId);

                    if (status.status === 'error') {
                        reject(aria2ErrorToTransport(status.errorCode, status.errorMessage));
                    } else if (status.status === 'removed') {
                        task.state.intent = 'abort';
                        resolve();
                    } else {
                        resolve();
                    }
                }
            },
            onError: (err) => {
                manager.remove(intervalTaskId);
                const e = err as { code?: string; message?: string };
                reject(aria2ErrorToTransport(e?.code, e?.message ?? String(err)));
            },
        });
        handle.intervalTaskId = intervalTaskId;

        // 当接收到abort事件时停止轮询
        handle.emitter.on('abort', () => {
            manager.remove(intervalTaskId);
            resolve();
        });

        // 一键重试被取消：停轮询并以中断异常退出本轮，任务仍是原来的错误
        handle.emitter.on('interrupt', () => {
            handle.interruptRequested = false;
            manager.remove(intervalTaskId);
            reject(new DOMException('interrupted by bulk cancel', 'AbortError'));
        });

        // 中断发生在监听器注册之前：补发一次，避免漏掉中断
        if (handle.interruptRequested) {
            handle.interruptRequested = false;
            handle.emitter.emit('interrupt');
        }

        return promise;
    },

    async abort(_task, ctx, _deleteFiles, _wasSettled) {
        const handle = getAria2Handle(ctx);

        // 先广播，保证即使没有 gid/aria2 不可用/RPC 失败，doRun 的轮询也能退出
        handle.emitter.emit('abort');

        if (!aria2 || !handle.gid) return;

        try {
            await aria2.sendRequest({ method: 'aria2.remove' }, handle.gid);
        } catch (err) {
            logger.simple('Error', 'aria2 remove failed');
            logger.asLevel('Error', err);
        }
    },

    /**
     * 中断本次下载（一键重试的取消）：停本地轮询并移除远端任务  
     * 不改变任务状态，任务仍保留原来的错误
     */
    interrupt(_task, ctx) {
        const handle = getAria2Handle(ctx);

        // 记录中断：若此刻还没有 gid，doRun 拿到 gid 后会补一次 remove
        handle.interruptRequested = true;
        handle.emitter.emit('interrupt');

        if (aria2 && handle.gid) {
            void Promise.resolve(aria2.sendRequest({ method: 'aria2.remove' }, handle.gid))
                .catch(() => undefined);
        }

        return true;
    },

    /**
     * 暂停任务
     */
    async pause(_task, ctx) {
        if (!aria2) {
            throw new Error('Aria2 not initialized. Check if aria2 provider is the active provider.');
        }
        const handle = getAria2Handle(ctx);
        if (!handle.gid) return;

        await aria2.sendRequest(
            { method: 'aria2.pause' },
            handle.gid,
        );
    },

    /**
     * 取消暂停任务
     */
    async unpause(_task, ctx) {
        if (!aria2) {
            throw new Error('Aria2 not initialized. Check if aria2 provider is the active provider.');
        }
        const handle = getAria2Handle(ctx);
        if (!handle.gid) return;

        await aria2.sendRequest(
            { method: 'aria2.unpause' },
            handle.gid,
        );
    },
};

/** aria2 传输实现的运行时句柄 */
interface Aria2Handle {
    gid?: string;
    emitter: ReturnType<typeof mitt<{ abort: void; interrupt: void }>>;
    intervalTaskId?: ReturnType<typeof manager.add>;
    interruptRequested: boolean;
}

function getAria2Handle(ctx: AttemptContext): Aria2Handle {
    if (!ctx.handle) {
        ctx.handle = {
            emitter: mitt<{ abort: void; interrupt: void }>(),
            interruptRequested: false,
        } satisfies Aria2Handle;
    }
    return ctx.handle as Aria2Handle;
}


export default class Aria2DownloadProvider extends BaseDownloadProvider {
    public name: ProviderType = 'aria2';
    static capabilities = aria2Transport.capabilities;

    /**
     * 下载一个资源
     * @param resource 站点 adapter 解析出的资源
     * @param expand 站点 adapter 提供的展开函数
     * @param template 文件名模板
     * @param downloadOptions 本次下载的选项（如文件类型筛选）
     * @returns 任务ID
     */
    download(resource: Resource, expand: ExpandFn, template: string, downloadOptions?: DownloadOptions): string {
        const task: BaseResourceTask = createResourceTask(this, {
            resource,
            expand,
            template,
            fileTaskFactory: createFileTaskFactory(aria2Transport),
            downloadOptions,
        });
        this.tasks.push(task);
        this.runWithRetry(task);
        return task.id;
    }
}
