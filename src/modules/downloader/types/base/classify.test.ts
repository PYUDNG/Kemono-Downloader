import { describe, expect, it } from 'vitest';
import { TransportError } from '@/utils/types/errors.js';
import { classifyError } from './classify.js';

describe('classifyError', () => {
    it('404 不可重试，500 可重试', () => {
        const notFound = classifyError(new TransportError('http', 'not found', { status: 404 }));
        const server = classifyError(new TransportError('http', 'server error', { status: 500 }));
        expect(notFound).toMatchObject({ kind: 'not-found', retryable: false, httpStatus: 404 });
        expect(server).toMatchObject({ kind: 'http', retryable: true, httpStatus: 500 });
    });

    it('401/403 归类为 auth 且不可重试', () => {
        for (const status of [401, 403]) {
            expect(classifyError(new TransportError('http', 'auth', { status })))
                .toMatchObject({ kind: 'auth', retryable: false });
        }
    });

    it('429 读取 Retry-After', () => {
        const error = classifyError(new TransportError('http', 'rate limited', {
            status: 429,
            retryAfterMs: 5000,
        }));
        expect(error).toMatchObject({ kind: 'rate-limit', retryable: true, retryAfterMs: 5000 });
    });

    it('permission / aborted 不可重试', () => {
        expect(classifyError(new TransportError('permission', 'denied')))
            .toMatchObject({ kind: 'permission', retryable: false });
        expect(classifyError(new TransportError('aborted', 'aborted')))
            .toMatchObject({ kind: 'aborted', retryable: false });
    });

    it('TypeError 归类为 network 且可重试', () => {
        expect(classifyError(new TypeError('fetch failed')))
            .toMatchObject({ kind: 'network', retryable: true });
    });
});
