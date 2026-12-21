import { computed, markRaw, reactive, toRaw, type ComputedRef } from "vue";
import { v4 as uuid } from "uuid";
import { Nullable, PromiseOrRaw } from "@/utils/main.js";
import { constructFilename } from "../../utils/main.js";
import { FeatureNotSupportedError } from "./error.js";
import { classifyError } from "./classify.js";
import { taskEvents } from "./events.js";
import { cancelRetry, cancelRetrySubtree, defaultRetryPolicy, waitForRetry } from "./retry.js";
import { deriveContainerStatus } from "./state.js";
import type { AttemptContext, Transport } from "./transport.js";
import type {
    DownloadTarget,
    DownloadOptions,
    ExpandFn,
    FileSpec,
    Progress,
    Resource,
    Status,
    TaskError,
    TaskLike,
    TaskRuntimeState,
} from "../model.js";
import type { ProviderType } from "./provider.js";
import type { EngineCapability } from "./capabilities.js";
import { readDownloadPreferences, resolveFiles } from "../../policy.js";

/**
 * 资源任务构造选项
 */
export interface ResourceTaskOptions {
    /**
     * 该任务树固定使用的下载器（引擎）标识
     */
    engine: string;

    /**
     * 当前引擎支持的能力（决定候选过滤、容器级暂停等行为）
     */
    capabilities: readonly EngineCapability[];

    /**
     * 文件名模板（已按"站点专属优先于通用"解析）
     */
    template: string;

    /**
     * site adapter 提供的展开函数
     */
    expand: ExpandFn;

    /**
     * 叶子任务工厂（provider 注入自己的文件任务类）
     */
    fileTaskFactory: (parent: BaseResourceTask, target: DownloadTarget) => BaseFileTask;

    /**
     * 本次下载的选项（如「只下载图片」的文件类型筛选）；缺省 = 不筛选  
     * 整棵树共享同一个对象，改绑重建文件任务时会继续套用
     */
    downloadOptions?: DownloadOptions;
}

/**
 * 任务基类  
 * 只持有“运行时元数据”这一份可写状态；`progress` 由叶子/容器分别实现
 */
export abstract class BaseTask {
    public readonly id: string = uuid();
    public abstract readonly type: 'resource' | 'file';

    /**
     * 当前使用的下载器（引擎）  
     * 存在响应式 `state` 里：改绑会改变它，徽标与“用当前下载器重新下载”菜单项需要跟着更新
     */
    public get engine(): string {
        return this.state.engine;
    }

    public set engine(value: string) {
        this.state.engine = value;
    }

    /**
     * 唯一可写的运行时状态
     */
    public readonly state: TaskRuntimeState = reactive({
        name: null,
        engine: '',
        phase: 'init',
        started: false,
        intent: 'none',
        attempt: 0,
        maxRetries: 0,
        error: null,
        retryAt: null,
        retrying: false,
        disposed: false,
        dropped: [],
        finalizing: null,
        bundled: false,
        downloadOptions: null,
    });

    public abstract get progress(): Readonly<Progress>;

    /**
     * 当前状态便捷读取
     */
    public get status(): Status {
        return this.progress.status;
    }

    /**
     * 是否已被用户取消（只读便捷判断；避免在 async 流程中被 TS 过度收窄）
     */
    public get aborted(): boolean {
        return this.state.intent === 'abort';
    }

    /**
     * 当前生命周期阶段（只读便捷判断）
     */
    public get phase(): TaskRuntimeState['phase'] {
        return this.state.phase;
    }

    public get name(): Nullable<string> {
        return this.state.name;
    }

    public set name(value: Nullable<string>) {
        this.state.name = value;
    }

    constructor() {
        // 任务实例本身不进入 Vue 代理：响应式只来自 state / progress / subTasks
        markRaw(this);
    }

    /**
     * 本次尝试是否被 {@link interrupt} 主动打断  
     * 打断只中断在途传输，不改变任务状态（任务仍保留原来的错误）
     */
    private interrupted = false;

    /**
     * 重试前的错误，被中断时用于恢复，避免把“被打断”记成新的失败原因
     */
    protected lastErrorBeforeAttempt: TaskError | null = null;

