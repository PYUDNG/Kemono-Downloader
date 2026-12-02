import { GM_xmlhttpRequest, GmXmlhttpRequestOption, GmResponseTypeMap, GM_download, GmDownloadOptions } from "$";
import { TransportError } from '../types/errors.js';

/**
 * GM 请求的响应信息（保留 status/headers，供错误分类与兜底判断使用）
 */
export interface ResponseInfo<T> {
    response: T;
    status: number;
    responseHeaders: string;
}

/**
 * requestInfo 的扩展参数  
 * `inactivityTimeoutMs` 是“多久没有 onprogress/onload 就认为连接卡死”，
 * 与 GM 的 `timeout`（总时长）不同，适合大文件。
 */
export type RequestInfoOptions<R extends keyof GmResponseTypeMap, C = undefined> =
    GmXmlhttpRequestOption<R, C> & { inactivityTimeoutMs?: number };

/**
 * 以Promise或async/await语法调用的GM_xmlhttpRequest，并保留响应状态
 * @param options {@link GM_xmlhttpRequest}的options参数
 * @param signal 一个{@link AbortSignal}，当被abort时abort请求
 */
export function requestInfo<
    R extends keyof GmResponseTypeMap,
    C = undefined
>(
    options: RequestInfoOptions<R, C>,
    signal?: AbortSignal
): Promise<ResponseInfo<GmResponseTypeMap[R]>> {
    const { promise, reject, resolve } = Promise.withResolvers<ResponseInfo<GmResponseTypeMap[R]>>();

    let abortRequest: (() => void) | null = null;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let settled = false;

    const clearIdle = () => {
        if (idleTimer !== null) {
            clearTimeout(idleTimer);
            idleTimer = null;
        }
    };

    const fail = (error: TransportError) => {
        if (settled) return;
        settled = true;
        clearIdle();
        reject(error);
    };

    const armIdle = () => {
        if (!options.inactivityTimeoutMs) return;
        clearIdle();
        idleTimer = setTimeout(() => {
            fail(new TransportError('timeout', 'GM_xmlhttpRequest idle timeout'));
            abortRequest?.();
        }, options.inactivityTimeoutMs);
    };

    const request = GM_xmlhttpRequest({
        ...options,
        // 默认 30s 总超时：API 请求不应无限等待；大文件请传 timeout: 0 + inactivityTimeoutMs
        timeout: options.timeout ?? 30_000,
        onprogress(e) {
            armIdle();
            options.onprogress?.call(this, e);
        },
        onload(response) {
            if (settled) return;
            settled = true;
            clearIdle();
            resolve({
                response: response.response,
                status: response.status,
                responseHeaders: response.responseHeaders ?? '',
            });
            options.onload?.call(this, response);
        },
        onerror(response) {
            fail(new TransportError('network', 'GM_xmlhttpRequest failed', {
                status: response?.status,
                cause: response,
            }));
            options.onerror?.call(this, response);
        },
        onabort() {
            fail(new TransportError('aborted', 'GM_xmlhttpRequest aborted'));
            options.onabort?.();
        },
        ontimeout() {
            fail(new TransportError('timeout', 'GM_xmlhttpRequest timeout'));
            options.ontimeout?.();
        },
    });

    abortRequest = request.abort;
    signal?.addEventListener('abort', () => request.abort());
    armIdle();

    return promise;
}

/**
 * 以Promise或async/await语法调用的GM_xmlhttpRequest
 * @param options {@link GM_xmlhttpRequest}的options参数
 * @param signal 一个{@link AbortSignal}，当被abort时abort请求
 * @returns Promise形式的返回值
 */
export async function request<
    R extends keyof GmResponseTypeMap,
    C = undefined
>(
    options: GmXmlhttpRequestOption<R, C>,
    signal?: AbortSignal
): Promise<GmResponseTypeMap[R]> {
    return (await requestInfo(options, signal)).response;
}

/**
 * 用于获取json响应的、以Promise或async/await语法调用的GM_xmlhttpRequest
 * @param options {@link GM_xmlhttpRequest}的options参数
 * @param signal 一个{@link AbortSignal}，当被abort时abort请求
 * @returns Promise<any>形式的返回值
 */
export async function requestJson<
    C = undefined
>(
    options: GmXmlhttpRequestOption<'text', C>,
    signal?: AbortSignal
): Promise<any> {
    const responseText = await request(options, signal);
    const json = JSON.parse(responseText);
    return json;
}

/**
 * 同 {@link requestJson}，但保留 HTTP status  
 * 供 API 层区分“业务错误响应”和“HTTP 错误”
 */
export async function requestJsonWithStatus<
    C = undefined
>(
    options: GmXmlhttpRequestOption<'text', C>,
    signal?: AbortSignal
): Promise<{ data: any; status: number; responseHeaders: string }> {
    const info = await requestInfo(options, signal);
    return {
        data: JSON.parse(info.response),
        status: info.status,
        responseHeaders: info.responseHeaders,
    };
}

