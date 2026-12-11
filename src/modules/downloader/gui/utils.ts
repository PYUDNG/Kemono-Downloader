import type { InjectionKey } from "vue";
import type { BaseDownloadProvider } from "../types/base/provider";
import type { TaskLike } from "../types/model.js";
import { isBundledDelivery } from "../types/base/state.js";

export const providerInjectionKey = Symbol('provider injection key') as InjectionKey<BaseDownloadProvider>;

/**
 * 任务是否可以改绑到指定引擎  
 * 引擎不同即可；资源任务会整棵子树一起改绑，因此不再限制为文件任务  
 * zip 交付的任务只允许**整棵树**改绑（换下载器会放弃打包、改为逐个下载，确认框已提示进度会丢失）；
 * 子任务单独改绑会让压缩包悄悄缺文件，所以子任务不提供入口
 * @param task 目标任务
 * @param engine 当前默认引擎
 */
export function canRebind(task: TaskLike, engine: string): boolean {
    if (isBundledDelivery(task) && task.parent !== null) return false;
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

