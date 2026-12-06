import type { Ref } from 'vue';
import { globalStorage, makeStorageRef } from '@/storage.js';
import { transports } from './providers/transports.js';
import { canRebindWith } from './types/base/task.js';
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
export function getTransport(engine: string): Transport | null {
    return transports[engine as ProviderType] ?? null;
}

/**
 * 改绑引擎的结果  
 * - `done`：已换引擎并从头下载
 * - `same-engine`：任务本来就用这个引擎
 * - `unsupported`：目标引擎不支持这个文件的写入通道（如 aria2 无法保存文字内容）
 * - `unknown-engine`：引擎标识不认识
 */
export type RebindOutcome = 'done' | 'same-engine' | 'unsupported' | 'unknown-engine';

/**
 * 把任务改绑到指定引擎并从头下载  
 * - 文件任务：换传输器后重下这一个文件；目标引擎不支持其写入通道时直接拒绝
 * - 资源任务：整棵子树一起改绑（复用已展开的资源，不重新请求 API），文件按新引擎能力重算后全部重下
 * @param task 目标任务
 * @param engine 目标引擎
 */
export async function rebindTask(task: TaskLike, engine: ProviderType): Promise<RebindOutcome> {
    const transport = getTransport(engine);
    if (!transport) return 'unknown-engine';
    if (task.engine === transport.id) return 'same-engine';
    // 文件任务的通道必须能被目标引擎处理；资源任务会按新能力重算文件列表，无需此检查
    if (!canRebindWith(task, transport.capabilities)) return 'unsupported';

    const done = task.type === 'file' ?
        await (task as FileTask).rebind(transport) :
        await (task as BaseResourceTask).rebind(transport);

    return done ? 'done' : 'same-engine';
}
