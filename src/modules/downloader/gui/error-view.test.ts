import { describe, expect, it } from 'vitest';
import type { Status, TaskError, TaskLike } from '../types/model.js';
import { summarizeTaskErrors } from './error-view.js';

function makeError(
    kind: TaskError['kind'],
    message: string = kind,
    retryable: boolean = true,
): TaskError {
    return { kind, retryable, message, at: 0 };
}

function makeLeaf(status: Status, error: TaskError | null = null): TaskLike {
    return {
        type: 'file',
        state: { error },
        progress: { status, total: -1, finished: -1 },
        subTasks: [],
    } as unknown as TaskLike;
}

function makeContainer(options: {
    status?: Status;
    error?: TaskError | null;
    children?: TaskLike[];
} = {}): TaskLike {
    return {
        type: 'resource',
        state: { error: options.error ?? null },
        progress: {
            status: options.status ?? 'queue',
            total: options.children?.length ?? -1,
            finished: -1,
        },
        subTasks: options.children ?? [],
    } as unknown as TaskLike;
}

describe('summarizeTaskErrors', () => {
    it('文件任务只把自己的传输错误算作 self', () => {
        const error = makeError('timeout', 'request timeout');
        const summary = summarizeTaskErrors(makeLeaf('error', error));

        expect(summary.self).toBe(error);
        expect(summary.totalFiles).toBe(1);
        expect(summary.failedFiles).toBe(1);
        expect(summary.succeededFiles).toBe(0);
        expect(summary.failedResources).toBe(0);
        expect(summary.groups).toEqual([{ kind: 'timeout', count: 1, sample: error }]);
    });

    it('父容器统计成功/失败/取消的叶子，而不是把子错误当成自己的 self', () => {
        const timeout = makeError('timeout', 'request timeout');
        const summary = summarizeTaskErrors(makeContainer({
            children: [
                makeLeaf('complete'),
                makeLeaf('error', timeout),
                makeLeaf('aborted'),
            ],
        }));

        expect(summary.self).toBeNull();
        expect(summary.totalFiles).toBe(3);
        expect(summary.succeededFiles).toBe(1);
        expect(summary.failedFiles).toBe(1);
        expect(summary.abortedFiles).toBe(1);
        expect(summary.failedResources).toBe(0);
        expect(summary.groups.map(group => group.kind)).toEqual(['timeout']);
    });

    it('子资源展开失败单独计数，不混进文件失败数', () => {
        const expandError = makeError('timeout', 'api timeout');
        const child = makeContainer({
            status: 'error',
            error: expandError,
        });
        const summary = summarizeTaskErrors(makeContainer({
            children: [child, makeLeaf('complete')],
        }));

        expect(summary.self).toBeNull();
        expect(summary.totalFiles).toBe(1);
        expect(summary.succeededFiles).toBe(1);
        expect(summary.failedFiles).toBe(0);
        expect(summary.failedResources).toBe(1);
        expect(summary.groups).toEqual([{ kind: 'timeout', count: 1, sample: expandError }]);

        // 失败资源自己的行仍然展示自己的展开错误
        expect(summarizeTaskErrors(child).self).toBe(expandError);
    });

    it('多个子任务的不同错误按类别聚合，并按次数降序', () => {
        const summary = summarizeTaskErrors(makeContainer({
            children: [
                makeLeaf('error', makeError('network', 'failed to fetch')),
                makeLeaf('error', makeError('http', 'HTTP 404', false)),
                makeLeaf('error', makeError('network', 'connection reset')),
                makeLeaf('error', makeError('timeout', 'request timeout')),
            ],
        }));

        expect(summary.totalFiles).toBe(4);
        expect(summary.failedFiles).toBe(4);
        expect(summary.groups.map(group => [group.kind, group.count])).toEqual([
            ['network', 2],
            ['http', 1],
            ['timeout', 1],
        ]);
        expect(summary.groups[0]!.sample.message).toBe('failed to fetch');
    });

    it('取消后保留的旧错误不再计入当前摘要', () => {
        const error = makeError('timeout', 'request timeout');
        const summary = summarizeTaskErrors(makeLeaf('aborted', error));

        expect(summary.self).toBeNull();
        expect(summary.failedFiles).toBe(0);
        expect(summary.abortedFiles).toBe(1);
        expect(summary.groups).toEqual([]);
    });

    it('根容器自身的展开失败保留在 self，不被子任务统计覆盖', () => {
        const expandError = makeError('auth', 'HTTP 403', false);
        const summary = summarizeTaskErrors(makeContainer({
            status: 'error',
            error: expandError,
        }));

        expect(summary.self).toBe(expandError);
        expect(summary.failedFiles).toBe(0);
        expect(summary.failedResources).toBe(0);
        expect(summary.groups).toEqual([]);
    });
});
