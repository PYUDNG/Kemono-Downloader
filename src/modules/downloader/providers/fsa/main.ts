import { logger as globalLogger, Nullable, Queue, requestBufferInfo, toast } from "@/utils/main.js";
import { TransportError } from "@/utils/types/errors.js";
import { BaseFileTask, BaseResourceTask } from "../../types/base/task.js";
import { BaseDownloadProvider, createResourceTask, Feature } from "../../types/base/provider.js";
import { FeatureNotSupportedError } from "../../types/base/error.js";
import { globalStorage } from "@/storage";
import { ensurePermission, getDirectoryHandleRecursive, getDownloadDirectoryHandle, getFileHandleRecursive, requestNewHandle, streamDownloadToFileHandle, watchDirChange } from "./utils";
import { computed, ref } from "vue";
import type { DownloadTarget, ExpandFn, Resource } from "../../types/model.js";
import type { ProviderType } from "../../types/base/provider.js";
import { onModuleRegistered, registerGroup, registerItem } from "@/modules/settings/main.js";
import i18n, { i18nKeys } from "@/i18n/main.js";
import FolderIcon from '~icons/prime/folder'
import KeyIcon from '~icons/prime/key'
import { createProgressThrottler } from "../../utils/throttle.js";

const t = i18n.global.t;
const logger = globalLogger.withPath('downloader', 'provider', 'fsa');
const storage = globalStorage.withKeys('downloader');

// 设置
const $settings = i18nKeys.$downloader.$provider.$fsa.$settings;

onModuleRegistered('downloader', () => {
    registerGroup('downloader', {
        id: 'fsa',
        index: 2,
        name: computed(() => t($settings.$label)),
    });
    registerItem('downloader', [{
        id: 'directory',
        label: computed(() => t($settings.$directory.$label)),
        caption: computed(() => t($settings.$directory.$caption)),
        icon: FolderIcon,
        type: 'button',
        value: (() => {
            // buttons类型的value是按钮的label，且不会从组件内不改变（数据单向流动）
            const label = ref(t($settings.$directory.$notSelected));
            // 当保存的目录改变时，更新按钮的label
            watchDirChange((newHandle) => newHandle && (label.value = newHandle.name), true);
            return label;
        }) (),
        props: {
            // 按钮onClick回调
            onClick: () => requestNewHandle().catch(err => {
                if (err instanceof DOMException && err.name === 'AbortError') {
                    // 用户没有选择文件夹就关闭了选择器窗口，会抛出AbortError，属正常现象
                    logger.simple('Detail', 'User cancelled dirctory picking');
                } else {
                    // 抛出了其他未知错误
                    logger.simple('Error', 'Something unexpected happened during requestNewHandle');
                    logger.asLevel('Error', err);
                }
            }),
        },
        group: 'fsa',
    }, {
        id: 'permission-check',
        type: 'button',
        label: computed(() => t($settings.$permissionCheck.$label)),
        caption: computed(() => t($settings.$permissionCheck.$caption)),
        icon: KeyIcon,
        value: computed(() => t($settings.$permissionCheck.$button)),
        props: {
            async onClick() {
                const $toast = $settings.$permissionCheck.$toast;
                getDownloadDirectoryHandle().then(async handle => {
                    // 权限OK
                    logger.simple('Detail', 'directory permission test ok');
                    logger.asLevel('Detail', handle);

                    // 测试实际读写
                    const DIR_NAME = 'test-dir';
                    const FILE_NAME = 'test-file';
                    const CONTENT = 'test-content';
                    try {
                        const testDir = await handle.getDirectoryHandle(DIR_NAME, { create: true });
                        const testFile = await testDir.getFileHandle(FILE_NAME, { create: true });
                        const writable = await testFile.createWritable({ keepExistingData: false });
                        await writable.write(CONTENT);
                        await writable.close();
                        const file = await testFile.getFile();
                        const content = await file.text();
                        if (content !== CONTENT)
                            throw new Error(`file content not match: ${JSON.stringify(content)} !== ${JSON.stringify(CONTENT)}`);
                    } finally {
                        // 无论是否出错，都清理测试文件
                        await handle.removeEntry(DIR_NAME, { recursive: true });
                    }
                }).then(() => {
                    // 实际读写也没有问题
                    toast({
                        severity: 'success',
                        life: 3000,
                        summary: t($toast.$granted.$title),
                        detail: t($toast.$granted.$message),
                    });
                }).catch(err => {
                    // 存在授权或其他问题
                    logger.simple('Error', 'error while testing dir handle');
                    logger.asLevel('Error', err);
                    toast({
                        severity: 'error',
                        life: 3000,
                        summary: t($toast.$failed.$title),
                        detail: t($toast.$failed.$message),
                    });
                });
            }
        },
        group: 'fsa',
    }]);
});

