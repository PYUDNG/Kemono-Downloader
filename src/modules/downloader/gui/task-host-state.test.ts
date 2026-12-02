import { afterEach, describe, expect, it } from 'vitest';
import { markRaw } from 'vue';
import type { TaskLike } from '../types/model.js';
import { closeTaskMenu, openTaskMenu, taskMenu } from './task-menu.js';
import {
    acceptTaskConfirm,
    closeTaskConfirm,
    requestTaskConfirm,
    taskConfirm,
} from './task-confirm.js';

const task = markRaw({ id: 'task-1', name: 'demo' }) as TaskLike;

afterEach(() => {
    closeTaskMenu();
    closeTaskConfirm();
});

describe('shared task menu state', () => {
    it('openTaskMenu 记录 host/target 并递增 revision', () => {
        const event = new Event('click');
        openTaskMenu({
            host: 'detail',
            task,
            event,
            target: null,
            removable: false,
        });

        expect(taskMenu.host).toBe('detail');
        expect(taskMenu.task).toBe(task);
        expect(taskMenu.revision).toBe(1);
        expect(taskMenu.removable).toBe(false);
    });
});

describe('shared task confirm state', () => {
    it('accept 时把删除文件选择传给回调', () => {
        let received: boolean | null = null;
        requestTaskConfirm({
            action: 'restart',
            task,
            host: 'main',
            showDeleteFiles: true,
            defaultDeleteFiles: true,
            onAccept: deleteFiles => { received = deleteFiles; },
        });

        expect(taskConfirm.visible).toBe(true);
        expect(taskConfirm.deleteFiles).toBe(true);

        acceptTaskConfirm();

        expect(received).toBe(true);
        expect(taskConfirm.visible).toBe(false);
        expect(taskConfirm.onAccept).toBeNull();
    });

    it('close 清空状态', () => {
        requestTaskConfirm({
            action: 'abort',
            task,
            host: 'detail',
            showDeleteFiles: false,
            defaultDeleteFiles: false,
            onAccept: () => {},
        });

        closeTaskConfirm();

        expect(taskConfirm.visible).toBe(false);
        expect(taskConfirm.task).toBeNull();
    });
});
