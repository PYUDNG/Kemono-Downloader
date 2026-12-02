import { requestJsonWithStatus, toast } from "@/utils/main.js";
import { TransportError } from "@/utils/types/errors.js";
import { defineModule } from "../types.js";
import type { GmXmlhttpRequestOption } from "$";
import type { APIErrorResponse } from "./types/common.js";
import i18n, { i18nKeys } from "@/i18n/main.js";
import { groupExists, onModuleRegistered, registerGroup, registerItem } from "../settings/main.js";
import { computed } from "vue";
import PrimeTrash from '~icons/prime/trash';
import PrimeHistory from '~icons/prime/history';
import { clearCache, getCache, hasCache, removeCache, saveCache } from "./cache.js";
import { globalStorage, makeStorageRef } from "@/storage.js";

const storage = globalStorage.withKeys('api');
const t = i18n.global.t;
const $api = i18nKeys.$api;
const $settings = $api.$settings;

interface ApiOptions {
    /**
     * 是否从缓存中读取结果（仅支持GET请求）
     * @default true
     */
    cache?: boolean;
}
const defaultOptions: ApiOptions = {
    cache: true,
};

/**
 * 发送api请求到当前站点服务器（站点无关：URL由站点adapter构造）
 * @param request GM_xhr请求参数
 * @param options 缓存等选项
 * @param signal 可中止信号（一键重试取消时中断展开请求）
 * @returns response的Promise
 */
export async function apiRequest<C = undefined>(
    request: GmXmlhttpRequestOption<'text', C>,
    options: ApiOptions = defaultOptions,
    signal?: AbortSignal,
) {
    // 检查是否可以使用缓存；旧版本可能缓存过错误响应，命中错误响应就丢弃并重新请求
    if (options.cache && hasCache(request)) {
        const cached = JSON.parse(await getCache(request)!);
        if (!isErrorResponse(cached)) return cached;
        removeCache(request);
    }

    // 发送请求，并将请求缓存（并发相同请求只执行第一个）
    const promise = requestJsonWithStatus(request, signal);
    const jsonTextPromise = promise.then(result => JSON.stringify(result.data));
    saveCache(request, jsonTextPromise);

    // 带错误处理地取得并处理响应
    let result: { data: any; status: number; responseHeaders: string };
    try {
        result = await promise;
    } catch (err) {
        // 网络错误：清除缓存，并抛出错误
        removeCache(request);
        throw err;
    }

    const response = result.data;

    // API 业务错误（如 `{ error: 'Post not found.' }`）：不缓存，返回给调用方处理
    // （保持既有 isErrorResponse 调用点契约；由站点 adapter 决定如何展示/抛出）
    if (isErrorResponse(response)) {
        removeCache(request);
        // 附加 status，供调用方区分 404/5xx；不改变响应本身的 JSON 形状
        Object.defineProperty(response, apiErrorStatus, {
            value: result.status,
            enumerable: false,
            configurable: true,
        });
        return response;
    }

    // HTTP 错误：不要缓存错误响应
    if (result.status >= 400) {
        removeCache(request);
        throw new TransportError('http', `HTTP ${result.status}`, {
            status: result.status,
            cause: result,
        });
    }

    // 成功响应才写入最终缓存
    saveCache(request, JSON.stringify(response));
    return response;
}

/**
 * 附加在业务错误响应上的 HTTP status（非枚举，避免污染 API 数据）
 */
export const apiErrorStatus = Symbol('apiErrorStatus');

/**
 * 判断API响应是否为错误响应
 */
export function isErrorResponse(data: any): data is APIErrorResponse {
    return Object.hasOwn(data, 'error');
}

// 设置
onModuleRegistered('self', () => {
    // cache组可能被其他模块共用，因此这里先检查确定组不存在再注册
    // 目前缓存还只有API缓存，因此注册、命名等均在API命名空间和作用域下
    groupExists('self', 'cache') || registerGroup('self', {
        id: 'cache',
        name: computed(() => t($settings.$groupCache)),
        index: 2,
    });

    registerItem('self', [{
        id: 'api-cache-expires',
        type: 'number',
        label: computed(() => t($settings.$apiCacheExpires.$label)),
        caption: computed(() => t($settings.$apiCacheExpires.$caption)),
        icon: PrimeHistory,
        props: {
            placeholder: storage.default('cacheExpires').toString(),
        },
        value: makeStorageRef('cacheExpires', storage, true, false),
        group: 'cache',
    }, {
        id: 'clear-api-cache',
        type: 'button',
        label: computed(() => t($settings.$clearApiCache.$label)),
        caption: computed(() => t($settings.$clearApiCache.$caption)),
        icon: PrimeTrash,
        props: {
            onClick() {
                const $clearApiCache = $settings.$clearApiCache;
                const count = clearCache();
                toast({
                    severity: 'success',
                    summary: t($clearApiCache.$cleared.$summary),
                    detail: t($clearApiCache.$cleared.$detail, { count }),
                    life: 3000,
                });
            }
        },
        value: computed(() => t($settings.$clearApiCache.$button)),
        group: 'cache',
    }])
});

// 默认导出模块定义
export default defineModule({
    id: 'api',
    name: t($api.$name),
});