    /**
     * 中断当前正在进行的尝试（供一键重试的“取消”使用）  
     * 与 {@link abort} 的区别：不设置 `intent`、不把任务标记为已取消  
     * @returns 是否真的打断了某个在途操作
     */
    public interrupt(): boolean {
        try {
            if (!this.doInterrupt()) return false;
            this.interrupted = true;
            return true;
        } catch (err) {
            console.error('task interrupt failed', this.name, err);
            return false;
        }
    }

    /**
     * 真正的中断动作，返回是否打断了在途操作
     */
    protected abstract doInterrupt(): boolean;

    /**
     * 读取并清除中断标记
     */
    protected didInterrupt(): boolean {
        const value = this.interrupted;
        this.interrupted = false;
        return value;
    }

    /**
     * 清除尚未消费的中断标记（开始新一次尝试前调用）
     */
    protected clearInterrupt(): void {
        this.interrupted = false;
    }

    /**
     * 被打断后恢复重试前的错误，让任务仍表现为“原来的失败”  
     * 原本没有错误（例如刚展开、还没尝试过的文件）时，记一个“已取消”的可重试错误，
     * 避免出现“状态是 error 但没有错误原因”，导致下次重试找不到目标
     */
    protected restoreErrorAfterInterrupt(): void {
        this.state.error = this.lastErrorBeforeAttempt ?? {
            kind: 'aborted',
            retryable: true,
            message: 'aborted',
            at: Date.now(),
        };
        this.state.retrying = false;
        this.state.retryAt = null;
        this.restoreProgressAfterInterrupt();
    }

    /**
     * 被打断后恢复进度状态（由子类覆盖）
     */
    protected restoreProgressAfterInterrupt(): void {
        // 默认无进度可恢复
    }

    public abstract run(): Promise<void>;
    public abstract pause(): PromiseOrRaw<unknown>;
    public abstract unpause(): PromiseOrRaw<unknown>;
    public abstract abort(deleteFiles?: boolean): Promise<void>;
    public abstract retry(): Promise<void>;
    public abstract restart(deleteFiles?: boolean): Promise<void>;

    /**
     * 重置到可执行状态（不负责 abort/重新展开）
     */
    public abstract reset(): void;
}

/**
 * 文件任务（叶子）：下载或保存单个文件  
 * 由各provider子类实现一次传输（{@link doRun}）与一次终止（{@link doAbort}）
 */
export abstract class BaseFileTask extends BaseTask {
    public readonly type = 'file' as const;

    public parent: Nullable<BaseResourceTask> = null;
    public subTasks: TaskLike[] = reactive([]);
    public init: Promise<void> = Promise.resolve();
    public target: DownloadTarget;

    /**
     * 叶子进度是唯一可写状态；保留 `task.progress.status = ...` 的既有写法
     */
    private readonly _progress = reactive<Progress>({
        total: -1,
        finished: -1,
        status: 'queue',
    });

    /**
     * 单飞：一次 run 的完整 Promise
     */
    private _running: Promise<void> | null = null;

    /**
     * 供一键重试使用：首轮尝试 settle 时 resolve（后台自动重试仍继续）
     */
    private _firstSettled: (() => void) | null = null;

    constructor(parent: Nullable<BaseResourceTask>, target: DownloadTarget) {
        super();
        this.parent = parent ?? null;
        this.target = markRaw(target);
        this.name = target.path;
        this.state.phase = 'ready';
    }

    public get progress(): Progress {
        return this._progress;
    }

    /**
     * 一次传输；失败必须 throw，由 {@link run} 统一分类/落态
     */
    protected abstract doRun(): Promise<void>;

    /**
     * 终止底层传输；不应该改动任务状态（由 {@link abort} 负责）
     * @param deleteFiles 是否删除已下载文件
     * @param wasSettled 调用 abort 前是否已经是终态（complete/error）
     */
    protected abstract doAbort(deleteFiles: boolean, wasSettled: boolean): Promise<void>;

    /**
     * 是否有一次传输正在进行（供子类判断是否需要中断）
     */
    protected get busy(): boolean {
        return this._running !== null;
    }

    /**
     * 默认不打断（不支持中断的 provider 保持此实现）
     */
    protected doInterrupt(): boolean {
        return false;
    }

    /**
     * 被打断后回到“错误”状态（叶子本来就在错误列表里）
     */
    protected override restoreProgressAfterInterrupt(): void {
        this._progress.status = 'error';
    }

