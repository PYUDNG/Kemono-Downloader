import type { Nullable, PromiseOrRaw } from "@/utils/main.js";

/**
 * 推荐语义资源类型词汇表  
 * 站点 adapter 应尽量使用这些类型（以获得统一的图标/文案展示），亦可自定义扩展
 */
export const ResourceTypes = {
    /** 单篇帖子/内容 */
    POST: 'post',
    /** 多个帖子的合集 */
    POSTS: 'posts',
    /** 创作者主页 */
    CREATOR: 'creator',
    /** 服务器（如Discord服务器） */
    SERVER: 'server',
    /** 频道（如Discord频道） */
    CHANNEL: 'channel',
} as const;
export type ResourceType = typeof ResourceTypes[keyof typeof ResourceTypes] | (string & {});
/**
 * 任务状态  
 * - `'init'`: 任务创建完毕，正在初始化，目前尚未准备好执行
 * - `'queue'`: 任务创建完毕且初始化完毕，在队列中随时可以开始执行
 * - `'ongoing'`: 任务执行中
 * - `'paused'`: 任务被暂停
 * - `'complete'`: 任务已执行完毕
 * - `'aborted'`: 任务被取消/终止
 * - `'error'`: 任务出现错误
 * - `'finalizing'`: 下载部分已结束，正在做收尾工作（例如把文件打包成一个压缩包）；具体含义由下载器决定
 */
export type Status = 'init' | 'queue' | 'ongoing' | 'paused' | 'complete' | 'aborted' | 'error' | 'finalizing';

/**
 * 进度
 */
export interface Progress {
    /**
     * 任务状态
     */
    status: Status;

    /**
     * 任务总量  
     * 仅当任务状态为`'ongoing'`时有效  
     * 当由于任何原因导致此属性无效/无值时应设为`-1`
     */
    total: number;

    /**
     * 已完成数量  
     * 仅当任务状态为`'ongoing'`时有效  
     * 当由于任何原因导致此属性无效/无值时应设为`-1`
     */
    finished: number;
}

/**
 * 容器任务的生命周期阶段  
 * - `init`: 尚未开始展开
 * - `expanding`: 正在展开
 * - `ready`: 展开完成，可以执行
 * - `failed`: 展开失败，需要重新展开
 */
export type TaskPhase = 'init' | 'expanding' | 'ready' | 'failed';

/**
 * 用户意图  
 * - `abort`: 取消（粘性，直到 restart）
 * - `pause`: 暂停（直到 unpause/restart）
 */
export type TaskIntent = 'none' | 'abort' | 'pause';

/**
 * 错误分类  
 * 仅用于展示与重试决策；`message` 保留面向用户的简短原因
 */
export interface TaskError {
    kind: 'network' | 'timeout' | 'http' | 'rate-limit' | 'auth' | 'not-found'
        | 'fs' | 'quota' | 'permission' | 'unsupported' | 'aborted' | 'unknown';
    retryable: boolean;
    httpStatus?: number;
    retryAfterMs?: number;
    message: string;
    /** 原始错误，仅日志/调试用 */
    cause?: unknown;
    at: number;
}

/**
 * 任务运行时状态（唯一可写的元数据）  
 * `progress` 不放在这里：叶子可写、容器派生，避免把视图类型和运行时状态混在一起
 */
export interface TaskRuntimeState {
    name: Nullable<string>;

    /**
     * 该任务当前使用的下载器（引擎）标识  
     * 任务树创建时钉住，只有“用当前下载器重新下载”才会改变；放在响应式状态里让徽标/菜单跟着更新
     */
    engine: string;

    /** 容器 expand 生命周期；叶子恒为 'ready' */
    phase: TaskPhase;

    /** 是否已经进入过 run；用于区分“展开完成但未开始”和“0 文件已完成” */
    started: boolean;

    /** 用户意图；abort 粘性到 restart，pause 到 unpause/restart */
    intent: TaskIntent;

    /** 已经开始的尝试次数（从 0 开始，每次执行前 +1） */
    attempt: number;

    /** 本次运行的最大重试次数快照：-1 无限，0 不自动重试 */
    maxRetries: number;

