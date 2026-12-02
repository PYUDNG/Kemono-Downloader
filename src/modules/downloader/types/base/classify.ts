import { markRaw } from 'vue';
import { TransportError } from '@/utils/types/errors.js';
import { FeatureNotSupportedError } from './error.js';
import type { TaskError } from '../model.js';

/**
 * 判断一个未知值是否已经是 {@link TaskError}
 */
export function isTaskError(err: unknown): err is TaskError {
    return typeof err === 'object'
        && err !== null
        && typeof (err as TaskError).kind === 'string'
        && typeof (err as TaskError).retryable === 'boolean'
        && typeof (err as TaskError).message === 'string';
}

/**
 * 按 HTTP status 决定错误种类与默认是否可重试
 */
function classifyHttpStatus(status: number | undefined): Pick<TaskError, 'kind' | 'retryable'> {
    if (status === 401 || status === 403) return { kind: 'auth', retryable: false };
    if (status === 404) return { kind: 'not-found', retryable: false };
    if (status === 408) return { kind: 'timeout', retryable: true };
    if (status === 425 || status === 429) return { kind: 'rate-limit', retryable: true };
    if (status !== undefined && status >= 500) return { kind: 'http', retryable: true };
    if (status !== undefined && status >= 400) return { kind: 'http', retryable: false };
    return { kind: 'http', retryable: true };
}

/**
 * 把任意异常收敛成 {@link TaskError}  
 * - 已经是 TaskError：原样返回
 * - `TransportError`：按 kind/status 分类，尊重显式 retryable
 * - DOMException / FeatureNotSupportedError / TypeError：常见映射
 * - 其他：unknown（默认可重试，避免网络抖动直接判死）
 */
export function classifyError(err: unknown): TaskError {
    if (isTaskError(err)) return err;

    if (err instanceof TransportError) {
        const status = err.options.status;
        const base = err.kind === 'http' ?
            classifyHttpStatus(status) :
            {
                kind: err.kind as TaskError['kind'],
                retryable: err.kind === 'network'
                    || err.kind === 'timeout'
                    || err.kind === 'rate-limit'
                    || err.kind === 'unknown',
            };

        return {
            kind: base.kind,
            retryable: err.options.retryable ?? base.retryable,
            httpStatus: status,
            retryAfterMs: err.options.retryAfterMs,
            message: err.message,
            cause: markRaw(err.options.cause ?? err),
            at: Date.now(),
        };
    }

    if (err instanceof FeatureNotSupportedError) {
        return {
            kind: 'unsupported',
            retryable: false,
            message: err.message,
            cause: markRaw(err),
            at: Date.now(),
        };
    }

    if (typeof DOMException !== 'undefined' && err instanceof DOMException) {
        const map: Record<string, Pick<TaskError, 'kind' | 'retryable'>> = {
            AbortError: { kind: 'aborted', retryable: false },
            NotAllowedError: { kind: 'permission', retryable: false },
            SecurityError: { kind: 'permission', retryable: false },
            QuotaExceededError: { kind: 'quota', retryable: false },
            NotFoundError: { kind: 'fs', retryable: false },
            TimeoutError: { kind: 'timeout', retryable: true },
            TypeError: { kind: 'network', retryable: true },
        };
        const mapped = map[err.name];
        if (mapped) {
            return {
                ...mapped,
                message: err.message || err.name,
                cause: markRaw(err),
                at: Date.now(),
            };
        }
    }

    if (err instanceof TypeError) {
        return {
            kind: 'network',
            retryable: true,
            message: err.message,
            cause: markRaw(err),
            at: Date.now(),
        };
    }

    const message = err instanceof Error ?
        err.message :
        typeof err === 'string' ? err : String(err);

    return {
        kind: 'unknown',
        retryable: true,
        message,
        cause: typeof err === 'object' && err !== null ? markRaw(err) : err,
        at: Date.now(),
    };
}