    public async run(): Promise<void> {
        if (this.state.disposed || this.aborted) return;
        return this._running ??= this.runLoop().finally(() => {
            this._running = null;
        });
    }

    /**
     * 只执行一次尝试  
     * - `oneShot`：一次性重试，失败即停，不再按 `autoRetry` 续命（一键重试）
     * - 否则：首轮失败后按策略排后台定时器继续重试，本方法在首轮落定时就返回
     */
    public async retryOnce(onlyRetryable: boolean = true, oneShot: boolean = false): Promise<void> {
        if (
            onlyRetryable
            && this._progress.status === 'error'
            && this.state.error
            && !this.state.error.retryable
        ) return;

        cancelRetry(this.id);
        await this._running;

        // 记录重试前的错误：被打断时恢复，避免留下“被中断”这种假错误
        this.lastErrorBeforeAttempt = this.state.error;
        this.clearInterrupt();
        this.resetForRetry();

        const { promise, resolve } = Promise.withResolvers<void>();
        this._firstSettled = resolve;
        this._running = this.runLoop(oneShot).finally(() => {
            this._running = null;
        });
        await promise;
    }

    private settleFirst(): void {
        const resolve = this._firstSettled;
        this._firstSettled = null;
        resolve?.();
    }

    private resetForRetry(): void {
        this.state.intent = 'none';
        this.state.attempt = 0;
        this.state.maxRetries = 0;
        this.state.error = null;
        this.state.retryAt = null;
        this.state.retrying = false;
        this._progress.status = 'queue';
        this._progress.total = -1;
        this._progress.finished = -1;
    }

    /**
     * 由传输实现在“真正开始传输/占用队列槽位后”调用  
     * 排队等待期间保持 `queue`，避免所有排队任务都显示成 downloading
     */
    public markOngoing(): void {
        if (this.aborted || this.state.disposed) return;
        this._progress.status = 'ongoing';
    }

    /**
     * 传输循环  
     * @param oneShot 一次性模式：失败即停，不读 `autoRetry`、不排后台重试
     */
    private async runLoop(oneShot: boolean = false): Promise<void> {
        if (this.state.disposed || this.aborted) {
            this.settleFirst();
            return;
        }

        this.state.started = true;

        for (;;) {
            if (this.state.disposed || this.aborted) {
                this.settleFirst();
                return;
            }

            this.state.attempt++;
            this.state.retrying = true;
            this.state.retryAt = null;
            // 先保持 queue；doRun 真正开始传输时再调用 markOngoing()
            this._progress.status = 'queue';

            try {
                await this.doRun();

                if (this.aborted) {
                    this._progress.status = 'aborted';
                    this.state.retrying = false;
                    this.settleFirst();
                    return;
                }

                this._progress.status = 'complete';
                this.state.error = null;
                this.state.retrying = false;
                this.settleFirst();
                return;
            } catch (err) {
                if (this.aborted) {
                    this._progress.status = 'aborted';
                    this.state.retrying = false;
                    this.settleFirst();
                    return;
                }

                // 被“取消一键重试”主动打断：恢复原错误，不记新的失败
                if (this.didInterrupt()) {
                    this.restoreErrorAfterInterrupt();
                    this.settleFirst();
                    return;
                }

                const error = classifyError(err);
                this.state.error = error;
                this._progress.status = 'error';

                // 一次性模式下额度视为 0：本次失败即为最终结果
                const maxRetries = oneShot ? 0 : defaultRetryPolicy.maxRetries();
                this.state.maxRetries = maxRetries;
                const retriesUsed = this.state.attempt - 1;

                if (!error.retryable || (maxRetries >= 0 && retriesUsed >= maxRetries)) {
                    this.state.retrying = false;
                    this.state.retryAt = null;
                    // 已落定为最终失败，不会再自动重试：广播给 GUI，供“修复环境后重试”的入口使用
                    taskEvents.emit('error', { task: this, error });
                    this.settleFirst();
                    return;
                }

                const delay = defaultRetryPolicy.delayFor(this.state.attempt, error);
                this.state.retryAt = defaultRetryPolicy.now() + delay;
                // 首轮已落定：后台继续重试，一键重试的报告不需要等无限重试
                this.settleFirst();
                const cancelled = await waitForRetry(this.id, delay);

                if (cancelled || this.state.disposed || this.aborted) {
                    this.state.retrying = false;
                    this.state.retryAt = null;
                    this.settleFirst();
                    return;
                }
            }
        }
    }

