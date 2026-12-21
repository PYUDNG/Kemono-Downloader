import type { DownloadOptions, DownloadTarget, ExpandFn, Resource, TaskLike } from "../model.js";
import { BaseFileTask, BaseResourceTask } from "./task.js";
import type { BulkRetryHandle } from "./task-store.js";
import { TaskStore } from "./task-store.js";
import type { EngineCapability } from "./capabilities.js";
import type { PromiseOrRaw } from "@/utils/main.js";

export type { BulkCounts, BulkRetryHandle, BulkRetryReport } from "./task-store.js";

/**
 * 引擎能力与 UI 功能的定义统一在 capabilities.ts：
 * - 能力（primitive）用于候选匹配与设置项派生的唯一来源
 * - 功能（feature）只用于设置界面与文案
 */
export {
    capabilitiesToFeatures,
    features,
    FEATURE_CAPABILITY,
    featureSupported,
} from "./capabilities.js";
export type { EngineCapability, Feature } from "./capabilities.js";

// 注意：这里使用 typeof import() 但不实际导入，以避免循环引用
export type ProviderType = keyof typeof import('../../providers/main.js');

/**
 * 下载器在界面上的展示顺序（越靠前越「开箱即用」）  
 * 不能依赖 `Object.keys(providers)`：ESM 命名空间对象的键是按字母序枚举的，会变成 aria2 → browser → fsa
 */
export const PROVIDER_ORDER = ['browser', 'fsa', 'aria2'] as const satisfies readonly ProviderType[];

/**
 * 下载provider基类  
 * - 不再自己持有任务列表：任务归 {@link TaskStore} 所有，多个 provider 可共享同一份列表
 * - 保留下载入口（接收站点无关的{@link Resource}）与“本 provider 支持哪些 feature”的静态声明
 */
export abstract class BaseDownloadProvider {
    public abstract name: ProviderType;

    /**
     * 任务存储  
     * 默认每个 provider 自有一个；应用层可注入共享实例，从而让不同下载器的任务出现在同一份列表里
     */
    protected readonly store: TaskStore;

    constructor(store: TaskStore = new TaskStore()) {
        this.store = store;
    }

    /**
     * 当前任务列表（委托给 {@link TaskStore}）
     */
    public get tasks(): TaskLike[] {
        return this.store.tasks;
    }

    /** 供 UI 读取当前一键重试句柄 */
    public get activeBulkRetry(): BulkRetryHandle | null {
        return this.store.activeBulkRetry;
    }

    /**
     * 移除一个任务（终止并移出列表）
     * @param deleteFiles 是否删除已下载的文件
     */
    public removeTask(taskId: string, deleteFiles: boolean = false): Promise<boolean> {
        return this.store.removeTask(taskId, deleteFiles);
    }

    /**
     * 下载一个资源（资源树根）  
     * 创建资源任务、加入任务列表并自动开始执行
     * @param resource 站点 adapter 解析出的资源（stub或已展开）
     * @param expand 站点 adapter 提供的展开函数
     * @param template 文件名模板（已按站点优先级解析）
     * @param downloadOptions 本次下载的选项（如「只下载图片」的文件类型筛选）；缺省 = 不筛选
     * @returns 任务ID
     */
    abstract download(resource: Resource, expand: ExpandFn, template: string, downloadOptions?: DownloadOptions): PromiseOrRaw<string>;

    /**
     * 重试单个任务（等价 UI 行内重试）
     */
    public retryTask(taskId: string): Promise<void> {
        return this.store.retryTask(taskId);
    }

    /**
     * 一键重试所有失败任务（实现见 {@link TaskStore.retryFailed}）
     */
    public retryFailed(opts: {
        includeNonRetryable?: boolean;
        oneShot?: boolean;
        concurrency?: number;
    } = {}): BulkRetryHandle {
        return this.store.retryFailed(opts);
    }

    /**
     * 是否存在可重试的失败单元（实现见 {@link TaskStore.hasRetryableTargets}）
     */
    public hasRetryableTargets(): boolean {
        return this.store.hasRetryableTargets();
    }

    /**
     * 执行任务  
     * 自动重试现在由叶子传输/容器 expand 各自的 RetryPolicy 负责，这里只等待首次整体完成
     * @param task 需要执行的任务
     */
    protected async runWithRetry(task: BaseResourceTask) {
        await task.init;
        await task.run();
    }
}

/**
 * 资源任务构造选项（供provider实现{@link BaseDownloadProvider.download}时使用）
 */
export interface ResourceTaskCreationOptions {
    resource: Resource;
    expand: ExpandFn;
    template: string;
    fileTaskFactory: (parent: BaseResourceTask, target: DownloadTarget) => BaseFileTask;
    /** 本次下载的选项（如文件类型筛选）；缺省 = 不筛选 */
    downloadOptions?: DownloadOptions;
}

/**
 * 创建资源任务的辅助函数  
 * provider实现`download`时调用，自动注入provider信息与features
 */
export function createResourceTask(
    provider: BaseDownloadProvider,
    options: ResourceTaskCreationOptions,
): BaseResourceTask {
    return new BaseResourceTask(null, options.resource, {
        engine: provider.name,
        capabilities: (provider.constructor as typeof BaseDownloadProvider & { capabilities: readonly EngineCapability[] }).capabilities,
        template: options.template,
        expand: options.expand,
        fileTaskFactory: options.fileTaskFactory,
        downloadOptions: options.downloadOptions,
    });
}
