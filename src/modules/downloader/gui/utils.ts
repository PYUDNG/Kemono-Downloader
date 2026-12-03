import type { InjectionKey } from "vue";
import type { BaseDownloadProvider } from "../types/base/provider";
import type { TaskLike } from "../types/model.js";

export const providerInjectionKey = Symbol('provider injection key') as InjectionKey<BaseDownloadProvider>;

/**
 * 任务是否可以改绑到指定引擎  
 * 引擎不同即可；资源任务会整棵子树一起改绑，因此不再限制为文件任务
 * @param task 目标任务
 * @param engine 当前默认引擎
 */
export function canRebind(task: TaskLike, engine: string): boolean {
    return task.engine !== engine;
}

/**
 * 是否展示下载器徽标  
 * 根任务恒显示；子任务只在“引擎已经不属于本树”时显示（被单独改绑过的文件），
 * 避免正常子树里每行都重复标注同一个下载器
 * @param task 目标任务
 * @param isSubtask 该行是否为子任务行
 */
export function showsEngineBadge(task: TaskLike, isSubtask: boolean): boolean {
    if (!isSubtask) return true;
    return task.parent !== null && task.engine !== task.parent.engine;
}
