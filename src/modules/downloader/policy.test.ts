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

import { resolveFiles, singleCandidate, type DownloadPreferences } from './policy.js';
import type { FileCandidate, FileSpec, FileVariant } from './types/model.js';

const prefs = (overrides: Partial<DownloadPreferences> = {}): DownloadPreferences => ({
    textContent: 'txt',
    noCoverFile: false,
    downloadOriginalImage: false,
    ...overrides,
});

/** 测试用：文字内容候选（txt/html 两种格式） */
const contentCandidate: FileCandidate = {
    role: 'content',
    kind: 'save',
    variants: [
        {
            id: 'txt',
            name: 'content.txt',
            create: () => ({ kind: 'save', name: 'content.txt', path: '__internal_content__', data: 'txt-data' }),
        },
        {
            id: 'html',
            name: 'content.html',
            create: () => ({ kind: 'save', name: 'content.html', path: '__internal_content__', data: 'html-data' }),
        },
    ],
};

/** 测试用：图片候选（缩略图/原图两个版本） */
const imageCandidate: FileCandidate = {
    role: 'attachment',
    kind: 'download',
    variants: [
        {
            id: 'thumbnail',
            name: 'a.jpg',
            create: () => ({ kind: 'download', name: 'a.jpg', path: '/a.jpg', url: 'https://img/a-thumb.jpg' }),
        },
        {
            id: 'original',
            name: 'a.jpg',
            create: () => ({ kind: 'download', name: 'a.jpg', path: '/a.jpg', url: 'https://file/a.jpg' }),
        },
    ],
};

/** 测试用：只有一个版本的文件（视频/压缩包等） */
const videoCandidate = singleCandidate(
    { kind: 'download', name: 'v.mp4', path: '/v.mp4', url: 'https://file/v.mp4' },
    'attachment',
);

const coverCandidate: FileCandidate = {
    role: 'cover',
    kind: 'download',
    variants: [{
        id: 'thumbnail',
        name: 'cover.png',
        create: () => ({ kind: 'download', name: 'cover.png', path: '/cover.png', url: 'https://img/cover.png' }),
    }, {
        id: 'original',
        name: 'cover.png',
        create: () => ({ kind: 'download', name: 'cover.png', path: '/cover.png', url: 'https://file/cover.png' }),
    }],
};

const fullCapabilities = ['download', 'save'] as const;

/** 取最终选中文件的名称/URL（便于断言） */
const describeFile = (file: FileSpec) => file.kind === 'download' ? file.url : file.name;

describe('策略层 resolveFiles', () => {
    it('偏好与能力都满足时保留全部候选，且顺序不变', () => {
        const { selected, dropped } = resolveFiles(
            [contentCandidate, imageCandidate, coverCandidate],
            fullCapabilities,
            prefs({ downloadOriginalImage: true }),
        );

        expect(dropped).toHaveLength(0);
        expect(selected.map(file => file.name)).toEqual(['content.txt', 'a.jpg', 'cover.png']);
    });

    it('用户偏好 textContent=none 时丢弃文字内容（原因 preference）', () => {
        const { selected, dropped } = resolveFiles(
            [contentCandidate, imageCandidate],
            fullCapabilities,
            prefs({ textContent: 'none', downloadOriginalImage: true }),
        );

        expect(selected.map(file => file.name)).toEqual(['a.jpg']);
        expect(dropped).toEqual([{ name: 'content.txt', role: 'content', reason: 'preference' }]);
    });

    it('用户偏好 noCoverFile=true 时丢弃封面（原因 preference）', () => {
        const { selected, dropped } = resolveFiles(
            [imageCandidate, coverCandidate],
            fullCapabilities,
            prefs({ noCoverFile: true, downloadOriginalImage: true }),
        );

        expect(selected.map(file => file.name)).toEqual(['a.jpg']);
        expect(dropped).toEqual([{ name: 'cover.png', role: 'cover', reason: 'preference' }]);
    });

    it('引擎不支持 save 时，文字内容按“用户没要”丢弃（不产生能力提示）', () => {
        // 设置页会把「同时下载帖子的文字内容」禁用并显示为“不下载”，用户的有效预期就是没有这个文件，
        // 所以不该在任务行上报“已跳过（当前下载器不支持）”
        const { selected, dropped } = resolveFiles(
            [contentCandidate, imageCandidate],
            ['download'],
            prefs({ textContent: 'txt', downloadOriginalImage: true }),
        );

        expect(selected.map(file => file.name)).toEqual(['a.jpg']);
        expect(dropped).toEqual([{ name: 'content.txt', role: 'content', reason: 'preference' }]);
    });

    it('偏好解释不了的能力缺口仍报 engine-capability', () => {
        // 没有 role 的 save 候选：不是任何设置项的产物，引擎不支持就该提示
        const plainSave = singleCandidate({ kind: 'save', name: 'note.txt', path: '/note.txt', data: 'x' });
        const { dropped } = resolveFiles([plainSave], ['download'], prefs());
        expect(dropped).toEqual([{ name: 'note.txt', role: undefined, reason: 'engine-capability' }]);
    });

    it('偏好与能力同时不满足时，按偏好先判定（原因 preference）', () => {
        const { dropped } = resolveFiles([contentCandidate], [], prefs({ textContent: 'none' }));
        expect(dropped).toEqual([{ name: 'content.txt', role: 'content', reason: 'preference' }]);
    });

    it('没有角色的候选只受能力约束', () => {
        const plain = singleCandidate(
            { kind: 'download', name: 'plain.jpg', path: '/plain.jpg', url: 'https://x/plain.jpg' },
        );
        const { selected } = resolveFiles([plain], ['download'], prefs({ noCoverFile: true, textContent: 'none' }));
        expect(selected).toHaveLength(1);
        expect(describeFile(selected[0])).toBe('https://x/plain.jpg');
    });
});