    /**
     * 手动重试：取消退避、重置 attempt、立即执行首轮；之后仍按策略继续
     */
    public async retry(): Promise<void> {
        if (this._progress.status !== 'error' && !this.state.retrying) return;

        cancelRetry(this.id);
        await this._running;

        this.resetForRetry();
        await this.run();
    }

    /**
     * 重置并从头执行
     */
    public async restart(deleteFiles: boolean = false): Promise<void> {
        await this.abort(deleteFiles);
        this.reset();
        await this.run();
    }

    public reset(): void {
        cancelRetry(this.id);
        this.state.intent = 'none';
        this.state.started = false;
        this.state.attempt = 0;
        this.state.maxRetries = 0;
        this.state.error = null;
        this.state.retryAt = null;
        this.state.retrying = false;

        this._progress.status = 'queue';
        this._progress.total = -1;
        this._progress.finished = -1;
    }

    public async abort(deleteFiles: boolean = false): Promise<void> {
        const wasSettled = this._progress.status === 'complete' || this._progress.status === 'error';

        this.state.intent = 'abort';
        this.state.retryAt = null;
        this.state.retrying = false;
        this._progress.status = 'aborted';
        cancelRetry(this.id);

        try {
            await this.doAbort(deleteFiles, wasSettled);
        } catch (err) {
            console.error('file task abort failed', this.name, err);
        }

        await this._running;
    }

    public abstract pause(): PromiseOrRaw<unknown>;
    public abstract unpause(): PromiseOrRaw<unknown>;
}

/**
 * 该任务能否改用“具备这些能力”的引擎重下  
 * - 文件任务：必须是该引擎支持的写入通道（`save` 引擎不支持就改绑不过去）
 * - 资源任务：恒可——文件列表会按新能力重新解析，不支持的项本来就不会生成为子任务
 * @param task 目标任务
 * @param capabilities 目标引擎的能力
 */
export function canRebindWith(task: TaskLike, capabilities: readonly EngineCapability[]): boolean {
    return task.type === 'resource' || capabilities.includes(task.target.kind);
}

/**
 * 为某个传输器构造叶子任务工厂  
 * provider 创建任务、任务改绑引擎都走这里，保证“工厂与传输器”不会配错
 * @param transport 叶子任务使用的传输器
 */
export function createFileTaskFactory(transport: Transport) {
    return (parent: Nullable<BaseResourceTask>, target: DownloadTarget) => new FileTask(parent, target, transport);
}

/**
 * 具体文件任务：把一次传输委托给 {@link Transport}  
 * 任务本身不再由各个 provider 子类实现；它只记录“用哪个引擎（{@link Transport.id}）”
 */
export class FileTask extends BaseFileTask {
    private transport: Transport;
    private readonly ctx: AttemptContext;

    constructor(
        parent: Nullable<BaseResourceTask>,
        target: DownloadTarget,
        transport: Transport,
    ) {
        super(parent, target);
        this.engine = transport.id;
        this.transport = transport;
        this.ctx = {
            controller: new AbortController(),
            deleteFiles: false,
        };
    }

    protected doRun(): Promise<void> {
        return this.transport.run(this, this.ctx);
    }

    protected doAbort(deleteFiles: boolean, wasSettled: boolean): Promise<void> {
        this.ctx.deleteFiles = deleteFiles;
        return this.transport.abort(this, this.ctx, deleteFiles, wasSettled);
    }

    protected override doInterrupt(): boolean {
        if (!this.busy) return false;
        return this.transport.interrupt?.(this, this.ctx) ?? false;
    }

    /**
     * 重新钉住引擎（“用当前下载器重试”）  
     * 中断旧引擎的在途尝试、丢弃它的运行时句柄，然后从头用新引擎下载
     * @param transport 新引擎的传输器
     * @returns 是否执行了改绑；目标引擎不支持该文件的写入通道时返回 `false`
     */
    public async rebind(transport: Transport): Promise<boolean> {
        if (this.transport === transport) return false;
        // 目标引擎必须能处理这个写入通道，否则（如 aria2 保存文字内容）不允许改绑
        if (!canRebindWith(this, transport.capabilities)) return false;

        // 先停掉旧引擎的在途传输，避免它继续写文件
        this.interrupt();
        // 中断标记只用于“取消重试”，这里手动消费，避免下一次尝试把它当成取消
        this.didInterrupt();

        this.transport = transport;
        this.engine = transport.id;
        this.ctx.controller = new AbortController();
        this.ctx.handle = undefined;
        this.ctx.deleteFiles = false;

        await this.restart(false);
        return true;
    }