    /** 本任务自身错误（容器=expand，叶子=传输）；子任务错误用 firstError 派生 */
    error: TaskError | null;

    /** 下一次自动重试的计划时间；null 表示无计划 */
    retryAt: number | null;

    /** 正在执行一次尝试或等待退避 */
    retrying: boolean;

    /** 被 remove；所有循环在下一个检查点退出 */
    disposed: boolean;

    /** 策略层丢弃的候选（仅保留名称/角色/原因，不含文件数据） */
    dropped: DroppedFile[];

    /**
     * 下载结束后的收尾工作进度（例如把文件打包成一个压缩包）  
     * 语义由下载器决定，框架只负责呈现：非空时容器状态为 `'finalizing'`，进度按这里给出的字节数显示
     */
    finalizing: { label: string; total: number; finished: number } | null;

    /**
     * 本任务是否把产物**作为单个文件交付**（目前只有浏览器内置下载器的「下载为 zip」会设置它）  
     * 只影响任务行提示与改绑判定，不参与状态派生
     */
    bundled: boolean;

    /**
     * 本任务的下载选项（如「只下载图片」的扩展名集合）；`null` = 未筛选  
     * 创建任务时钉住，改绑/重试后不变，供任务行展示
     */
    downloadOptions: DownloadOptions | null;
}

/** 候选被丢弃的原因 */
export type DropReason =
    /**
     * 用户没要  
     * 也包括“引擎不支持该项功能”的情况：此时设置页已把该选项禁用并显示为“不下载”，
     * 用户看到的就是“不会有这个文件”，因此不当作能力问题上报
     */
    | 'preference'
    /** 引擎不支持该写入通道，且没有偏好解释得了（如某引擎不支持 `download`） */
    | 'engine-capability'
    /** 候选没有可下载版本（适配器给出了候选但一个版本都不可用） */
    | 'variant-unavailable';

/**
 * 策略层丢弃的候选  
 * 只保留展示所需信息，避免把文件内容塞进运行时状态
 */
export interface DroppedFile {
    name: string;
    role?: FileRole;
    reason: DropReason;
}

/**
 * 文件名模板元数据  
 * 键为模板变量名（如`Title`、`Creator`），值为对应数据  
 * 由 site adapter 在展开资源时填充，模板引擎按"就近优先"合并祖先链
 */
export type ResourceMeta = Record<string, string | number | null>;

/**
 * 文件在下载请求中的角色  
 * 由站点适配器标注（它才知道“这是什么”），策略层据此应用用户偏好
 */
export type FileRole = 'attachment' | 'cover' | 'content';

/**
 * 资源内的文件（叶子内容）  
 * - `download`: 需要网络请求下载的文件（附件、封面图等）
 * - `save`: 无需网络请求、直接保存内存/页面中提取数据的文件（文字内容、页面快照等）
 *
 * 这是**最终产物**：由策略层从候选里选定一个版本后产出，站点适配器不直接构造它
 */
export type FileSpec =
    | {
        kind: 'download';
        name: string;
        /** 服务器上的原始路径（用于文件命名等） */
        path: string;
        /** 完整下载地址（由 site adapter 的 assets 生成） */
        url: string;
        size?: number;
        checksum?: string;
    }
    | {
        kind: 'save';
        name: string;
        path: string;
        data: string | Blob | File | FileSystemFileHandle;
    };

/**
 * 候选文件的可选版本标识  
 * 站点适配器只负责声明“有哪些版本”，挑哪个由策略层按用户偏好决定
 * - `default`: 唯一版本（普通附件、视频、压缩包等没有偏好可选项的文件）
 * - `txt` / `html`: 文字内容的两种格式
 * - `thumbnail` / `original`: 图片的缩略图与原图
 */
export type FileVariantId = 'default' | 'txt' | 'html' | 'thumbnail' | 'original';

/**
 * 候选文件的一个版本  
 * 版本的文件名与内容分开：`name` 立即可读（供丢弃提示等展示用途），`create()` 只在被选中时才构造，
 * 避免为用户没选的版本付出代价（如文字内容的 txt 转换需要一次 DOM 解析）
 */
