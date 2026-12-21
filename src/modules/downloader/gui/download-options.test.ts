import { beforeEach, describe, expect, it, vi } from 'vitest';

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

import { __clearStorage } from '../../../../tests/mocks/gm.js';
import { globalStorage } from '@/storage.js';
import { readRememberedSelection, saveRememberedSelection } from '../file-selection.js';
import {
    cancelDownloadOptions,
    clearDownloadSelection,
    confirmDownloadOptions,
    downloadOptions,
    openDownloadOptions,
    toggleDownloadCategory,
    toggleDownloadExtension,
} from './download-options.js';

describe('download-options：下载类型可多选', () => {
    const storage = globalStorage.withKeys('downloader');

    beforeEach(() => {
        __clearStorage();
        storage.set('rememberDownloadOptions', true);
    });

    it('连续点选多个类型会叠加，再点一次只取消那个类型', async () => {
        const pending = openDownloadOptions({
            items: [
                { name: 'a.jpg' },
                { name: 'b.png' },
                { name: 'c.zip' },
                { name: 'd.mp4' },
            ],
        });

        clearDownloadSelection();
        toggleDownloadCategory('image');
        toggleDownloadCategory('archive');
        expect(downloadOptions.selectedExts).toEqual(['jpg', 'png', 'zip']);
        expect(downloadOptions.summary.total).toBe(4);

        toggleDownloadCategory('archive');
        expect(downloadOptions.selectedExts).toEqual(['jpg', 'png']);

        toggleDownloadExtension('mp4');
        expect(downloadOptions.selectedExts).toEqual(['jpg', 'png', 'mp4']);

        cancelDownloadOptions();
        await expect(pending).resolves.toBeNull();
    });

    it('关闭「记住上次的下载选项」后打开为全选，确认也不写回记忆', async () => {
        saveRememberedSelection({ categories: ['image'], extensions: [] });
        storage.set('rememberDownloadOptions', false);

        const pending = openDownloadOptions({
            items: [{ name: 'a.jpg' }, { name: 'b.zip' }],
        });
        expect(downloadOptions.selectedExts).toEqual(['jpg', 'zip']);

        clearDownloadSelection();
        toggleDownloadCategory('image');
        confirmDownloadOptions();
        await expect(pending).resolves.toEqual({ extensions: ['jpg'] });

        storage.set('rememberDownloadOptions', true);
        expect(readRememberedSelection()).toEqual({ categories: ['image'], extensions: [] });
    });
});
