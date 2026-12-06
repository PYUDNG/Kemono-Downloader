import mitt from 'mitt';
import type { BaseFileTask } from './task.js';
import type { TaskError } from '../model.js';

/**
 * 文件任务落定为失败时广播的事件  
 * “落定”指不会再自动重试（`retryable: false`，或自动重试次数已用完）
 */
export interface FileTaskErrorEvent {
    task: BaseFileTask;
    error: TaskError;
}

/**
 * 下载器核心事件总线  
 * 只放“UI 需要但任务模型不该自己处理”的事件；目前只有文件任务失败
 */
export const taskEvents = mitt<{
    error: FileTaskErrorEvent;
}>();