describe('策略层版本选择', () => {
    it('textContent 决定文字内容的格式', () => {
        const txt = resolveFiles([contentCandidate], fullCapabilities, prefs({ textContent: 'txt' }));
        expect(txt.selected).toHaveLength(1);
        expect(txt.selected[0]).toMatchObject({ kind: 'save', name: 'content.txt', data: 'txt-data' });

        const html = resolveFiles([contentCandidate], fullCapabilities, prefs({ textContent: 'html' }));
        expect(html.selected[0]).toMatchObject({ kind: 'save', name: 'content.html', data: 'html-data' });
    });

    it('downloadOriginalImage 决定图片用缩略图还是原图', () => {
        const thumb = resolveFiles([imageCandidate], fullCapabilities, prefs({ downloadOriginalImage: false }));
        expect(describeFile(thumb.selected[0])).toBe('https://img/a-thumb.jpg');

        const original = resolveFiles([imageCandidate], fullCapabilities, prefs({ downloadOriginalImage: true }));
        expect(describeFile(original.selected[0])).toBe('https://file/a.jpg');
    });

    it('要原图但候选没有原图版本时回退到缩略图', () => {
        // preview_only 且没有临时URL的图片：适配器只能给出缩略图
        const thumbnailOnly: FileCandidate = {
            role: 'attachment',
            kind: 'download',
            variants: imageCandidate.variants.filter(variant => variant.id === 'thumbnail'),
        };

        const { selected, dropped } = resolveFiles(
            [thumbnailOnly],
            fullCapabilities,
            prefs({ downloadOriginalImage: true }),
        );

        expect(dropped).toHaveLength(0);
        expect(describeFile(selected[0])).toBe('https://img/a-thumb.jpg');
    });

    it('只有 default 版本的文件不受「下载原图」影响', () => {
        for (const downloadOriginalImage of [false, true]) {
            const { selected } = resolveFiles([videoCandidate], fullCapabilities, prefs({ downloadOriginalImage }));
            expect(describeFile(selected[0])).toBe('https://file/v.mp4');
        }
    });

    it('偏好格式缺失时回退到另一个格式', () => {
        // 适配器只给出 html（例如未来站点不提供纯文本）
        const htmlOnly: FileCandidate = {
            role: 'content',
            kind: 'save',
            variants: contentCandidate.variants.filter(variant => variant.id === 'html'),
        };

        const { selected } = resolveFiles([htmlOnly], fullCapabilities, prefs({ textContent: 'txt' }));
        expect(selected[0]).toMatchObject({ kind: 'save', name: 'content.html' });
    });

    it('没有任何可用版本时丢弃并记为 variant-unavailable', () => {
        const empty: FileCandidate = { role: 'attachment', kind: 'download', variants: [] };
        const { selected, dropped } = resolveFiles([empty], fullCapabilities, prefs());

        expect(selected).toHaveLength(0);
        expect(dropped).toEqual([{ name: '', role: 'attachment', reason: 'variant-unavailable' }]);
    });

    it('只为被选中的版本构造文件（未选中的版本不付出构造代价）', () => {
        const created: string[] = [];
        const lazyVariant = (id: 'thumbnail' | 'original', url: string): FileVariant => ({
            id,
            name: 'lazy.jpg',
            create: () => {
                created.push(id);
                return { kind: 'download', name: 'lazy.jpg', path: '/lazy.jpg', url };
            },
        });
        const lazyCandidate: FileCandidate = {
            role: 'attachment',
            kind: 'download',
            variants: [
                lazyVariant('thumbnail', 'https://img/lazy.jpg'),
                lazyVariant('original', 'https://file/lazy.jpg'),
            ],
        };

        resolveFiles([lazyCandidate], fullCapabilities, prefs({ downloadOriginalImage: true }));

        expect(created).toEqual(['original']);
    });
});