    public pause(): PromiseOrRaw<unknown> {
        if (!this.transport.pause)
            throw new FeatureNotSupportedError('Unsupported feature: pause', this.engine as ProviderType);
        return this.transport.pause(this, this.ctx);
    }

    public unpause(): PromiseOrRaw<unknown> {
        if (!this.transport.unpause)
            throw new FeatureNotSupportedError('Unsupported feature: pause', this.engine as ProviderType);
        return this.transport.unpause(this, this.ctx);
    }
}

/**
 * 资源任务：递归容器  
 * 持有 site adapter 产出的{@link Resource}，初始化时经`expand`展开并构建子任务树，执行时递归运行子任务  
 * 容器状态完全由子任务派生，不再由子任务反向写入
 */
export class BaseResourceTask extends BaseTask {
    public readonly type = 'resource' as const;
    public readonly resource: Resource;
    public init: Promise<void> = Promise.resolve();
    public parent: Nullable<BaseResourceTask> = null;
    public subTasks: TaskLike[] = reactive([]);

    private options: ResourceTaskOptions;
    private _running: Promise<void> | null = null;

    /**
     * 容器进度：构造时创建一次，只读派生  
     * 通过 `toRaw(this)` 访问，避免实例被意外放进 reactive 容器时 computed 被解包
     */
    private readonly _progress: ComputedRef<Progress> = computed<Progress>(() => {
        // 收尾工作（例如打包成 zip）由下载器自行维护进度，直接透出；取消优先于收尾
        const finalizing = this.state.finalizing;
        if (finalizing && this.state.intent !== 'abort') {
            return {
                status: 'finalizing',
                total: finalizing.total,
                finished: finalizing.finished,
            };
        }

        const status = deriveContainerStatus(this.state, this.subTasks);
        const ready = this.state.phase === 'ready';
        return {
            status,
            total: ready ? this.subTasks.length : -1,
            finished: ready
                ? this.subTasks.filter(task => task.progress.status === 'complete').length
                : -1,
        };
    });

    constructor(parent: Nullable<BaseResourceTask>, resource: Resource, options: ResourceTaskOptions) {
        super();
        this.parent = parent ?? null;
        this.resource = markRaw(resource);
        this.options = options;
        this.engine = options.engine;
        this.state.downloadOptions = options.downloadOptions ?? null;

        // 初始化：展开资源并构建子任务
        this.init = this.expandAndBuild();
    }

    public get progress(): Readonly<Progress> {
        return (toRaw(this) as this)._progress.value;
    }

    /**
     * 当前展开请求的控制器；仅在展开进行中存在
     */
    private expandController: AbortController | null = null;

    /**
     * 中断展开请求与本子树里正在进行的尝试  
     * 展开不支持 signal 的站点会忽略中断，退回“等这次展开结束”
     */
    protected doInterrupt(): boolean {
        let interrupted = false;

        if (this.expandController) {
            this.expandController.abort();
            interrupted = true;
        }

        for (const child of this.subTasks) {
            if (child.interrupt()) interrupted = true;
        }

        return interrupted;
    }

    /**
     * 展开被打断后回到“展开失败”，错误恢复为重试前的那一个
     */
    protected override restoreProgressAfterInterrupt(): void {
        this.state.phase = 'failed';
    }

