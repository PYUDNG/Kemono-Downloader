import { download, logger as globalLogger, saveAs } from "@/utils/main.js";
import { createFileTaskFactory } from "../../types/base/task.js";
import { BaseDownloadProvider, createResourceTask } from "../../types/base/provider.js";
import type { Transport } from "../../types/base/transport.js";
import type { DownloadOptions, ExpandFn, Resource } from "../../types/model.js";
import type { ProviderType } from "../../types/base/provider.js";
import { onModuleRegistered, registerGroup, registerItem } from "@/modules/settings/main.js";
import i18n, { i18nKeys } from "@/i18n/main.js";
import { computed } from "vue";
import { createProgressThrottler } from "../../utils/throttle.js";
import { createZipPackager, createZipTransport, getZipPackager, prepareRebindTransport } from "./zip.js";
import { createZipEntryStore } from "./zip-store.js";
import { getRootTask } from "../../types/base/state.js";
import { registerRebindHooks } from "../rebind-hooks.js";
import { browserCapabilities, browserQueue, isZipEnabled, zipEnabled } from "./common.js";
import BoxIcon from '~icons/prime/box';

const t = i18n.global.t;
const logger = globalLogger.withPath('downloader', 'provider', 'browser');

/**
 * 声明本下载器在「改绑下载器」时的行为  
 * - 被改绑走：丢弃打包暂存（`abandon`）并清掉任务上的打包标记
 * - 改绑过来：若开启了「下载为 zip」，仍按打包交付（否则会退化成逐个下载）
 */
registerRebindHooks('browser', {
    release(task) {
        const root = getRootTask(task);
        if (root.type !== 'resource') return;
        getZipPackager(root)?.abandon();
        root.state.bundled = false;
    },
    prepare: root => prepareRebindTransport(root),
});

// 设置
const $settings = i18nKeys.$downloader.$provider.$browser.$settings;

onModuleRegistered('downloader', () => {
    registerGroup('downloader', {
        id: 'browser',
        index: 2,
        name: computed(() => t($settings.$label)),
    });

    registerItem('downloader', [{
        id: 'zip',
        type: 'switch',
        label: computed(() => t($settings.$zip.$label)),
        caption: computed(() => t($settings.$zip.$caption)),
        icon: BoxIcon,
        value: zipEnabled,
        group: 'browser',
    }]);
});

/**
 * 浏览器内置下载器传输器
 * 网络资源经 GM_download 下载，内存资源直接保存
 */
export const browserTransport: Transport = {
    id: 'browser',
    capabilities: browserCapabilities,

    /**
     * 一次传输：内存资源直接保存，网络资源经队列下载
     */
    async run(task, ctx) {
        if (task.aborted) return;

        // 内存资源：直接保存
        if (task.target.kind === 'save') {
            task.markOngoing();
            task.progress.total = 1;
            task.progress.finished = 0;

            await saveAs(task.target.data!, task.target.path);

            if (task.aborted) return;
            task.progress.finished = 1;
            return;
        }

        // 网络资源：排队下载
        // 上次中断后控制器已 abort：本次尝试需要新的
        if (ctx.controller.signal.aborted) ctx.controller = new AbortController();
        const signal = ctx.controller.signal;

        // 进度节流：高频 onprogress 合并，结束时 flush
        const progress = createProgressThrottler((total, finished) => {
            task.progress.total = total;
            task.progress.finished = finished;
        });

        await browserQueue.enqueue(async () => {
            // 排队期间可能已被终止：直接放弃执行
            if (task.aborted) return;

            task.markOngoing();
            task.progress.total = task.progress.finished = -1;

            await download({
                url: task.target.url!,
                name: task.target.path,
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
            }, signal);

            if (task.aborted) return;
            progress.flush();
            // onprogress未必能保证任务完成时一定会以一个100%进度的回调结尾，因此这里需要手动设置任务进度
            task.progress.finished = task.progress.total;
        }, signal);
    },

    async abort(_task, ctx, _deleteFiles, _wasSettled) {
        ctx.controller.abort();
    },

    /**
     * 中断本次下载（一键重试的取消），不改变任务状态
     * 下次 doRun 会自动重建已中止的 controller
     */
    interrupt(_task, ctx) {
        ctx.controller.abort();
        return true;
    },
};

export default class BrowserDownloadProvider extends BaseDownloadProvider {
    public name: ProviderType = 'browser';
    static capabilities = browserTransport.capabilities;

    /**
     * 下载一个资源
     * @param resource 站点 adapter 解析出的资源
     * @param expand 展开函数
     * @param template 文件名模板
     * @param downloadOptions 本次下载的选项（如文件类型筛选）
     * @returns 任务ID
     */
    async download(resource: Resource, expand: ExpandFn, template: string, downloadOptions?: DownloadOptions): Promise<string> {
        // 未开启「下载为 zip」：与以前完全一样，逐个文件交给浏览器下载
        if (!isZipEnabled()) {
            const plain = createResourceTask(this, {
                resource,
                expand,
                template,
                fileTaskFactory: createFileTaskFactory(browserTransport),
                downloadOptions,
            });
            this.tasks.push(plain);
            this.runWithRetry(plain);
            return plain.id;
        }

        // 开启后：字节先写进暂存，整棵树全部成功时再打成一个 zip 交付
        const store = await createZipEntryStore();
        const packager = createZipPackager(store);
        const transport = createZipTransport(packager, browserQueue, browserCapabilities);
        const task = createResourceTask(this, {
            resource,
            expand,
            template,
            fileTaskFactory: createFileTaskFactory(transport),
            downloadOptions,
        });
        task.state.bundled = true;
        packager.attach(task);
        this.tasks.push(task);

        // 全部落定后再检查一次（叶子自己的落定检查发生在每次尝试结束时）
        void this.runWithRetry(task)
            .then(() => packager.maybeAutoSave())
            .catch(err => {
                logger.simple('Error', 'zip download failed to settle');
                logger.asLevel('Error', err);
            });

        return task.id;
    }
}