export interface FileVariant {
    id: FileVariantId;
    /** 该版本的文件名（同一候选的不同版本可能不同名，如`content.txt`/`content.html`） */
    name: string;
    /** 构造该版本的完整文件规格（策略层只会调用被选中版本的`create`） */
    create(): FileSpec;
}

/**
 * 站点适配器产出的候选文件  
 * 只描述“有什么”，不代替用户决定“要哪个版本”；策略层选定一个版本后才变成{@link FileSpec}
 */
export interface FileCandidate {
    /** 文件角色（策略层据此解释用户偏好） */
    role?: FileRole;
    /**
     * 写入通道：`download`需要网络请求、`save`直接写内存数据  
     * 同一候选的各版本不会改变通道（txt/html 都是`save`、缩略图/原图都是`download`），
     * 因此能力判定不需要构造版本
     */
    kind: FileSpec['kind'];
    /** 可用版本；至少一个，顺序仅作兜底（策略层优先按偏好挑选） */
    variants: FileVariant[];
}

/**
 * 可下载资源（任意可嵌套的可下载单元）  
 * 站点无关的领域模型：site adapter 负责把站点数据展开成资源树，下载器只消费此模型
 */
export interface Resource {
    /**
     * 资源ID（站点内唯一即可）
     */
    id: string;

    /**
     * 语义类型  
     * 由 site adapter 定义（如`post`、`posts`、`creator`、`server`、`channel`），驱动图标/文案展示
     */
    type: string;

    /**
     * 资源的人类可读名称  
     * 展开前可能为`null`
     */
    name: Nullable<string>;

    /**
     * 文件名模板元数据  
     * 由 site adapter 的展开逻辑填充
     */
    meta: ResourceMeta;

    /**
     * 本层包含的文件候选（叶子内容）  
     * 策略层按用户偏好与引擎能力从中选定最终文件列表
     */
    files?: FileCandidate[];

    /**
     * 嵌套的子资源（递归）
     */
    children?: Resource[];

    /**
     * 资源内容是否完整可用  
     * `false` 表示仅预览（如部分存档站尚未导入完成的帖子），文件列表可能为空或仅为缩略图
     */
    available?: boolean;

    /**
     * 站点内部定位信息（如API参数）  
     * 仅由产生该资源的 site adapter 的`expand`理解，其他模块不得访问
     */
    source?: unknown;
}

/**
 * 叶子任务的目标文件  
 * 由资源任务在展开后根据`FileSpec`与文件名模板生成
 */
export interface DownloadTarget {
    kind: 'download' | 'save';
    /**
     * 最终保存路径（文件名模板结果）
     */
    path: string;
    /**
     * 下载地址（`kind === 'download'`时必填）
     */
    url?: string;
    /**
     * 内存数据（`kind === 'save'`时必填）
     */
    data?: string | Blob | File | FileSystemFileHandle;
}

/**
 * 影响“要哪些文件”的用户偏好  
 * 只由策略层消费：适配器不读偏好，也不按偏好决定产出（只声明候选与版本）
 */
export interface DownloadPreferences {
    textContent: 'none' | 'txt' | 'html';
    noCoverFile: boolean;
    downloadOriginalImage: boolean;
}

/**
 * 文件类别（按扩展名归并）  
 * 用于「下载选项」里的类型快捷多选；本身不决定要下载什么（最终筛选按扩展名集合进行）
 */
export type FileCategory = 'image' | 'video' | 'audio' | 'archive' | 'text' | 'other';

/**
 * 「下载选项」面板预览用的文件（只需要可读名称）  
 * 由站点适配器根据本次下载的数据生成，只用于按类型统计“预计下载多少文件”
 */
export interface FilePreviewItem {
    /** 文件名（应带扩展名） */
    name: string;
    /** 文件角色（可选，仅展示用） */
    role?: FileRole;
}

/**
 * 一次下载的选项（「下载选项」弹窗的产物，只作用于本次下载）  
 * 目前只有文件类型筛选；后续的下载前选项也放这里
 */
export interface DownloadOptions {
    /**
     * 只下载这些扩展名的文件（小写、不含点）；`null` 表示不限  
     * 这是本次下载的快照，不随设置或存储变化
     */
    extensions: readonly string[] | null;
}