    /**
     * 展开资源并构建子任务树  
     * 展开失败时进入 `phase='failed'`；`retry()` 会重新展开
     */
    private async expandAndBuild(): Promise<void> {
        this.state.attempt++;
        this.state.retrying = true;
        this.state.retryAt = null;
        this.state.phase = 'expanding';
        this.state.dropped = [];

        const controller = new AbortController();
        this.expandController = controller;
        // 清掉上一轮残留的中断标记，避免把真实的展开失败误判成“被打断”
        this.clearInterrupt();

        try {
            // 展开资源（填充 name/meta/files/children）
            // 适配器只产出候选（有什么、有哪些版本），不看用户偏好
            await this.options.expand(this.resource, controller.signal);

            // 取消/移除期间不再构建子树
            if (this.state.disposed || this.aborted) {
                this.state.retrying = false;
                return;
            }

            // 设置名称
            this.name = this.resource.name ?? null;

            // 构建子任务：本层文件 + 子资源（递归）
            const nextTasks: TaskLike[] = [...this.buildFileTasks()];
            this.resource.children?.forEach(child => {
                nextTasks.push(new BaseResourceTask(this, child, this.options));
            });

            this.subTasks.splice(0, this.subTasks.length, ...nextTasks);
            this.state.phase = 'ready';
            this.state.error = null;
            this.state.retrying = false;
        } catch (err) {
            // 被“取消一键重试”打断：恢复原错误，不记新的失败
            if (this.didInterrupt()) {
                this.restoreErrorAfterInterrupt();
                return;
            }

            // 展开失败：由派生状态暴露 error，可重试
            this.state.error = classifyError(err);
            this.state.phase = 'failed';
            this.state.retrying = false;
            console.error('resource expand failed', err);
        } finally {
            if (this.expandController === controller) this.expandController = null;
        }
    }

    /**
     * 按当前偏好与引擎能力构建本层文件任务（同时刷新 `state.dropped`）  
     * 策略层统一收敛：先按用户偏好（要不要），再按引擎能力（能不能），最后选版本（哪个）
     */
    private buildFileTasks(): BaseFileTask[] {
        const { selected, dropped } = resolveFiles(
            this.resource.files ?? [],
            this.options.capabilities,
            readDownloadPreferences(),
            this.options.downloadOptions,
        );
        this.state.dropped = dropped;

        const metaChain = this.metaChain();
        return selected.map((file, i) => this.options.fileTaskFactory(
            this,
            buildDownloadTarget(file, metaChain, i + 1, this.options.template),
        ));
    }

    /**
     * 只重建本层文件任务，保留子资源任务对象  
     * 引擎能力变化后文件列表/编号可能不同，因此文件任务必须重算；子资源任务本身不受影响
     */
    private rebuildFileTasks(): void {
        const fileTasks = this.buildFileTasks();
        const resourceTasks = this.subTasks.filter(task => task.type === 'resource');
        this.subTasks.splice(0, this.subTasks.length, ...fileTasks, ...resourceTasks);
    }

    /**
     * 把引擎与随之派生的能力、叶子工厂换掉，并递归到子资源任务  
     * 只改执行层，不动 `resource` / `phase` / `init`：资源数据仍在内存里，因此不需要重新展开
     * @param transport 新引擎的传输器
     */
    private applyTransportRecursively(transport: Transport): void {
        this.engine = transport.id;
        this.options = {
            ...this.options,
            engine: transport.id,
            capabilities: transport.capabilities,
            fileTaskFactory: createFileTaskFactory(transport),
        };
        this.rebuildFileTasks();

        for (const task of this.subTasks) {
            if (task.type === 'resource') (task as BaseResourceTask).applyTransportRecursively(transport);
        }
    }

    /**
     * 改用另一个引擎从头下载整棵子树  
     * - 已展开的资源直接复用（不重新请求 API），子资源任务对象也保留；
     * - 引擎能力变化会影响“要哪些文件”，因此本层文件任务按新能力重算、全部重下；
     * - 已经下载的旧文件不删除（`abort(false)`），它们仍在旧引擎的目的地里
     * @param transport 新引擎的传输器
     * @returns 是否执行了改绑（引擎相同则返回 `false`）
     */
    public async rebind(transport: Transport): Promise<boolean> {
        if (this.options.engine === transport.id) return false;

        this.interrupt();
        // 先用旧传输器级联清理在途传输；不删文件
        await this.abort(false);
        // 等仍在进行的展开收尾（展开忽略中断时退化为等它结束），避免与重新构建交错
        await this.init.catch(() => undefined);

        this.applyTransportRecursively(transport);
        // 已展开（ready）时只重置子任务，不会重新展开；展开失败过的子资源会自行重新展开
        this.reset();

        await this.run();
        return true;
    }

    /**
     * 祖先链meta（root在前，自身在后），供文件名模板引擎使用
     */
    private metaChain(): Record<string, string | number | null>[] {
        const chain: Record<string, string | number | null>[] = [];
        let current: Nullable<BaseResourceTask> = this;
        while (current) {
            chain.unshift(current.resource.meta);
            current = current.parent;
        }
        return chain;
    }