/**
 * FSAProvider 全局共享文件下载队列
 */
const queueFile = new Queue({
    max: Math.max(1, Number(storage.get('concurrent')) || 1),
    sleep: 0,
});
storage.watch('concurrent', (_key, _oldVal, newVal, _remote) => queueFile.updateConfig({
    max: Math.max(1, Number(newVal) || 1),
}));

/**
 * 文件任务（叶子）  
 * File System Access API实现：网络资源流式写入文件句柄，内存资源直接写入
 */
export class FSAFileTask extends BaseFileTask {
    public provider: ProviderType = 'fsa';

    /**
     * 用于终止任务的信号控制器
     */
    private controller: AbortController = new AbortController();

    /**
     * 终止任务时是否删除已下载的文件  
     * 这是一个传参属性，在`doAbort`方法调用后一次性使用
     */
    private deleteFiles: boolean = false;

    constructor(parent: Nullable<BaseResourceTask>, target: DownloadTarget) {
        super(parent, target);
    }

    /**
     * 一次传输：获取句柄、检查权限、流式写入
     */
    protected async doRun(): Promise<void> {
        if (this.aborted) return;

        // 更新AbortSignal
        if (this.controller.signal.aborted) this.controller = new AbortController();
        const currentRunSignal = this.controller.signal;

        // 进度节流：原生 fetch/GM_xhr 的进度回调合并
        const progress = createProgressThrottler((total, finished) => {
            this.progress.total = total;
            this.progress.finished = finished;
        });

        // 排队执行
        await queueFile.enqueue(async () => {
            // 排队期间可能已被终止：直接放弃执行
            if (this.aborted) return;

            this.markOngoing();
            this.progress.total = this.progress.finished = -1;

            // 获取文件句柄
            const dlDirHandle = await getDownloadDirectoryHandle();
            const fileHandle = await getFileHandleRecursive(dlDirHandle, this.target.path);

            // 写入前确保拥有读写权限；false 表示用户拒绝/权限缺失
            if (!await ensurePermission(dlDirHandle))
                throw new TransportError('permission', 'directory readwrite permission denied');
            if (!await ensurePermission(fileHandle))
                throw new TransportError('permission', 'file readwrite permission denied');

            // 内存资源：直接写入
            if (this.target.kind === 'save') {
                this.progress.finished = 0;
                this.progress.total = 1;

                // 将数据转换为FSA文件可写流可写入格式
                let data: FileSystemWriteChunkType;
                if (this.target.data instanceof FileSystemFileHandle) {
                    data = await this.target.data.getFile();
                } else {
                    data = this.target.data as FileSystemWriteChunkType;
                }
                const writable = await fileHandle.createWritable({ keepExistingData: false });
                await writable.write(data);
                await writable.close();

                if (!this.aborted) this.progress.finished = 1;
                return;
            }

            // 网络资源：边下载边写入
            try {
                // 优先使用原生fetch下载，GM_xhr的progress事件不包含数据
                await streamDownloadToFileHandle(this.target.url!, fileHandle, p => {
                    // 取消下载后可能仍会收到少量进度回调，照常更新即可
                    progress.update(p.total, p.received);
                }, currentRunSignal);
            } catch (err) {
                // 用户已终止任务：跳过GM_xhr兜底，避免取消后重新开始下载
                if (this.aborted) {
                    // 交由下方aborted分支处理（如删除已下载的文件）
                } else if (
                    err instanceof TransportError
                    || err instanceof DOMException
                    || !(err instanceof TypeError)
                ) {
                    // HTTP/权限/文件系统错误不应兜底；只有 native fetch 的 TypeError（CORS/网络）才兜底
                    throw err;
                } else {
                    // 原生fetch报错（预计为cors权限问题），改用GM_xhr兜底
                    logger.simple('Warning', 'native fetch error while downloading, using GM_xmlhttpRequest as fallback')
                    logger.asLevel('Warning', err);

                    const writable = await fileHandle.createWritable({
                        keepExistingData: false,
                        // @ts-expect-error `mode`参数存在，但项目使用的ts类型库'@types/wicg-file-system-access'尚未实现此类型
                        mode: 'exclusive',
                    });
                    // 为应对GM_xhr也出错（比如网络不稳定情况），使用try-finally保证文件可写流最终一定被关闭
                    try {
                        let lastBytesLoaded = 0;
                        const writeChunk = async (buffer: ArrayBuffer) => {
                            const chunk = buffer.slice(lastBytesLoaded);
                            if (chunk.byteLength > 0) {
                                await writable.write(chunk);
                                lastBytesLoaded += chunk.byteLength;
                            }
                        };
                        const info = await requestBufferInfo({
                            url: this.target.url!,
                            // 大文件用“无进度才超时”，避免合法慢速下载被总时长截断
                            timeout: 0,
                            inactivityTimeoutMs: 10_000,
                            onprogress: async e => {
                                // 非 2xx 时不要把错误页写入文件
                                if (typeof (e as any).status === 'number' && (e as any).status >= 400) return;
                                // 写入文件
                                if (e.response) await writeChunk(e.response);
                                // 更新进度
                                progress.update(
                                    (e.total ?? e.totalSize ?? -1) || -1,
                                    (e.done ?? e.loaded ?? -1) || -1,
                                );
                            },
                            onload: async e => {
                                if (typeof (e as any).status === 'number' && (e as any).status >= 400) return;
                                // 写入文件
                                await writeChunk(e.response);
                                // 更新进度
                                progress.update(this.progress.total, this.progress.total);
                            }
                        }, currentRunSignal);

                        if (info.status >= 400) {
                            throw new TransportError('http', `HTTP ${info.status}`, {
                                status: info.status,
                            });
                        }
                    } finally {
                        await writable.close();
                    }
                }
            }

            // 取消后按传参属性决定是否删除已下载的文件
            progress.flush();
            if (this.aborted && this.deleteFiles) {
                // resolve返回的是含文件名的完整相对路径（如 creator/post/file.mp4），
                // 去掉最后一段文件名后才是目标文件所在的目录路径
                const dirPath = (await dlDirHandle.resolve(fileHandle))!.slice(0, -1).join('/');
                const dirHandle = await getDirectoryHandleRecursive(dlDirHandle, dirPath);
                await dirHandle.removeEntry(fileHandle.name);
            }
        }, currentRunSignal);
    }