/**
 * 用于获取Document响应的、以Promise或async/await语法调用的GM_xmlhttpRequest
 * @param options {@link GM_xmlhttpRequest}的options参数
 * @param type 解析文档的类型
 * @param signal 一个{@link AbortSignal}，当被abort时abort请求
 */
export async function requestDocument<
    C = undefined
>(
    options: GmXmlhttpRequestOption<'text', C>,
    type: DOMParserSupportedType = 'text/html',
    signal?: AbortSignal
): Promise<Document> {
    const responseText = await request(options, signal);
    const parser = new DOMParser();
    const doc = parser.parseFromString(responseText, type);
    return doc;
}

/**
 * 用于获取Blob响应的、以Promise或async/await语法调用的GM_xmlhttpRequest
 * @param options {@link GM_xmlhttpRequest}的options参数
 * @param signal 一个{@link AbortSignal}，当被abort时abort请求
 * @returns Promise<Blob>形式的返回值
 */
export async function requestBlob<
    C = undefined
>(
    options: GmXmlhttpRequestOption<'blob', C>,
    signal?: AbortSignal
): Promise<Blob> {
    options.responseType = 'blob';
    const blob = await request(options, signal);
    return blob;
}

/**
 * 用于获取ArrayBuffer响应的、以Promise或async/await语法调用的GM_xmlhttpRequest
 * @param options {@link GM_xmlhttpRequest}的options参数
 * @param signal 一个{@link AbortSignal}，当被abort时abort请求
 * @returns Promise<ArrayBuffer>形式的返回值
 */
export async function requestBuffer<
    C = undefined
>(
    options: GmXmlhttpRequestOption<'arraybuffer', C>,
    signal?: AbortSignal
): Promise<ArrayBuffer> {
    options.responseType = 'arraybuffer';
    const blob = await request(options, signal);
    return blob;
}

/**
 * 同 {@link requestBuffer}，但保留 HTTP status
 */
export async function requestBufferInfo<
    C = undefined
>(
    options: RequestInfoOptions<'arraybuffer', C>,
    signal?: AbortSignal
): Promise<ResponseInfo<ArrayBuffer>> {
    options.responseType = 'arraybuffer';
    return requestInfo(options, signal);
}

/**
 * 使用{@link GM_download}下载文件，并返回一个在onload时resolve的Promise
 * @param options {@link GM_download}选项
 * @param signal 一个{@link AbortSignal}，当被abort时abort下载任务
 */
export async function download(
    options: GmDownloadOptions & { inactivityTimeoutMs?: number },
    signal?: AbortSignal,
) {
    const { promise, reject, resolve } = Promise.withResolvers<void>();
    let abortDownload: (() => void) | null = null;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let settled = false;

    const clearIdle = () => {
        if (idleTimer !== null) {
            clearTimeout(idleTimer);
            idleTimer = null;
        }
    };
    const fail = (error: TransportError) => {
        if (settled) return;
        settled = true;
        clearIdle();
        reject(error);
    };
    const resetIdle = () => {
        if (!options.inactivityTimeoutMs) return;
        clearIdle();
        idleTimer = setTimeout(() => {
            fail(new TransportError('timeout', 'download idle timeout'));
            abortDownload?.();
        }, options.inactivityTimeoutMs);
    };

    const handle = GM_download({
        ...options,
        onload(...args: any[]) {
            if (settled) return;
            settled = true;
            clearIdle();
            // 实际上Tampermonkey提供了一个参数包含响应信息，但是vite-plugin-monkey的类型认为没有，因此通过参数访问
            // Violentmonkey也提供了一个参数，但仅有loaded/mode/total信息，因此不能完全依赖参数
            const status = args[0]?.status ?? null;
            if (typeof status === 'number' && status >= 400) {
                reject(new TransportError('http', `HTTP ${status}`, { status }));
            } else {
                resolve();
            }
            options.onload?.call(this);
        },
        onprogress(e) {
            resetIdle();
            options.onprogress?.call(this, e);
        },
        onerror(err: any) {
            if (settled) return;
            settled = true;
            clearIdle();
            const code: string | undefined = err?.error;
            const kind = code === 'not_permitted' || code === 'not_enabled' ?
                'permission' :
                code === 'not_supported' ? 'unsupported' : 'network';
            reject(new TransportError(kind, err?.details || code || 'download failed', {
                cause: err,
            }));
            options.onerror?.call(this, err);
        },
        onabort(e: any) {
            fail(new TransportError('aborted', 'download aborted'));
            // @ts-expect-error `onabort` 不在类型中但实际存在
            options.onabort?.call(this, e);
        },
        ontimeout() {
            fail(new TransportError('timeout', 'download timeout'));
            options.ontimeout?.();
        }
    } as GmDownloadOptions);

    abortDownload = handle.abort;
    resetIdle();
    signal?.addEventListener('abort', () => handle.abort());
    // signal在监听器注册前就已abort时，监听器不会触发，需手动abort
    signal?.aborted && handle.abort();
    return promise;
}
