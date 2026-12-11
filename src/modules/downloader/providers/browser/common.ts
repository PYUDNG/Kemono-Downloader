import { Queue } from "@/utils/main.js";
import { globalStorage, makeStorageRef } from "@/storage.js";
import type { EngineCapability } from "../../types/base/capabilities.js";

/**
 * 浏览器内置下载器的共享定义
 *
 * 普通下载与「打包成 zip」共用同一份能力表与并发队列；放在单独模块里，
 * 避免 `main.ts`（导入 zip）与 `zip.ts`（需要队列/能力/设置）互相循环引用。
 */

const storage = globalStorage.withKeys('downloader');

/** 浏览器内置下载器的能力 */
export const browserCapabilities = ['download', 'save', 'concurrency'] as const satisfies readonly EngineCapability[];

/** 浏览器下载器的全局并发队列（受「最大并行下载数量」控制） */
export const browserQueue = new Queue({
    max: Math.max(1, Number(storage.get('concurrent')) || 1),
    sleep: 0,
});
storage.watch('concurrent', (_key, _oldVal, newVal, _remote) => browserQueue.updateConfig({
    max: Math.max(1, Number(newVal) || 1),
}));

/** 浏览器下载器自己的设置空间 */
export const browserStorage = storage.withKeys('providerSettings').withKeys('browser');

/**
 * 是否把本次下载打包成单个 zip 文件  
 * 只影响之后发起的下载（以及改绑到本下载器时）；任务创建时会读取一次并固定下来
 */
export const zipEnabled = makeStorageRef('zip', browserStorage, true, false);

/**
 * 当前是否开启「下载为 zip 文件」
 */
export function isZipEnabled(): boolean {
    return zipEnabled.value === true;
}

