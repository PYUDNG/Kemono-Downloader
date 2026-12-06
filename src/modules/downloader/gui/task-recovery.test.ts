import { beforeEach, describe, expect, it } from 'vitest';
import {
    closeTaskRecovery,
    markPrompted,
    PROMPT_TTL,
    requestTaskRecovery,
    resetPrompted,
    shouldPrompt,
    taskRecovery,
} from './task-recovery';
import type { TaskRecovery } from '../types/base/recovery';
import type { TaskLike } from '../types/model';

const recovery: TaskRecovery = {
    id: 'fsa.directory',
    label: 'fix',
    title: 'title',
    message: 'message',
    acceptLabel: 'accept',
    async run() {
        return true;
    },
};

const task = { id: 'task-1' } as unknown as TaskLike;

describe('taskRecovery 状态', () => {
    beforeEach(() => {
        closeTaskRecovery();
        resetPrompted();
    });

    it('请求后可见，并带上 host / 引擎 / 错误类别', () => {
        requestTaskRecovery({
            task,
            engine: 'fsa',
            kind: 'permission',
            recovery,
            host: 'detail',
        });

        expect(taskRecovery.visible).toBe(true);
        expect(taskRecovery.host).toBe('detail');
        expect(taskRecovery.prompt?.engine).toBe('fsa');
        expect(taskRecovery.prompt?.kind).toBe('permission');
        expect(taskRecovery.prompt?.recovery.id).toBe('fsa.directory');
    });

    it('关闭后清空，不会残留上一次的请求', () => {
        requestTaskRecovery({ task, engine: 'fsa', kind: 'fs', recovery, host: 'main' });
        closeTaskRecovery();

        expect(taskRecovery.visible).toBe(false);
        expect(taskRecovery.prompt).toBeNull();
    });
});

describe('taskRecovery 提示去重', () => {
    it('同一原因在时间窗内只提示一次，过了时间窗再次提示', () => {
        const now = 1_000_000;

        expect(shouldPrompt('fsa:permission:fsa.directory', now)).toBe(true);

        markPrompted('fsa:permission:fsa.directory', now);
        expect(shouldPrompt('fsa:permission:fsa.directory', now + PROMPT_TTL - 1)).toBe(false);
        expect(shouldPrompt('fsa:permission:fsa.directory', now + PROMPT_TTL)).toBe(true);
    });

    it('不同原因互不影响', () => {
        const now = 1_000_000;
        markPrompted('fsa:permission:fsa.directory', now);

        expect(shouldPrompt('fsa:fs:fsa.directory', now)).toBe(true);
    });

    it('resetPrompted 清空计时：修复成功后再失败应重新提示', () => {
        markPrompted('k');
        expect(shouldPrompt('k')).toBe(false);

        resetPrompted();
        expect(shouldPrompt('k')).toBe(true);
    });
});
