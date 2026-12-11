import { describe, expect, it } from 'vitest';
import { canRebind, showsEngineBadge } from './utils.js';
import type { TaskLike } from '../types/model.js';

/** 构造测试用的最小任务桩（只包含两个谓词会用到的字段） */
function task(engine: string, parent: TaskLike | null = null, bundled = false): TaskLike {
    return {
        id: `${ engine }-${ parent?.id ?? 'root' }`,
        engine,
        parent,
        type: 'file',
        state: { bundled },
    } as unknown as TaskLike;
}

describe('canRebind（改绑入口是否出现）', () => {
    it('引擎与当前默认引擎不同才能改绑', () => {
        expect(canRebind(task('aria2'), 'fsa')).toBe(true);
        expect(canRebind(task('fsa'), 'fsa')).toBe(false);
    });

    it('资源任务同样可以改绑（整棵子树一起换）', () => {
        const resource = {
            id: 'r',
            engine: 'aria2',
            parent: null,
            type: 'resource',
            state: { bundled: false },
        } as unknown as TaskLike;
        expect(canRebind(resource, 'browser')).toBe(true);
    });

    it('打包成 zip 的任务只允许整棵树改绑，子任务不提供入口', () => {
        // 根任务（parent 为 null）可以整棵树改绑：确认框会提示进度丢失
        expect(canRebind(task('browser', null, true), 'fsa')).toBe(true);

        // 子任务单独改绑会让压缩包悄悄缺文件
        const root = task('browser', null, true);
        expect(canRebind(task('browser', root, false), 'fsa')).toBe(false);
    });
});

describe('showsEngineBadge（下载器徽标）', () => {
    it('根任务恒显示', () => {
        expect(showsEngineBadge(task('aria2'), false)).toBe(true);
    });

    it('子任务引擎与父任务一致时不显示（不重复标注）', () => {
        const parent = task('aria2');
        expect(showsEngineBadge(task('aria2', parent), true)).toBe(false);
    });

    it('子任务被单独改绑后显示', () => {
        const parent = task('aria2');
        expect(showsEngineBadge(task('fsa', parent), true)).toBe(true);
    });

    it('没有父级的子任务行不显示（无从比较）', () => {
        expect(showsEngineBadge(task('aria2', null), true)).toBe(false);
    });
});

