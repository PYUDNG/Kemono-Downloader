import { download, Nullable, Queue, saveAs } from "@/utils/main.js";
import { BaseFileTask, BaseResourceTask } from "../../types/base/task.js";
import { BaseDownloadProvider, createResourceTask, Feature } from "../../types/base/provider.js";
import { FeatureNotSupportedError } from "../../types/base/error.js";
import { globalStorage } from "@/storage.js";
import type { DownloadTarget, ExpandFn, Resource } from "../../types/model.js";
import type { ProviderType } from "../../types/base/provider.js";
import { onModuleRegistered, registerGroup } from "@/modules/settings/main.js";
import i18n, { i18nKeys } from "@/i18n/main.js";
import { computed } from "vue";
import { createProgressThrottler } from "../../utils/throttle.js";

const storage = globalStorage.withKeys('downloader');
const t = i18n.global.t;

/**
 * BrowserProvider 全局共享文件下载队列
 */
const queueFile = new Queue({
    max: Math.max(1, Number(storage.get('concurrent')) || 1),
    sleep: 0,
});
storage.watch('concurrent', (_key, _oldVal, newVal, _remote) => queueFile.updateConfig({
    max: Math.max(1, Number(newVal) || 1),
}));

// 设置
const $settings = i18nKeys.$downloader.$provider.$browser.$settings;

onModuleRegistered('downloader', () => {
    registerGroup('downloader', {
        id: 'browser',
        index: 2,
        name: computed(() => t($settings.$label)),
    });
});

/**
 * 文件任务（叶子）  
 * 浏览器内置下载器实现：网络资源经GM_download下载，内存资源直接保存
 */
export class BrowserFileTask extends BaseFileTask {
    public provider: ProviderType = 'browser';

    /**
     * 用于终止任务的信号控制器
     */
    private controller: AbortController = new AbortController();

    constructor(parent: Nullable<BaseResourceTask>, target: DownloadTarget) {
        super(parent, target);
    }

    /**
     * 一次传输：内存资源直接保存，网络资源经队列下载
     */
    protected async doRun(): Promise<void> {
        if (this.aborted) return;

        // 内存资源：直接保存
        if (this.target.kind === 'save') {
            this.markOngoing();
            this.progress.total = 1;
            this.progress.finished = 0;

            await saveAs(this.target.data!, this.target.path);

            if (this.aborted) return;
            this.progress.finished = 1;
            return;
        }

        // 网络资源：排队下载
        // 提供abort方法；更新AbortSignal
        if (this.controller.signal.aborted) this.controller = new AbortController();
        const currentRunSignal = this.controller.signal;

        // 进度节流：高频 onprogress 合并，结束时 flush
        const progress = createProgressThrottler((total, finished) => {
            this.progress.total = total;
            this.progress.finished = finished;
        });

        await queueFile.enqueue(async () => {
            // 排队期间可能已被终止：直接放弃执行
            if (this.aborted) return;

            this.markOngoing();
            this.progress.total = this.progress.finished = -1;

            await download({
                url: this.target.url!,
                name: this.target.path,
                // 重试必须覆盖同名文件，否则会生成 a (1).jpg 之类的副本
                conflictAction: 'overwrite',
                // 长时间没有 onprogress 视为连接卡死，释放队列槽位
                inactivityTimeoutMs: 60_000,
                onprogress: e => {
                    // 取消下载后可能仍会收到进度回调（取决于下载器实现），照常更新进度即可
                    progress.update(
                        (e.total ?? e.totalSize ?? -1) || -1,
                        (e.done ?? e.loaded ?? -1) || -1,
                    );
                }
            }, currentRunSignal);

            if (this.aborted) return;
            progress.flush();
            // onprogress未必能保证任务完成时一定会以一个100%进度的回调结尾，因此这里需要手动设置任务进度
            this.progress.finished = this.progress.total;
        }, currentRunSignal);
    }

    protected async doAbort(_deleteFiles: boolean, _wasSettled: boolean): Promise<void> {
        this.controller.abort();
    }

    /**
     * 中断本次下载（一键重试的取消），不改变任务状态  
     * 下次 doRun 会自动重建已中止的 controller
     */
    protected doInterrupt(): boolean {
        if (!this.busy) return false;
        this.controller.abort();
        return true;
    }

    /**
     * browser下载方式不支持暂停功能
     */
    pause(): unknown {
        throw new FeatureNotSupportedError('Unsupported feature: pause', this.provider);
    }

    /**
     * browser下载方式不支持暂停功能
     */
    unpause(): unknown {
        throw new FeatureNotSupportedError('Unsupported feature: pause', this.provider);
    }
}

export default class BrowserDownloadProvider extends BaseDownloadProvider {
    public name: ProviderType = 'browser';
    static features: Feature[] = ['concurrent', 'textContent'];

    /**
     * 下载一个资源
     * @param resource 站点 adapter 解析出的资源
     * @param expand 展开函数
     * @param template 文件名模板
     * @returns 任务ID
     */
    download(resource: Resource, expand: ExpandFn, template: string): string {
        const task: BaseResourceTask = createResourceTask(this, {
            resource,
            expand,
            template,
            fileTaskFactory: (parent, target) => new BrowserFileTask(parent, target),
        });
        this.tasks.push(task);
        this.runWithRetry(task);
        return task.id;
    }
}