/**
 * 「自定义下载」上次选项的记忆（目前只含文件类型筛选）  
 * 整类选中的按类别记（下次同类别新增的扩展名也能沿用），零散勾选的按扩展名记；  
 * 后续新增的自定义下载选项也可以放进这个对象（对应存储键 `downloader.lastDownloadOptions`）
 */
export interface RememberedDownloadOptions {
    categories: FileCategory[];
    extensions: string[];
}

/**
 * 展开函数  
 * 由 site adapter 提供：将stub资源（只有`source`）展开为实体（填充`name`/`meta`/`files`/`children`）  
 * 适配器只产出候选（`FileCandidate`）；是否下载、用哪个版本由策略层决定
 * @param resource 待展开的资源
 * @param signal 被 abort 时应尽快放弃本次请求（一键重试的取消会用到）
 */
export type ExpandFn = (
    resource: Resource,
    signal?: AbortSignal,
) => Promise<void>;

/**
 * 任务树的公共视图  
 * 执行层（资源任务/文件任务）与GUI层共同依赖的结构类型
 */
interface TaskBase {
    /**
     * 全局唯一任务ID
     */
    id: string;

    /**
     * 该任务固定使用的下载器（引擎）标识  
     * 任务树创建时钉住，此后不随设置切换而改变
     */
    engine: string;

    /**
     * 任务的人类可读名称  
     * 当数据未加载完成时为`null`
     */
    name: Nullable<string>;

    /**
     * 任务进度（只读视图；叶子可写，容器派生）
     */
    progress: Readonly<Progress>;

    /**
     * 任务运行时状态（唯一可写元数据）
     */
    state: TaskRuntimeState;

    /**
     * 当前状态（`progress.status` 的便捷读取）
     */
    status: Status;

    /**
     * 当任务初始化完毕时resolve的promise
     */
    init: Promise<void>;

    /**
     * 父级任务
     */
    parent: Nullable<TaskLike>;

    /**
     * 子任务列表
     */
    subTasks: TaskLike[];

    /**
     * 开始执行任务  
     * 返回一个任务完成时resolve的Promise
     */
    run: () => PromiseOrRaw<unknown>;

    /**
     * 暂停任务  
     * 不支持的provider应抛出{@link FeatureNotSupportedError}
     */
    pause: () => PromiseOrRaw<unknown>;

    /**
     * 取消暂停任务
     */
    unpause: () => PromiseOrRaw<unknown>;

    /**
     * 终止任务
     * @param deleteFiles 是否删除该任务已下载的文件
     */
    abort: (deleteFiles?: boolean) => PromiseOrRaw<unknown>;

    /**
     * 重试任务失败部分
     */
    retry: () => PromiseOrRaw<unknown>;

    /**
     * 中断当前正在进行的尝试（不改变任务状态，供一键重试的取消使用）
     * @returns 是否真的打断了在途操作
     */
    interrupt: () => boolean;

    /**
     * 只执行一次重试尝试（供一键重试统计结果）
     * @param onlyRetryable 是否跳过不可重试项
     * @param oneShot 一次性模式：失败即停，不再按自动重试设置续命
     */
    retryOnce: (onlyRetryable?: boolean, oneShot?: boolean) => Promise<void>;

    /**
     * 重置整棵子树并从头执行
     * @param deleteFiles 是否删除已下载的文件
     */
    restart: (deleteFiles?: boolean) => Promise<void>;

    /**
     * 重置到可执行状态（不负责 abort/重新展开）
     */
    reset: () => void;
}

/**
 * 任务：递归容器（持有资源，展开并执行子任务树）或叶子（下载/保存单个文件）
 */
export type TaskLike =
    | (TaskBase & {
        type: 'resource';
        /**
         * 该任务对应的资源
         */
        resource: Resource;
    })
    | (TaskBase & {
        type: 'file';
        /**
         * 目标文件
         */
        target: DownloadTarget;
    });

/**
 * 任务结构类型（与{@link TaskLike}的`type`字段一致）
 */
export type TaskType = TaskLike['type'];

