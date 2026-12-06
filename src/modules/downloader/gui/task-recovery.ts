import { reactive } from 'vue';
import type { TaskRecovery } from '../types/base/recovery.js';
import type { TaskError, TaskLike } from '../types/model.js';

export type TaskRecoveryHost = 'main' | 'detail';

/**
 * 一次“修复后重试”请求  
 * 由任务失败事件或右键菜单发起，弹窗只负责展示与执行
 */
export interface TaskRecoveryPrompt {
    /** 触发本次提示的任务（根任务或文件任务） */
    task: TaskLike;
    /** 出问题的引擎：修复后只重试这个引擎下、同类错误的文件 */
    engine: string;
    /** 出问题的错误类别，用于圈定重试范围 */
    kind: TaskError['kind'];
    /** 传输实现给出的修复动作 */
    recovery: TaskRecovery;
    /** 由哪个 App 展示（主列表 / 详情窗），避免两个弹窗同时出现 */
    host: TaskRecoveryHost;
}

/**
 * 全局共用的修复提示状态  
 * 与 {@link taskConfirm} 一样用 host 区分两个 Vue App
 */
export const taskRecovery = reactive({
    visible: false,
    host: 'main' as TaskRecoveryHost,
    prompt: null as TaskRecoveryPrompt | null,
});

export function requestTaskRecovery(prompt: TaskRecoveryPrompt): void {
    taskRecovery.host = prompt.host;
    taskRecovery.prompt = prompt;
    taskRecovery.visible = true;
}

export function closeTaskRecovery(): void {
    taskRecovery.visible = false;
    taskRecovery.prompt = null;
}

/**
 * 同一原因不要反复打断用户：{@link PROMPT_TTL} 内只自动提示一次  
 * 菜单里的入口不受此限制（那是用户主动点的）
 */
export const PROMPT_TTL = 60_000;

const promptedAt = new Map<string, number>();

/** 这个原因现在是否应该自动提示 */
export function shouldPrompt(key: string, now: number = Date.now()): boolean {
    const at = promptedAt.get(key);
    return at === undefined || now - at >= PROMPT_TTL;
}

/** 记录一次提示，开始计时 */
export function markPrompted(key: string, now: number = Date.now()): void {
    promptedAt.set(key, now);
}

/** 修复成功后清空计时：之后再失败应该重新提示 */
export function resetPrompted(): void {
    promptedAt.clear();
}