    /**
     * 开始执行任务：递归运行所有子任务
     */
    public async run(): Promise<void> {
        if (this.state.disposed || this.aborted) return;
        return this._running ??= this.runInternal().finally(() => {
            this._running = null;
        });
    }

    private async runInternal(): Promise<void> {
        await this.ensureExpanded();

        if (
            this.phase !== 'ready'
            || this.aborted
            || this.state.disposed
        ) return;

        this.state.started = true;

        await Promise.allSettled(this.subTasks.map(subTask =>
            // 子任务自身处理错误；这里只负责编排
            isRunnable(subTask) ? subTask.run() : undefined,
        ));
    }

    /**
     * 确保资源已展开；展开失败后返回，由 retry 重新展开
     */
    private async ensureExpanded(): Promise<void> {
        if (this.phase === 'ready') return;

        if (this.phase === 'init') {
            this.init = this.expandAndBuild();
        }

        await this.init;

        // 展开失败：按 autoRetry 退避重试；容器自身错误只影响 expand
        while (this.phase === 'failed' && !this.aborted && !this.state.disposed) {
            const error = this.state.error;
            const maxRetries = defaultRetryPolicy.maxRetries();
            this.state.maxRetries = maxRetries;
            const retriesUsed = Math.max(0, this.state.attempt - 1);

            if (!error?.retryable || (maxRetries >= 0 && retriesUsed >= maxRetries)) return;

            const delay = defaultRetryPolicy.delayFor(this.state.attempt, error);
            this.state.retryAt = defaultRetryPolicy.now() + delay;
            this.state.retrying = true;
            const cancelled = await waitForRetry(this.id, delay);

            if (cancelled || this.aborted || this.state.disposed) {
                this.state.retrying = false;
                this.state.retryAt = null;
                return;
            }

            this.state.retryAt = null;
            this.state.error = null;
            this.state.phase = 'init';
            this.init = this.expandAndBuild();
            await this.init;
        }
    }

    /**
     * 暂停任务  
     * 仅当当前provider支持`pause`feature时有效，否则抛出{@link FeatureNotSupportedError}
     */
    public pause(): PromiseOrRaw<unknown> {
        if (!this.options.capabilities.includes('pause'))
            throw new FeatureNotSupportedError('Unsupported feature: pause', this.engine as ProviderType);

        this.state.intent = 'pause';
        return Promise.allSettled(this.subTasks.map(subTask => Promise.resolve(subTask.pause())));
    }

    /**
     * 取消暂停任务
     */
    public unpause(): PromiseOrRaw<unknown> {
        if (!this.options.capabilities.includes('pause'))
            throw new FeatureNotSupportedError('Unsupported feature: pause', this.engine as ProviderType);

        this.state.intent = 'none';
        return Promise.allSettled(this.subTasks.map(subTask => Promise.resolve(subTask.unpause())));
    }

    /**
     * 终止任务  
     * 级联终止所有子任务
     * @param deleteFiles 是否删除该任务已下载的文件
     */
    public async abort(deleteFiles: boolean = false): Promise<void> {
        this.state.intent = 'abort';
        this.state.retryAt = null;
        this.state.retrying = false;
        cancelRetrySubtree(this);

        await Promise.allSettled(this.subTasks.map(subTask => Promise.resolve(subTask.abort(deleteFiles))));
        await this._running;
    }

    /**
     * 重试任务  
     * - 展开失败：重新展开并执行
     * - 子任务存在错误：重试所有失败的子任务
     */
    public async retry(): Promise<void> {
        // 展开失败：手动重试应重新获得完整的 autoRetry 额度
        if (this.state.phase === 'failed') {
            cancelRetry(this.id);
            await this._running;
            this.state.intent = 'none';
            this.state.error = null;
            this.state.attempt = 0;
            this.state.retryAt = null;
            this.state.retrying = false;
            this.subTasks.splice(0, this.subTasks.length);
            this.state.phase = 'init';
            this.init = this.expandAndBuild();
            await this.init;

            if (this.phase === 'ready') await this.run();
            return;
        }

        if (this.progress.status !== 'error') return;

        const failed = this.subTasks.filter(subTask => subTask.progress.status === 'error');
        await Promise.allSettled(failed.map(subTask => Promise.resolve(subTask.retry())));
    }

