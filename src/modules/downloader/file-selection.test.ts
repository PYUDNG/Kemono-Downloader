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

import { __clearStorage } from '../../../tests/mocks/gm.js';
import { globalStorage } from '@/storage.js';
import {
    applyRememberedSelection,
    captureRememberedSelection,
    categoryOfExtension,
    extensionOfFileName,
    readRememberedSelection,
    saveRememberedSelection,
    shouldRememberDownloadOptions,
    summarizePreview,
} from './file-selection.js';

describe('file-selection：扩展名与类别', () => {
    it('extensionOfFileName：小写、不含点、取最后一段扩展名', () => {
        expect(extensionOfFileName('a.JPG')).toBe('jpg');
        expect(extensionOfFileName('/x/y/archive.tar.gz')).toBe('gz');
        expect(extensionOfFileName('C:\\x\\y.zip')).toBe('zip');
    });

    it('extensionOfFileName：没有扩展名返回空字符串', () => {
        expect(extensionOfFileName('noext')).toBe('');
        expect(extensionOfFileName('.hidden')).toBe('');
        expect(extensionOfFileName('trailing.')).toBe('');
    });

    it('categoryOfExtension：常见类型按类别归并，未知归 other', () => {
        expect(categoryOfExtension('jpg')).toBe('image');
        expect(categoryOfExtension('MP4')).toBe('video');
        expect(categoryOfExtension('mp3')).toBe('audio');
        expect(categoryOfExtension('zip')).toBe('archive');
        expect(categoryOfExtension('txt')).toBe('text');
        expect(categoryOfExtension('psd')).toBe('other');
        expect(categoryOfExtension('unknown-ext')).toBe('other');
    });
});

describe('file-selection：预览统计', () => {
    it('按类别、再按数量从多到少汇总扩展名', () => {
        const summary = summarizePreview([
            { name: 'a.jpg' },
            { name: 'b.png' },
            { name: 'c.jpg' },
            { name: 'd.mp4' },
            { name: 'noext' },
        ]);

        expect(summary.total).toBe(5);
        expect(summary.extensions.map(stat => `${stat.ext}:${stat.count}`)).toEqual([
            'jpg:2', 'png:1', 'mp4:1', ':1',
        ]);
        expect(summary.extensions.at(-1)!.category).toBe('other');
    });

    it('没有文件时汇总为空', () => {
        expect(summarizePreview([])).toEqual({ extensions: [], total: 0 });
    });
});

describe('file-selection：记住上次选择', () => {
    it('全部选中不记忆（返回 null）', () => {
        expect(captureRememberedSelection(['jpg', 'png', 'mp4'], ['jpg', 'png', 'mp4'])).toBeNull();
    });

    it('整类全选时只记类别', () => {
        expect(captureRememberedSelection(['jpg', 'png'], ['jpg', 'png', 'mp4']))
            .toEqual({ categories: ['image'], extensions: [] });
    });

    it('零散勾选时逐个记扩展名，混合时分类类别与零散扩展名都记', () => {
        expect(captureRememberedSelection(['jpg'], ['jpg', 'png', 'mp4']))
            .toEqual({ categories: [], extensions: ['jpg'] });

        expect(captureRememberedSelection(['jpg', 'mp4'], ['jpg', 'png', 'mp4']))
            .toEqual({ categories: ['video'], extensions: ['jpg'] });
    });

    it('没有记忆时选中全部', () => {
        expect(applyRememberedSelection(null, ['jpg', 'png', 'mp4']))
            .toEqual(['jpg', 'png', 'mp4']);
    });

    it('按类别沿用：本次同类别的扩展名全选中', () => {
        expect(applyRememberedSelection(
            { categories: ['image'], extensions: [] },
            ['jpg', 'png', 'mp4'],
        )).toEqual(['jpg', 'png']);
    });

    it('部分类型本次没有：选中还在的', () => {
        expect(applyRememberedSelection(
            { categories: ['image', 'archive'], extensions: [] },
            ['zip', 'mp4'],
        )).toEqual(['zip']);
    });

    it('零散扩展名里本次没有的：选中还在的', () => {
        expect(applyRememberedSelection(
            { categories: [], extensions: ['jpg', 'gif'] },
            ['mp4', 'jpg'],
        )).toEqual(['jpg']);
    });

    it('上次选的类型本次一个都没有：退回全部', () => {
        expect(applyRememberedSelection(
            { categories: ['image'], extensions: [] },
            ['mp4', 'zip'],
        )).toEqual(['mp4', 'zip']);
    });
});

describe('file-selection：记忆的读写', () => {
    beforeEach(() => {
        __clearStorage();
    });

    it('未记录时返回 null', () => {
        expect(readRememberedSelection()).toBeNull();
    });

    it('写入后可以读回；写 null 清除记忆', () => {
        saveRememberedSelection({ categories: ['image'], extensions: ['jpg'] });
        expect(readRememberedSelection()).toEqual({ categories: ['image'], extensions: ['jpg'] });
        saveRememberedSelection(null);
        expect(readRememberedSelection()).toBeNull();
    });

    it('存储内容形状异常时做容错（未知类别被丢弃）', () => {
        saveRememberedSelection({
            categories: ['image', 'not-a-category'] as never,
            extensions: ['jpg', 123 as never],
        });
        expect(readRememberedSelection()).toEqual({ categories: ['image'], extensions: ['jpg'] });
    });
});

describe('file-selection：记住上次下载选项的设置', () => {
    const storage = globalStorage.withKeys('downloader');

    beforeEach(() => {
        __clearStorage();
        storage.set('lastDownloadOptions', null);
        storage.set('rememberDownloadOptions', true);
    });

    it('默认开启；关闭后不读取也不写入，已存记忆保留', () => {
        expect(shouldRememberDownloadOptions()).toBe(true);
        saveRememberedSelection({ categories: ['image'], extensions: [] });
        expect(readRememberedSelection()).toEqual({ categories: ['image'], extensions: [] });

        storage.set('rememberDownloadOptions', false);
        expect(shouldRememberDownloadOptions()).toBe(false);
        expect(readRememberedSelection()).toBeNull();
        saveRememberedSelection({ categories: ['video'], extensions: [] });

        storage.set('rememberDownloadOptions', true);
        expect(readRememberedSelection()).toEqual({ categories: ['image'], extensions: [] });
    });
});
