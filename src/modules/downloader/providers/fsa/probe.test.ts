import { describe, expect, it, vi } from 'vitest';
import { verifyDirectoryWritable } from './probe';

interface FakeOptions {
    createWritableError?: unknown;
    writeError?: unknown;
    closeError?: unknown;
    removeError?: unknown;
}

/**
 * 构造一个只实现探测所需方法的目录句柄
 */
function createDirHandle(options: FakeOptions = {}) {
    const calls: string[] = [];

    const writable = {
        write: vi.fn(async (_chunk?: unknown) => {
            calls.push('write');
            if (options.writeError) throw options.writeError;
        }),
        close: vi.fn(async () => {
            calls.push('close');
            if (options.closeError) throw options.closeError;
        }),
    };

    const fileHandle = {
        createWritable: vi.fn(async () => {
            calls.push('createWritable');
            if (options.createWritableError) throw options.createWritableError;
            return writable;
        }),
    };

    const dirHandle = {
        getFileHandle: vi.fn(async (_name: string) => {
            calls.push('getFileHandle');
            return fileHandle;
        }),
        removeEntry: vi.fn(async (_name: string) => {
            calls.push('removeEntry');
            if (options.removeError) throw options.removeError;
        }),
    };

    return {
        dirHandle: dirHandle as unknown as FileSystemDirectoryHandle,
        dirHandleRaw: dirHandle,
        fileHandle,
        writable,
        calls,
    };
}

describe('verifyDirectoryWritable', () => {
    it('真实写入一个带随机后缀的探测文件，提交后删除', async () => {
        const { dirHandle, dirHandleRaw, writable, calls } = createDirHandle();

        await expect(verifyDirectoryWritable(dirHandle)).resolves.toBeUndefined();

        // 文件名带前缀与随机后缀，避免与用户文件重名
        const probeName = dirHandleRaw.getFileHandle.mock.calls[0][0];
        expect(probeName).toMatch(/^\.kemono-write-probe-/);
        expect(dirHandleRaw.getFileHandle).toHaveBeenCalledWith(probeName, { create: true });

        // 写入 1 字节并提交，再清理
        expect(writable.write).toHaveBeenCalledTimes(1);
        expect((writable.write.mock.calls[0][0] as Uint8Array).byteLength).toBe(1);
        expect(writable.close).toHaveBeenCalledTimes(1);
        expect(dirHandleRaw.removeEntry).toHaveBeenCalledWith(probeName);

        // 顺序：建句柄 → 建写入流 → 写 → 提交 → 删
        expect(calls).toEqual(['getFileHandle', 'createWritable', 'write', 'close', 'removeEntry']);
    });

    it('写入失败时以原始错误拒绝，并且仍然清理探测文件', async () => {
        const writeError = new DOMException('read-only file system', 'NotAllowedError');
        const { dirHandle, dirHandleRaw } = createDirHandle({ writeError });

        await expect(verifyDirectoryWritable(dirHandle)).rejects.toBe(writeError);
        expect(dirHandleRaw.removeEntry).toHaveBeenCalledTimes(1);
    });

    it('提交（close）失败同样判定为不可写', async () => {
        const closeError = new DOMException('quota exceeded', 'QuotaExceededError');
        const { dirHandle, dirHandleRaw } = createDirHandle({ closeError });

        await expect(verifyDirectoryWritable(dirHandle)).rejects.toBe(closeError);
        expect(dirHandleRaw.removeEntry).toHaveBeenCalledTimes(1);
    });

    it('写入与提交都失败时保留写入阶段的原始错误', async () => {
        const writeError = new Error('write failed');
        const { dirHandle } = createDirHandle({ writeError, closeError: new Error('close failed') });

        await expect(verifyDirectoryWritable(dirHandle)).rejects.toBe(writeError);
    });

    it('无法创建写入流时直接失败', async () => {
        const createWritableError = new DOMException('denied', 'NotAllowedError');
        const { dirHandle, writable } = createDirHandle({ createWritableError });

        await expect(verifyDirectoryWritable(dirHandle)).rejects.toBe(createWritableError);
        expect(writable.write).not.toHaveBeenCalled();
    });

    it('删除探测文件失败不影响“可写”的结论', async () => {
        const { dirHandle } = createDirHandle({ removeError: new Error('cannot remove') });

        await expect(verifyDirectoryWritable(dirHandle)).resolves.toBeUndefined();
    });
});