    protected async doAbort(deleteFiles: boolean, wasSettled: boolean): Promise<void> {
        this.deleteFiles = deleteFiles;

        // 已完成/已失败任务没有 run 可复用，直接在 abort 阶段删除文件
        if (deleteFiles && wasSettled) {
            await this.deleteDownloadedFile();
        }

        this.controller.abort();
    }

    /**
     * 中断本次传输（一键重试的取消），不改变任务状态  
     * 下次 doRun 会自动重建已中止的 controller
     */
    protected doInterrupt(): boolean {
        if (!this.busy) return false;
        this.controller.abort();
        return true;
    }

    /**
     * 删除该任务对应的已下载文件（若存在）
     */
    private async deleteDownloadedFile(): Promise<void> {
        try {
            const root = await getDownloadDirectoryHandle();
            const file = await getFileHandleRecursive(root, this.target.path, false);
            const resolved = await root.resolve(file);
            if (!resolved || resolved.length === 0) return;

            const dirPath = resolved.slice(0, -1).join('/');
            const dir = dirPath ?
                await getDirectoryHandleRecursive(root, dirPath, false) :
                root;
            await dir.removeEntry(file.name);
        } catch (err) {
            // 文件本来就不存在/权限不足：移除任务仍然继续
            logger.simple('Detail', 'delete downloaded file skipped');
            logger.asLevel('Detail', err);
        }
    }

    /**
     * fsa下载方式暂时不支持暂停功能（后续添加）
     */
    pause(): unknown {
        throw new FeatureNotSupportedError('Unsupported feature: pause', this.provider);
    }

    /**
     * fsa下载方式暂时不支持暂停功能（后续添加）
     */
    unpause(): unknown {
        throw new FeatureNotSupportedError('Unsupported feature: pause', this.provider);
    }
}

export default class FSADownloadProvider extends BaseDownloadProvider {
    public name: ProviderType = 'fsa';
    static features: Feature[] = ['abortFiles', 'concurrent', 'textContent'];

    /**
     * 下载一个资源
     * @param resource 站点 adapter 解析出的资源
     * @param expand 站点 adapter 提供的展开函数
     * @param template 文件名模板
     * @returns 任务ID
     */
    async download(resource: Resource, expand: ExpandFn, template: string): Promise<string> {
        // 初始化下载文件夹，确保任务创建时有一个可读写的下载目录
        await getDownloadDirectoryHandle();

        // 创建任务并开始执行
        const task: BaseResourceTask = createResourceTask(this, {
            resource,
            expand,
            template,
            fileTaskFactory: (parent, target) => new FSAFileTask(parent, target),
        });
        this.tasks.push(task);
        this.runWithRetry(task);
        return task.id;
    }
}

export { checkCompatibility } from './utils.js';
