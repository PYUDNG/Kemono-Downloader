import type { Ref } from 'vue';
import { globalStorage, makeStorageRef } from '@/storage.js';
import { transports } from './providers/transports.js';
import type { BaseResourceTask, FileTask } from './types/base/task.js';
import type { ProviderType } from './types/base/provider.js';
import type { Transport } from './types/base/transport.js';
import type { TaskLike } from './types/model.js';

const storage = globalStorage.withKeys('downloader');

/**
 * 当前默认下载器（引擎）  
 * 只影响“新建任务用哪个引擎”与设置项禁用；已有任务各自钉住自己的 engine
 */
export const currentEngine = makeStorageRef('provider', storage) as Ref<ProviderType>;

/**
 * 按引擎取传输器；未知引擎返回 null
 */
export function getTransport(engine: ProviderType): Transport | null {
    return transports[engine] ?? null;
}

/**
 * 把任务改绑到指定引擎并从头下载  
 * - 文件任务：换传输器后重下这一个文件；
 * - 资源任务：整棵子树一起改绑（复用已展开的资源，不重新请求 API），文件按新引擎能力重算后全部重下
 * @param task 目标任务
 * @param engine 目标引擎
 * @returns 是否真的执行了改绑（引擎相同或未知引擎时为 false）
 */
export async function rebindTask(task: TaskLike, engine: ProviderType): Promise<boolean> {
    const transport = getTransport(engine);
    if (!transport || task.engine === transport.id) return false;

    if (task.type === 'file') {
        await (task as FileTask).rebind(transport);
    } else {
        await (task as BaseResourceTask).rebind(transport);
    }
    return true;
}
