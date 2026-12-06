import { describe, expect, it, vi } from 'vitest';

// #region mock：避免加载浏览器UI/i18n相关模块

vi.mock('@/i18n/main.js', () => ({
    default: { global: { t: (key: string) => key } },
}));
vi.mock('@/utils/helpers/toast/main.js', () => ({
    toast: Object.assign(() => {}, { add: () => {}, remove: () => {} }),
}));
vi.mock('@/styling.js', () => ({
    styling: { applyTo: () => () => {} },
}));

// #endregion

import { FileTask } from './task.js';
import type { BaseFileTask } from './task.js';
import type { AttemptContext, Transport } from './transport.js';
import type { EngineCapability } from './capabilities.js';
import { FeatureNotSupportedError } from './error.js';
import { taskEvents } from './events.js';
import type { DownloadTarget, TaskError } from '../model.js';

const target: DownloadTarget = {
    kind: 'save',
    path: 'a.txt',
    data: 'hello',
};

/** 立即完成的传输器 */
class OkTransport implements Transport {
    public readonly id: string = 'fake';
    public readonly capabilities: readonly EngineCapability[] = ['download', 'save'];
    public runs = 0;
    public aborts: boolean[] = [];

    async run(task: BaseFileTask): Promise<void> {
        this.runs++;
        task.progress.status = 'complete';
        task.progress.total = task.progress.finished = 1;
    }

    async abort(_task: BaseFileTask, _ctx: AttemptContext, deleteFiles: boolean): Promise<void> {
        this.aborts.push(deleteFiles);
    }
}

/** 挂起直到被中断的传输器 */
class HangingTransport implements Transport {
    public readonly id: string = 'fake';
    public readonly capabilities = [];
    private gate = Promise.withResolvers<void>();

    async run(): Promise<void> {
        await this.gate.promise;
    }

    async abort(): Promise<void> {}

    interrupt(): boolean {
        this.gate.reject(new DOMException('interrupted', 'AbortError'));
        return true;
    }
}

/** 另一个引擎的传输器（用于验证 rebind） */
class OtherTransport extends OkTransport {
    public readonly id = 'other';
}

/** 不可重试的失败（权限被拒绝） */
class DeniedTransport implements Transport {
    public readonly id = 'denied';
    public readonly capabilities: readonly EngineCapability[] = ['save'];

    async run(): Promise<void> {
        throw new DOMException('denied', 'NotAllowedError');
    }

    async abort(): Promise<void> {}
}

describe('FileTask（传输器委托）', () => {
    it('engine 来自传输器，run 委托给它', async () => {
        const transport = new OkTransport();
        const task = new FileTask(null, target, transport);

        expect(task.engine).toBe('fake');
        await task.run();

        expect(transport.runs).toBe(1);
        expect(task.progress.status).toBe('complete');
    });

    it('abort 把 deleteFiles 传给传输器', async () => {
        const transport = new OkTransport();
        const task = new FileTask(null, target, transport);
        await task.run();

        await task.abort(true);
        expect(transport.aborts).toEqual([true]);
        expect(task.progress.status).toBe('aborted');
    });

    it('interrupt 委托给传输器，并让本次尝试以「被打断」收场', async () => {
        const transport = new HangingTransport();
        const task = new FileTask(null, target, transport);

        const running = task.run();
        // 等 runLoop 真正进入 doRun
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(task.interrupt()).toBe(true);
        await running;

        // 没有“重试前的错误”时补一个可重试的中断错误，任务仍在错误列表里
        expect(task.progress.status).toBe('error');
        expect(task.state.error?.retryable).toBe(true);
    });

    it('没有 pause 能力的传输器抛 FeatureNotSupportedError', () => {
        const task = new FileTask(null, target, new OkTransport());
        expect(() => task.pause()).toThrow(FeatureNotSupportedError);
    });

    it('rebind 切换引擎与传输器，并用新传输器从头下载', async () => {
        const first = new OkTransport();
        const second = new OtherTransport();
        const task = new FileTask(null, target, first);

        expect(task.engine).toBe('fake');

        expect(await task.rebind(second)).toBe(true);

        expect(task.engine).toBe('other');
        expect(second.runs).toBe(1);
        expect(first.runs).toBe(0);
        expect(task.progress.status).toBe('complete');
    });

    it('目标引擎不支持该写入通道时拒绝改绑（如 aria2 保存文字内容）', async () => {
        // target.kind === 'save'，而目标传输器只有 download 能力
        const downloadOnly: Transport = {
            id: 'download-only',
            capabilities: ['download'],
            async run() {
                throw new Error('should not run');
            },
            async abort() {},
        };
        const task = new FileTask(null, target, new OkTransport());

        expect(await task.rebind(downloadOnly)).toBe(false);
        // 引擎没变、也没有真的去跑
        expect(task.engine).toBe('fake');
        expect(task.progress.status).not.toBe('complete');
    });

    it('落定为不可重试的失败时广播 error 事件（供 GUI 提供修复入口）', async () => {
        const task = new FileTask(null, target, new DeniedTransport());
        const seen: { task: BaseFileTask; error: TaskError }[] = [];
        const handler = (event: { task: BaseFileTask; error: TaskError }) => seen.push(event);
        taskEvents.on('error', handler);

        try {
            await task.run();
        } finally {
            taskEvents.off('error', handler);
        }

        expect(seen).toHaveLength(1);
        expect(seen[0].task).toBe(task);
        expect(seen[0].error.kind).toBe('permission');
        expect(seen[0].error.retryable).toBe(false);
    });
});
