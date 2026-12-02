/**
 * 传输层错误  
 * 供网络/API/provider 抛出，由 downloader 的 classifyError 统一收敛成 TaskError
 */
export type TransportErrorKind =
    | 'http' | 'network' | 'timeout' | 'rate-limit' | 'auth' | 'not-found'
    | 'fs' | 'quota' | 'permission' | 'unsupported' | 'aborted' | 'unknown';

export interface TransportErrorOptions {
    status?: number;
    retryAfterMs?: number;
    /** 显式覆盖默认重试判定（例如 API 业务错误返回 200 但不可重试） */
    retryable?: boolean;
    cause?: unknown;
}

export class TransportError extends Error {
    public readonly kind: TransportErrorKind;
    public readonly options: TransportErrorOptions;

    constructor(kind: TransportErrorKind, message?: string, options: TransportErrorOptions = {}) {
        super(message ?? kind);
        this.name = 'TransportError';
        this.kind = kind;
        this.options = options;
    }

    get status(): number | undefined {
        return this.options.status;
    }

    get retryAfterMs(): number | undefined {
        return this.options.retryAfterMs;
    }
}