describe('下载选项：按扩展名筛选（只作用于本次下载）', () => {
    it('只保留允许的扩展名，被筛掉的记 preference（静默）', () => {
        const { selected, dropped } = resolveFiles(
            [contentCandidate, imageCandidate, videoCandidate, coverCandidate],
            fullCapabilities,
            prefs({ textContent: 'txt' }),
            { extensions: ['jpg'] },
        );

        expect(selected.map(file => file.name)).toEqual(['a.jpg']);
        expect(dropped.map(file => file.name)).toEqual(['content.txt', 'v.mp4', 'cover.png']);
        expect(dropped.every(file => file.reason === 'preference')).toBe(true);
    });

    it('extensions: null 表示不限（与不传下载选项结果一致）', () => {
        const base = resolveFiles([contentCandidate, imageCandidate], fullCapabilities, prefs());
        const unlimited = resolveFiles(
            [contentCandidate, imageCandidate],
            fullCapabilities,
            prefs(),
            { extensions: null },
        );
        expect(unlimited.selected.map(file => file.name)).toEqual(base.selected.map(file => file.name));
        expect(unlimited.dropped).toHaveLength(0);
    });

    it('扩展名比较不区分大小写', () => {
        const upper: FileCandidate = singleCandidate(
            { kind: 'download', name: 'a.JPG', path: '/a.JPG', url: 'https://x/a.JPG' },
            'attachment',
        );
        const { selected } = resolveFiles([upper], fullCapabilities, prefs(), { extensions: ['jpg'] });
        expect(selected).toHaveLength(1);
    });

    it('先按下载选项丢弃，再按引擎能力判定（原因仍是 preference）', () => {
        const { dropped } = resolveFiles(
            [videoCandidate],
            [],
            prefs(),
            { extensions: ['jpg'] },
        );
        expect(dropped).toEqual([{ name: 'v.mp4', role: 'attachment', reason: 'preference' }]);
    });

    it('无扩展名的文件只在选择项包含空字符串时保留', () => {
        const plain: FileCandidate = singleCandidate(
            { kind: 'download', name: 'README', path: '/README', url: 'https://x/README' },
            'attachment',
        );
        expect(resolveFiles([plain], fullCapabilities, prefs(), { extensions: ['jpg'] }).selected).toHaveLength(0);
        expect(resolveFiles([plain], fullCapabilities, prefs(), { extensions: [''] }).selected).toHaveLength(1);
    });

    it('文字内容设为 txt 时，只选 txt 会保留自动生成的 content.txt', () => {
        const { selected, dropped } = resolveFiles(
            [contentCandidate, imageCandidate],
            fullCapabilities,
            prefs({ textContent: 'txt' }),
            { extensions: ['txt'] },
        );

        expect(selected.map(file => file.name)).toEqual(['content.txt']);
        expect(dropped).toEqual([{ name: 'a.jpg', role: 'attachment', reason: 'preference' }]);
    });

    it('文字内容设为 html 时，按实际交付版本 content.html 筛选', () => {
        const html = resolveFiles(
            [contentCandidate],
            fullCapabilities,
            prefs({ textContent: 'html' }),
            { extensions: ['html'] },
        );
        expect(html.selected).toHaveLength(1);
        expect(html.selected[0]).toMatchObject({ name: 'content.html', data: 'html-data' });
        expect(html.dropped).toHaveLength(0);

        // 只勾 txt 时不能保留候选、最后却交付 content.html
        const txtOnly = resolveFiles(
            [contentCandidate],
            fullCapabilities,
            prefs({ textContent: 'html' }),
            { extensions: ['txt'] },
        );
        expect(txtOnly.selected).toHaveLength(0);
        expect(txtOnly.dropped).toEqual([{ name: 'content.html', role: 'content', reason: 'preference' }]);
    });

    it('同一候选的不同版本扩展名不同时，按实际交付的版本筛选', () => {
        const mixedExtensions: FileCandidate = {
            role: 'attachment',
            kind: 'download',
            variants: [
                {
                    id: 'thumbnail',
                    name: 'a.webp',
                    create: () => ({ kind: 'download', name: 'a.webp', path: '/a.webp', url: 'https://img/a.webp' }),
                },
                {
                    id: 'original',
                    name: 'a.jpg',
                    create: () => ({ kind: 'download', name: 'a.jpg', path: '/a.jpg', url: 'https://file/a.jpg' }),
                },
            ],
        };

        const original = resolveFiles(
            [mixedExtensions],
            fullCapabilities,
            prefs({ downloadOriginalImage: true }),
            { extensions: ['jpg'] },
        );
        expect(original.selected.map(file => file.name)).toEqual(['a.jpg']);

        const thumbnail = resolveFiles(
            [mixedExtensions],
            fullCapabilities,
            prefs({ downloadOriginalImage: false }),
            { extensions: ['jpg'] },
        );
        expect(thumbnail.selected).toHaveLength(0);
        expect(thumbnail.dropped).toEqual([{ name: 'a.webp', role: 'attachment', reason: 'preference' }]);
    });
});