    /**
     * 只执行一次重试（一键重试报告用）  
     * @param onlyRetryable 是否跳过不可重试项
     * @param oneShot 一次性模式：失败即停，不再按 `autoRetry` 续命
     */
    public async retryOnce(onlyRetryable: boolean = true, oneShot: boolean = false): Promise<void> {
        // 展开失败：先重试一次 expand，再把新子任务纳入首轮
        if (this.state.phase === 'failed') {
            if (onlyRetryable && this.state.error && !this.state.error.retryable) return;

            cancelRetry(this.id);
            await this._running;
            // 记录重试前的错误：展开被打断时恢复
            this.lastErrorBeforeAttempt = this.state.error;
            this.clearInterrupt();
            this.state.intent = 'none';
            this.state.error = null;
            this.state.attempt = 0;
            this.state.retryAt = null;
            this.state.retrying = false;
            this.subTasks.splice(0, this.subTasks.length);
            this.state.phase = 'init';
            this.init = this.expandAndBuild();
            await this.init;

            if (this.phase === 'ready') {
                this.state.started = true;
                await Promise.allSettled(this.subTasks.map(subTask => subTask.retryOnce(onlyRetryable, oneShot)));
            }
            return;
        }

        const status = this.progress.status;

        // 新展开的子树（queue）还没有首次尝试：纳入首轮
        if (status === 'queue' || status === 'init') {
            this.state.started = true;
            await Promise.allSettled(this.subTasks.map(subTask => subTask.retryOnce(onlyRetryable, oneShot)));
            return;
        }

        if (status !== 'error') return;

        const failed = this.subTasks.filter(subTask => subTask.progress.status === 'error');
        await Promise.allSettled(failed.map(subTask => subTask.retryOnce(onlyRetryable, oneShot)));
    }

    /**
     * 重置整棵子树并从头执行
     */
    public async restart(deleteFiles: boolean = false): Promise<void> {
        await this.abort(deleteFiles);

        // 若还在展开，等待展开结束（abort 会把 intent 置为 abort，expand 后不会再建子树）
        await this.init.catch(() => undefined);

        this.reset();
        await this.run();
    }

    public reset(): void {
        cancelRetry(this.id);
        this.state.intent = 'none';
        this.state.started = false;
        this.state.attempt = 0;
        this.state.maxRetries = 0;
        this.state.error = null;
        this.state.retryAt = null;
        this.state.retrying = false;

        if (
            this.state.phase === 'failed'
            || this.state.phase === 'expanding'
            || this.state.phase === 'init'
        ) {
            // 需要重新展开；run -> ensureExpanded 会创建新的 init
            this.subTasks.splice(0, this.subTasks.length);
            this.state.phase = 'init';
            this.init = Promise.resolve();
            return;
        }

        for (const subTask of this.subTasks) subTask.reset();
    }

    /**
     * 检查所有subTasks中是否存在给定状态的task
     */
    public hasTaskStatus(status: Status): boolean {
        return this.subTasks.some(subTask => subTask.progress.status === status);
    }
}

/**
 * 子任务是否可以交给 run()
 * - `init/queue`：尚未执行
 * - `ongoing`：可能仍在 expand（资源子任务）或已经在跑；run() 是单飞的，重复调用安全
 * 注意：不能把 `ongoing` 排除，否则父任务在子资源 expand 期间启动 run 会永久跳过这些子资源
 */
function isRunnable(task: TaskLike): boolean {
    const status = task.progress.status;
    return status === 'init' || status === 'queue' || status === 'ongoing';
}

/**
 * 根据文件规格与文件名模板构建叶子任务的目标文件
 * @param file 文件规格（site adapter 展开时产出）
 * @param metaChain 祖先资源meta链（root在前）
 * @param p 该文件在当前资源文件列表中的序号（从1开始）
 * @param template 文件名模板
 */
function buildDownloadTarget(
    file: FileSpec,
    metaChain: Record<string, string | number | null>[],
    p: number,
    template: string,
): DownloadTarget {
    const path = constructFilename(metaChain, file, p, template);
    return {
        kind: file.kind,
        path,
        ...(file.kind === 'download' ? { url: file.url } : { data: file.data }),
    };
}
