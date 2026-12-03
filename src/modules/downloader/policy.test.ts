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

import { resolveFiles, type DownloadPreferences } from './policy.js';
import type { FileSpec } from './types/model.js';

const prefs = (overrides: Partial<DownloadPreferences> = {}): DownloadPreferences => ({
    textContent: 'txt',
    noCoverFile: false,
    downloadOriginalImage: false,
    ...overrides,
});

const content: FileSpec = {
    kind: 'save', name: 'content.txt', path: '__internal_content__', data: 'hello', role: 'content',
};
const attachment: FileSpec = {
    kind: 'download', name: 'a.jpg', path: '/a.jpg', url: 'https://x/a.jpg', role: 'attachment',
};
const cover: FileSpec = {
    kind: 'download', name: 'cover.png', path: '/cover.png', url: 'https://x/cover.png', role: 'cover',
};

const fullCapabilities = ['download', 'save'] as const;

describe('策略层 resolveFiles', () => {
    it('偏好与能力都满足时保留全部候选，且顺序不变', () => {
        const { selected, dropped } = resolveFiles([content, attachment, cover], fullCapabilities, prefs());

        expect(dropped).toHaveLength(0);
        expect(selected.map(file => file.name)).toEqual(['content.txt', 'a.jpg', 'cover.png']);
    });

    it('用户偏好 textContent=none 时丢弃文字内容（原因 preference）', () => {
        const { selected, dropped } = resolveFiles(
            [content, attachment],
            fullCapabilities,
            prefs({ textContent: 'none' }),
        );

        expect(selected.map(file => file.name)).toEqual(['a.jpg']);
        expect(dropped).toEqual([{ name: 'content.txt', role: 'content', reason: 'preference' }]);
    });

    it('用户偏好 noCoverFile=true 时丢弃封面（原因 preference）', () => {
        const { selected, dropped } = resolveFiles(
            [attachment, cover],
            fullCapabilities,
            prefs({ noCoverFile: true }),
        );

        expect(selected.map(file => file.name)).toEqual(['a.jpg']);
        expect(dropped).toEqual([{ name: 'cover.png', role: 'cover', reason: 'preference' }]);
    });

    it('引擎缺少 save 能力时丢弃文字内容（原因 engine-capability）', () => {
        const { selected, dropped } = resolveFiles(
            [content, attachment],
            ['download'],
            prefs(),
        );

        expect(selected.map(file => file.name)).toEqual(['a.jpg']);
        expect(dropped).toEqual([{ name: 'content.txt', role: 'content', reason: 'engine-capability' }]);
    });

    it('偏好与能力同时不满足时，按偏好先判定（原因 preference）', () => {
        const { dropped } = resolveFiles([content], [], prefs({ textContent: 'none' }));
        expect(dropped).toEqual([{ name: 'content.txt', role: 'content', reason: 'preference' }]);
    });

    it('没有角色的候选只受能力约束', () => {
        const plain: FileSpec = {
            kind: 'download', name: 'plain.jpg', path: '/plain.jpg', url: 'https://x/plain.jpg',
        };
        const { selected } = resolveFiles([plain], ['download'], prefs({ noCoverFile: true, textContent: 'none' }));
        expect(selected).toEqual([plain]);
    });
});
