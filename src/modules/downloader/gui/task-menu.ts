import { reactive } from 'vue';
import type { TaskLike } from '../types/model.js';

export type TaskMenuHost = 'main' | 'detail';

export interface TaskMenuRequest {
    host: TaskMenuHost;
    task: TaskLike;
    event: Event;
    target: HTMLElement | null;
    removable: boolean;
}

/**
 * 主列表与详情窗共享的“更多菜单”状态  
 * revision 递增用于触发对应 host 的 Menu.toggle
 */
export const taskMenu = reactive({
    host: 'main' as TaskMenuHost,
    task: null as TaskLike | null,
    event: null as Event | null,
    target: null as HTMLElement | null,
    removable: false,
    revision: 0,
});

export function openTaskMenu(request: TaskMenuRequest): void {
    taskMenu.host = request.host;
    taskMenu.task = request.task;
    taskMenu.event = request.event;
    taskMenu.target = request.target;
    taskMenu.removable = request.removable;
    taskMenu.revision++;
}

export function closeTaskMenu(): void {
    taskMenu.task = null;
    taskMenu.event = null;
    taskMenu.target = null;
}
