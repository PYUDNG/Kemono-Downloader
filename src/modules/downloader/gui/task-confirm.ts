import { reactive } from 'vue';
import type { TaskLike } from '../types/model.js';

export type TaskConfirmAction = 'abort' | 'remove' | 'restart' | 'rebind';
export type TaskConfirmHost = 'main' | 'detail';

export interface TaskConfirmRequest {
    action: TaskConfirmAction;
    task: TaskLike;
    host: TaskConfirmHost;
    showDeleteFiles: boolean;
    defaultDeleteFiles: boolean;
    onAccept: (deleteFiles: boolean) => void;
}

/**
 * 全局共用的任务确认状态  
 * 主列表与详情窗是两个 Vue App，用 host 区分，避免两个 Dialog 同时弹出
 */
export const taskConfirm = reactive({
    visible: false,
    host: 'main' as TaskConfirmHost,
    action: 'abort' as TaskConfirmAction,
    task: null as TaskLike | null,
    showDeleteFiles: false,
    deleteFiles: false,
    onAccept: null as ((deleteFiles: boolean) => void) | null,
});

export function requestTaskConfirm(request: TaskConfirmRequest): void {
    taskConfirm.host = request.host;
    taskConfirm.action = request.action;
    taskConfirm.task = request.task;
    taskConfirm.showDeleteFiles = request.showDeleteFiles;
    taskConfirm.deleteFiles = request.defaultDeleteFiles;
    taskConfirm.onAccept = request.onAccept;
    taskConfirm.visible = true;
}

export function acceptTaskConfirm(): void {
    const onAccept = taskConfirm.onAccept;
    const deleteFiles = taskConfirm.deleteFiles;
    closeTaskConfirm();
    onAccept?.(deleteFiles);
}

export function closeTaskConfirm(): void {
    taskConfirm.visible = false;
    taskConfirm.task = null;
    taskConfirm.onAccept = null;
}
