import type { Ref } from 'vue';
import { globalStorage, makeStorageRef } from '@/storage.js';
import { transports } from './providers/transports.js';
import type { ProviderType } from './types/base/provider.js';
import type { Transport } from './types/base/transport.js';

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
