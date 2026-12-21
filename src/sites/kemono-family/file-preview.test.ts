import { describe, expect, it } from 'vitest';
import type { DownloadPreferences } from '@/modules/downloader/types/model.js';
import type { PostApiResponse } from './api-types/post.js';
import type { PostsApiItem } from './api-types/posts.js';
import { previewItemsFromPost, previewItemsFromPostsItem } from './file-preview.js';

const prefs = (overrides: Partial<DownloadPreferences> = {}): DownloadPreferences => ({
    textContent: 'none',
    noCoverFile: false,
    downloadOriginalImage: false,
    ...overrides,
});

const postData = (overrides: {
    content?: string;
    attachments?: any[];
    file?: any;
} = {}): PostApiResponse => ({
    post: {
        id: 'p1',
        user: 'u1',
        service: 'fanbox',
        title: 'T',
        content: overrides.content ?? '',
        embed: {},
        shared_file: false,
        added: '',
        published: '',
        edited: '',
        file: overrides.file ?? {},
        attachments: overrides.attachments ?? [],
        next: '',
        prev: '',
    },
    attachments: [],
});

describe('file-preview：帖子详情的预览文件', () => {
    it('附件 + 封面 + 文字内容（扩展名跟随 textContent 设置）', () => {
        const data = postData({
            content: '<p>hello</p>',
            attachments: [{ name: 'a.jpg' }, { path: '/x/b.zip' }],
            file: { path: '/x/c.png' },
        });

        expect(previewItemsFromPost(data, prefs({ textContent: 'txt' }))).toEqual([
            { name: 'content.txt', role: 'content' },
            { name: 'a.jpg', role: 'attachment' },
            { name: 'b.zip', role: 'attachment' },
            { name: 'c.png', role: 'cover' },
        ]);
    });

    it('没有文字内容 / 不下载文字内容时不生成 content 项', () => {
        const data = postData({ attachments: [{ name: 'a.jpg' }] });

        expect(previewItemsFromPost(data, prefs({ textContent: 'txt' })).map(item => item.name))
            .toEqual(['a.jpg']);
        expect(previewItemsFromPost(data, prefs()).map(item => item.name))
            .toEqual(['a.jpg']);
    });

    it('noCoverFile 时不列封面', () => {
        const data = postData({
            attachments: [{ name: 'a.jpg' }],
            file: { path: '/x/c.png' },
        });

        expect(previewItemsFromPost(data, prefs({ noCoverFile: true })).map(item => item.name))
            .toEqual(['a.jpg']);
    });

    it('没有 name/path 时回退到临时 URL 的 basename', () => {
        const data = postData({
            attachments: [{ temp_download_url: 'https://x/files/video%20a.mp4?token=1' }],
        });

        expect(previewItemsFromPost(data, prefs())).toEqual([
            { name: 'video a.mp4', role: 'attachment' },
        ]);
    });

    it('完全没有可识别名称的附件被跳过', () => {
        const data = postData({ attachments: [{ name: 'a.jpg' }, {}] });
        expect(previewItemsFromPost(data, prefs()).map(item => item.name)).toEqual(['a.jpg']);
    });
});

describe('file-preview：帖子列表条目的预览文件', () => {
    const item = (overrides: Partial<PostsApiItem> = {}): PostsApiItem => ({
        attachments: [],
        file: {},
        id: 'p1',
        published: '',
        service: 'fanbox',
        title: 'T',
        user: 'u1',
        ...overrides,
    });

    it('用 substring 估算是否有文字内容', () => {
        const withText = item({ substring: '&lt;p&gt;hello', attachments: [{ name: 'a.jpg' }] });
        expect(previewItemsFromPostsItem(withText, prefs({ textContent: 'html' }))).toEqual([
            { name: 'content.html', role: 'content' },
            { name: 'a.jpg', role: 'attachment' },
        ]);

        const noText = item({ attachments: [{ name: 'a.jpg' }] });
        expect(previewItemsFromPostsItem(noText, prefs({ textContent: 'html' })).map(i => i.name))
            .toEqual(['a.jpg']);
    });

    it('列表条目同样包含封面并遵循 noCoverFile', () => {
        const data = item({ file: { path: '/c.png' }, attachments: [{ name: 'b.mp4' }] });
        expect(previewItemsFromPostsItem(data, prefs()).map(i => i.name)).toEqual(['b.mp4', 'c.png']);
        expect(previewItemsFromPostsItem(data, prefs({ noCoverFile: true })).map(i => i.name))
            .toEqual(['b.mp4']);
    });
});
