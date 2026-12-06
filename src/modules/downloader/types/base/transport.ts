import type { EngineCapability } from './capabilities.js';
import type { TaskRecovery } from './recovery.js';
import type { BaseFileTask } from './task.js';
import type { TaskError } from '../model.js';

/**
 * 一次任务尝试的运行时上下文  
 * 生命周期跟任务一致：同一个任务的重试会复用同一个 ctx，传输实现自行在其中保存句柄
 */
export interface AttemptContext {
    /** 当前尝试的中断控制器；下次尝试前若已 abort，由实现负责重建 */
    controller: AbortController;
    /** 取消任务时是否删除已下载的文件（供 FSA 在写入流程尾部读取） */
    deleteFiles: boolean;
    /** 传输实现自用的运行时句柄（如 aria2 的 gid/事件器） */
    handle?: unknown;
}

/**
 * 下载传输器  
 * 只负责“怎么把一个文件做掉”，不持有任务归属；由 {@link FileTask} 按任务钉住的 engine 选择
 */
export interface Transport {
    /** 引擎标识（与 provider 设置项同值） */
    readonly id: string;

    /** 该引擎支持的能力（决定候选是否可下载、设置项是否可用） */
    readonly capabilities: readonly EngineCapability[];

    /**
     * 执行一次传输；失败必须 throw，由 {@link BaseFileTask.runLoop} 统一分类/落态  
     * 中断信号从 `ctx.controller.signal` 取（传输实现可在上次中断后重建控制器）
     */
    run(task: BaseFileTask, ctx: AttemptContext): Promise<void>;

    /**
     * 终止底层传输；不应该改动任务状态
     * @param deleteFiles 是否删除已下载文件
     * @param wasSettled 调用 abort 前是否已经是终态（complete/error）
     */
    abort(
        task: BaseFileTask,
        ctx: AttemptContext,
        deleteFiles: boolean,
        wasSettled: boolean,
    ): Promise<void>;

    /**
     * 中断当前尝试（一键重试的取消），不改变任务状态
     * @returns 是否真的打断了在途操作
     */
    interrupt?(task: BaseFileTask, ctx: AttemptContext): boolean;

    /** 暂停（仅支持的引擎实现） */
    pause?(task: BaseFileTask, ctx: AttemptContext): Promise<unknown>;

    /** 继续（仅支持的引擎实现） */
    unpause?(task: BaseFileTask, ctx: AttemptContext): Promise<unknown>;

    /**
     * 某次失败后，若环境可以由用户就地修复，返回修复动作  
     * GUI 在任务落定为错误时询问本方法，把返回的动作渲染成「修复后重试」的入口；
     * 返回 `null` 表示这个错误不需要/无法由用户修复
     */
    recover?(task: BaseFileTask, error: TaskError): TaskRecovery | null;
}
