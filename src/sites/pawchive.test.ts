import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    candidatesByRole,
    variantFile,
    variantIds,
    variantUrls,
} from '../../tests/helpers/candidates.js';
import { testChecker } from '@/utils/main.js';
import { __clearResponses, __clearStorage, __setResponse } from '../../tests/mocks/gm.js';

// #region mock：避免加载浏览器UI/i18n/IndexedDB相关模块

vi.mock('@/i18n/main.js', async () => ({
    default: { global: { t: (key: string) => key } },
    i18nKeys: (await import('@/i18n/utils.js')).i18nKeys,
}));
vi.mock('@/utils/helpers/toast/main.js', () => ({
    toast: Object.assign(() => {}, { add: () => {}, remove: () => {} }),
}));
vi.mock('@/i18n/utils.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/i18n/utils.js')>()),
}));
vi.mock('@/modules/api/cache.js', () => ({
    hasCache: () => false,
    getCache: async () => null,
    saveCache: () => {},
    removeCache: () => {},
    clearCache: () => 0,
}));
vi.mock('@/styling.js', () => ({
    styling: { applyTo: () => () => {} },
}));
vi.mock('@/modules/downloader/main.js', () => ({
    // 站点测试只关心resolve/expand/资产URL；下载器主模块会连带加载providers（maria2/fsa的IndexedDB副作用），与测试无关
    downloadResource: vi.fn(),
}));

// #endregion

import { pawchive, assets, capabilities } from './pawchive.js';
import { resolveFiles } from '@/modules/downloader/policy.js';
import { globalStorage } from '@/storage.js';

const storage = globalStorage.withKeys('downloader');

// —— 与实测pawchive新API一致的路径格式：首段为“1位存储前缀 + 哈希前2位”（3字符） ——
const COVER_HASH = '54bebb15b8d2532c1e807e83081476cc98b287bab0596a3b774e47038571424d';
const COVER_PATH = `/254/be/${ COVER_HASH }.jpg`;
const COVER_THUMB_PATH = `/54/be/${ COVER_HASH }.jpg`;

const IMAGE_HASH = '52bdb562eccf4cfee75e6413d209d6e414fe7fb4d06542ce7274ebfdc2d9bcb3';
const IMAGE_PATH = `/152/bd/${ IMAGE_HASH }.png`;
const IMAGE_THUMB_PATH = `/52/bd/${ IMAGE_HASH }.png`;

const VIDEO_PATH = '/203/ae/03ae3fd94e635dea25062ac85221794d10d465c63ea966b9090fdd8072e09453.mp4';

const TEMP_IMAGE_URL = `https://t1.pawchive.pw/f/1694689e19e4a707/1.png?e=1794166611&s=815d7477e383c966e13e6971a9d6b63a`;
const TEMP_VIDEO_URL = 'https://t1.pawchive.pw/d/997776fad9f2d84b/766500144.mp4?e=1794166867&s=9fb413cb9d13a039c07078a706115b35';
const TEMP_HLS_URL = 'https://t1.pawchive.pw/v/997776fad9f2d84b/master.m3u8?e=1794166867&s=74e3f56d1b8016a78209ccf8724ac664';

// 与实测pawchive API一致的扁平结构响应（has_full: true 的完整帖子）
const FULL_POST_RESPONSE = {
    id: '12384631',
    user: '2629698',
    service: 'fanbox',
    title: 'LIVE2Dアニメ',
    content: '<p>本文</p>',
    embed: {},
    shared_file: false,
    added: '2026-08-07T14:00:00',
    published: '2026-08-07T23:00:00',
    edited: '2026-08-07T23:00:00',
    file: { name: 'cover.jpg', path: COVER_PATH, server: 'https://n3.pawchive.pw' },
    attachments: [{ name: 'anim.mp4', path: VIDEO_PATH, server: 'https://n3.pawchive.pw' }],
    poll: null,
    captions: null,
    tags: null,
    preview_state: 'scraped',
    has_full: true,
    origin: 'import',
};

const PROFILE_RESPONSE = {
    id: '2629698',
    name: 'Creator Name',
    service: 'fanbox',
    public_id: null,
    relation_id: null,
    indexed: '2026-08-07T00:00:00',
    updated: '2026-08-07T00:00:00',
};

function registerPostResponses(post: unknown = FULL_POST_RESPONSE) {
    __setResponse('https://pawchive.pw/api/v1/fanbox/user/2629698/post/12384631', 200, post);
    __setResponse('https://pawchive.pw/api/v1/fanbox/user/2629698/profile', 200, PROFILE_RESPONSE);
}

beforeEach(() => {
    // pawchive测试环境：模拟运行于pawchive.pw
    (globalThis as any).location.host = 'pawchive.pw';
    (globalThis as any).location.hostname = 'pawchive.pw';

    __clearResponses();
    __clearStorage();
    storage.set('filename', '{Name}');
    storage.set('downloadOriginalImage', true);
    storage.set('noCoverFile', false);
    storage.set('textContent', 'none');
});

describe('pawchive.resolve', () => {
    it('post请求解析为post资源stub', () => {
        const resource = pawchive.resolve({
            kind: 'post', service: 'fanbox', creatorId: '2629698', postId: '12384631',
        });
        expect(resource.type).toBe('post');
        expect(resource.id).toBe('12384631');
        expect(resource.source).toEqual({
            service: 'fanbox', creatorId: '2629698', postId: '12384631',
        });
    });

    it('batch请求解析为合集资源', () => {
        const resource = pawchive.resolve({
            kind: 'batch',
            name: 'Creator',
            requests: [
                { kind: 'post', service: 'fanbox', creatorId: '1', postId: '100' },
            ],
        });
        expect(resource.type).toBe('posts');
        expect(resource.children).toHaveLength(1);
    });
});

describe('pawchive.expand', () => {
    it('展开完整帖子（扁平结构归一化）：填充名称/meta/文件候选', async () => {
        registerPostResponses();

        const resource = pawchive.resolve({
            kind: 'post', service: 'fanbox', creatorId: '2629698', postId: '12384631',
        });
        await pawchive.expand(resource);

        expect(resource.name).toBe('LIVE2Dアニメ');
        expect(resource.available).toBe(true);
        expect(resource.meta.Title).toBe('LIVE2Dアニメ');
        expect(resource.meta.Creator).toBe('Creator Name');
        expect(resource.meta.Year).toBe(2026);
        expect(resource.meta.Month).toBe(8);

        // 文字内容 + 附件 + 封面 = 3 个候选（适配器不看偏好，一律给出）
        expect(resource.files).toHaveLength(3);

        // 附件（mp4，非图片）：只有一个版本，走 file. 子域完整路径
        const [attachment] = candidatesByRole(resource, 'attachment');
        expect(variantIds(attachment)).toEqual(['default']);
        expect(variantUrls(attachment).default).toBe(`https://file.pawchive.pw/data${ VIDEO_PATH }`);

        // 封面（图片）：缩略图 + 原图两个版本
        const [cover] = candidatesByRole(resource, 'cover');
        expect(variantUrls(cover)).toEqual({
            thumbnail: `https://img.pawchive.pw/thumbnail/data${ COVER_THUMB_PATH }`,
            original: `https://file.pawchive.pw/data${ COVER_PATH }`,
        });
    });

    it('has_full=false 不再跳过全部文件：逐文件标记可用的照常给出候选', async () => {
        registerPostResponses({
            ...FULL_POST_RESPONSE,
            has_full: false,
            preview_state: 'scraped',
        });

        const resource = pawchive.resolve({
            kind: 'post', service: 'fanbox', creatorId: '2629698', postId: '12384631',
        });
        await pawchive.expand(resource);

        expect(resource.available).toBe(true);
        expect(resource.files).toHaveLength(3);
        const [attachment] = candidatesByRole(resource, 'attachment');
        expect(variantUrls(attachment).default).toBe(`https://file.pawchive.pw/data${ VIDEO_PATH }`);
    });

    it('preview_only 且提供 temp_url：original 为临时原文件 URL（封面与附件）', async () => {
        registerPostResponses({
            ...FULL_POST_RESPONSE,
            file: {
                name: '1.png',
                path: IMAGE_PATH,
                preview_only: true,
                temp_url: TEMP_IMAGE_URL,
                temp_expires: '2026-11-16T00:00:00+00:00',
                server: 'https://n1.pawchive.pw',
            },
            attachments: [
                {
                    name: '2.png',
                    path: IMAGE_PATH,
                    preview_only: true,
                    temp_url: TEMP_IMAGE_URL,
                    temp_expires: '2026-11-16T00:00:00+00:00',
                    server: 'https://n1.pawchive.pw',
                },
            ],
        });

        const resource = pawchive.resolve({
            kind: 'post', service: 'fanbox', creatorId: '2629698', postId: '12384631',
        });
        await pawchive.expand(resource);

        const images = [...candidatesByRole(resource, 'attachment'), ...candidatesByRole(resource, 'cover')];
        expect(images).toHaveLength(2);
        // 缩略图与原图两个版本都给出，选哪个由策略层按「下载原图」开关决定
        for (const candidate of images) {
            expect(variantUrls(candidate)).toEqual({
                thumbnail: `https://img.pawchive.pw/thumbnail/data${ IMAGE_THUMB_PATH }`,
                original: TEMP_IMAGE_URL,
            });
        }
    });

    it('preview_only 且没有 temp_url：只提供缩略图版本，不生成404的原文件URL', async () => {
        registerPostResponses({
            ...FULL_POST_RESPONSE,
            file: {
                name: 'cover.jpg',
                path: COVER_PATH,
                preview_only: true,
                server: 'https://n3.pawchive.pw',
            },
            attachments: [
                {
                    name: 'img.png',
                    path: IMAGE_PATH,
                    preview_only: true,
                    server: 'https://n1.pawchive.pw',
                },
            ],
        });

        const resource = pawchive.resolve({
            kind: 'post', service: 'fanbox', creatorId: '2629698', postId: '12384631',
        });
        await pawchive.expand(resource);

        expect(resource.files).toHaveLength(3);
        const [attachment] = candidatesByRole(resource, 'attachment');
        const [cover] = candidatesByRole(resource, 'cover');
        expect(variantIds(attachment)).toEqual(['thumbnail']);
        expect(variantUrls(attachment).thumbnail)
            .toBe(`https://img.pawchive.pw/thumbnail/data${ IMAGE_THUMB_PATH }`);
        expect(variantIds(cover)).toEqual(['thumbnail']);
        expect(variantUrls(cover).thumbnail)
            .toBe(`https://img.pawchive.pw/thumbnail/data${ COVER_THUMB_PATH }`);
    });

    it('deferred 附件（无path）使用 temp_download_url 直链下载', async () => {
        registerPostResponses({
            ...FULL_POST_RESPONSE,
            file: {},
            attachments: [{
                name: '766500144.mp4',
                deferred: true,
                temp_url: TEMP_HLS_URL,
                temp_download_url: TEMP_VIDEO_URL,
                temp_expires: '2026-12-09T00:00:00+00:00',
            }],
        });

        const resource = pawchive.resolve({
            kind: 'post', service: 'fanbox', creatorId: '2629698', postId: '12384631',
        });
        await pawchive.expand(resource);

        expect(resource.available).toBe(true);
        expect(resource.files).toHaveLength(2);
        const [attachment] = candidatesByRole(resource, 'attachment');
        expect(variantIds(attachment)).toEqual(['default']);
        expect(variantFile(attachment)).toMatchObject({
            kind: 'download',
            name: '766500144.mp4',
            path: '/d/997776fad9f2d84b/766500144.mp4',
            url: TEMP_VIDEO_URL,
        });
    });

    it('deferred 非图片附件仅有临时直链（temp_url）时直接使用', async () => {
        registerPostResponses({
            ...FULL_POST_RESPONSE,
            file: {},
            attachments: [{
                name: 'TUCA DONKA 4K YTS.mp4',
                deferred: true,
                temp_url: 'https://t1.pawchive.pw/f/4e726aef65d98295/TUCA%20DONKA%204K%20YTS.mp4?e=1794167008&s=d410f5e59d5c414f940430cb72882208',
                temp_expires: '2026-11-23T00:00:00+00:00',
            }],
        });

        const resource = pawchive.resolve({
            kind: 'post', service: 'fanbox', creatorId: '2629698', postId: '12384631',
        });
        await pawchive.expand(resource);

        expect(resource.files).toHaveLength(2);
        const [attachment] = candidatesByRole(resource, 'attachment');
        expect(variantUrls(attachment).default).toContain('t1.pawchive.pw/f/4e726aef65d98295/');
    });

    it('deferred 附件仅有HLS播放列表（m3u8）时跳过，视为不可用', async () => {
        registerPostResponses({
            ...FULL_POST_RESPONSE,
            file: {},
            attachments: [{
                name: '766500144.mp4',
                deferred: true,
                temp_url: TEMP_HLS_URL,
            }],
        });

        const resource = pawchive.resolve({
            kind: 'post', service: 'fanbox', creatorId: '2629698', postId: '12384631',
        });
        await pawchive.expand(resource);

        expect(resource.available).toBe(false);
        // 只剩文字内容候选，附件一个都产不出来
        expect(candidatesByRole(resource, 'attachment')).toHaveLength(0);
    });

    it('文字内容的两种格式都作为候选版本给出，不按偏好裁剪', async () => {
        registerPostResponses();

        const resource = pawchive.resolve({
            kind: 'post', service: 'fanbox', creatorId: '2629698', postId: '12384631',
        });
        await pawchive.expand(resource);

        const [content] = candidatesByRole(resource, 'content');
        expect(content.kind).toBe('save');
        expect(variantIds(content)).toEqual(['txt', 'html']);
        expect(variantFile(content, 'html')).toMatchObject({
            kind: 'save',
            name: 'content.html',
            path: '__internal_content__',
            data: '<pre><p>本文</p></pre>',
        });
        expect(variantFile(content, 'txt')).toMatchObject({
            kind: 'save',
            name: 'content.txt',
            data: '本文',
        });
    });

    it('非图片附件只有 default 版本，图片候选同时给出缩略图与原图', async () => {
        registerPostResponses();

        const resource = pawchive.resolve({
            kind: 'post', service: 'fanbox', creatorId: '2629698', postId: '12384631',
        });
        await pawchive.expand(resource);

        // 非图片附件（mp4）：只有 default，始终走原文件URL
        const [video] = candidatesByRole(resource, 'attachment');
        expect(variantIds(video)).toEqual(['default']);
        expect(variantUrls(video).default).toBe(`https://file.pawchive.pw/data${ VIDEO_PATH }`);
        // 图片附件（封面）：缩略图 + 原图
        const [cover] = candidatesByRole(resource, 'cover');
        expect(variantIds(cover)).toEqual(['thumbnail', 'original']);
    });

    it('策略层按「下载原图」偏好从候选版本中选定URL（适配器 + 策略层联动）', async () => {
        registerPostResponses();

        const resource = pawchive.resolve({
            kind: 'post', service: 'fanbox', creatorId: '2629698', postId: '12384631',
        });
        await pawchive.expand(resource);

        const capabilities = ['download', 'save'] as const;
        const preferences = (downloadOriginalImage: boolean) => ({
            textContent: 'html' as const,
            noCoverFile: false,
            downloadOriginalImage,
        });
        /** 把最终文件列表投影成便于比较的字符串（文字内容用文件名、下载文件用URL） */
        const summarize = (downloadOriginalImage: boolean) => resolveFiles(
            resource.files!,
            capabilities,
            preferences(downloadOriginalImage),
        ).selected.map(file => file.kind === 'download' ? file.url : file.name);

        expect(summarize(false)).toEqual([
            'content.html',
            `https://file.pawchive.pw/data${ VIDEO_PATH }`,
            `https://img.pawchive.pw/thumbnail/data${ COVER_THUMB_PATH }`,
        ]);
        expect(summarize(true)).toEqual([
            'content.html',
            `https://file.pawchive.pw/data${ VIDEO_PATH }`,
            `https://file.pawchive.pw/data${ COVER_PATH }`,
        ]);
    });

    it('API返回错误时expand抛错', async () => {
        __setResponse('https://pawchive.pw/api/v1/fanbox/user/2629698/post/12384631', 404, { error: 'Post not found.' });

        const resource = pawchive.resolve({
            kind: 'post', service: 'fanbox', creatorId: '2629698', postId: '12384631',
        });
        await expect(pawchive.expand(resource)).rejects.toThrow('Post not found.');
    });
});

describe('pawchive.assets', () => {
    it('thumbnail生成img子域缩略图URL', () => {
        expect(assets.thumbnail('/a/b.jpg'))
            .toBe('https://img.pawchive.pw/thumbnail/data/a/b.jpg');
    });

    it('thumbnail去掉新API路径首段的存储前缀，旧格式路径保持不变', () => {
        expect(assets.thumbnail(IMAGE_PATH))
            .toBe(`https://img.pawchive.pw/thumbnail/data${ IMAGE_THUMB_PATH }`);
        expect(assets.thumbnail('/d1/61/d161e16b12a71688036941ac4e93bd2779a0141c887048cd9b4cd88865cc3daa.mp4'))
            .toBe('https://img.pawchive.pw/thumbnail/data/d1/61/d161e16b12a71688036941ac4e93bd2779a0141c887048cd9b4cd88865cc3daa.mp4');
    });

    it('fullFileVariants：常规文件给出file子域URL（图片额外给出缩略图）', () => {
        expect(assets.fullFileVariants({ path: '/a/b.jpg' }, {} as any)).toEqual({
            thumbnail: 'https://img.pawchive.pw/thumbnail/data/a/b.jpg',
            original: 'https://file.pawchive.pw/data/a/b.jpg',
        });
        expect(assets.fullFileVariants({ path: VIDEO_PATH }, {} as any))
            .toEqual({ default: `https://file.pawchive.pw/data${ VIDEO_PATH }` });
    });

    it('fullFileVariants：preview_only 且无临时URL时只有缩略图版本（去掉存储前缀）', () => {
        expect(assets.fullFileVariants({ path: IMAGE_PATH, preview_only: true }, {} as any)).toEqual({
            thumbnail: `https://img.pawchive.pw/thumbnail/data${ IMAGE_THUMB_PATH }`,
        });
    });

    it('fullFileVariants：preview_only 且有临时URL时，original为临时URL', () => {
        expect(assets.fullFileVariants({ path: IMAGE_PATH, preview_only: true, temp_url: TEMP_IMAGE_URL }, {} as any))
            .toEqual({
                thumbnail: `https://img.pawchive.pw/thumbnail/data${ IMAGE_THUMB_PATH }`,
                original: TEMP_IMAGE_URL,
            });
    });

    it('fullFileVariants：无path/临时URL的延迟导入附件返回空对象', () => {
        expect(assets.fullFileVariants({ name: 'pending.mp4', deferred: true }, {} as any)).toEqual({});
    });
});

describe('pawchive.capabilities', () => {
    it('搜索最小长度为3', () => {
        expect(capabilities.searchMinLength).toBe(3);
    });

    describe('resolveTotalCount（探测全部作品总数）', () => {
        const creator = { service: 'fanbox', creatorId: '2629698' };

        /** 生成一页50条帖子响应 */
        function pageOf50() {
            return Array.from({ length: 50 }, (_, i) => ({
                id: String(1000 + i),
                user: creator.creatorId,
                service: creator.service,
                title: `Post ${i}`,
            }));
        }

        it('循环请求分页直到返回不足一页，累加计数', async () => {
            // 共120条：o=50返回满50条，o=100返回20条（<50）→ 探测结束
            __setResponse('https://pawchive.pw/api/v1/fanbox/user/2629698/posts?o=50', 200, pageOf50());
            __setResponse('https://pawchive.pw/api/v1/fanbox/user/2629698/posts?o=100', 200, pageOf50().slice(0, 20));

            const total = await capabilities.resolveTotalCount!({ ...creator, loaded: 50 });
            expect(total).toBe(120);
        });

        it('每探测完一页通过onProgress回调累计总数（渐进式更新）', async () => {
            // 共120条：o=50返回满50条，o=100返回20条
            __setResponse('https://pawchive.pw/api/v1/fanbox/user/2629698/posts?o=50', 200, pageOf50());
            __setResponse('https://pawchive.pw/api/v1/fanbox/user/2629698/posts?o=100', 200, pageOf50().slice(0, 20));

            const progress: number[] = [];
            const total = await capabilities.resolveTotalCount!({ ...creator, loaded: 50, onProgress: t => progress.push(t) });
            expect(total).toBe(120);
            // 每页探测完成回调一次：50页后累计100，末页20条后累计120
            expect(progress).toEqual([100, 120]);
        });

        it('总数恰好为整页时多请求一页发现空页', async () => {
            // 共100条：o=50返回满50条，o=100返回空 → 探测结束
            __setResponse('https://pawchive.pw/api/v1/fanbox/user/2629698/posts?o=50', 200, pageOf50());
            __setResponse('https://pawchive.pw/api/v1/fanbox/user/2629698/posts?o=100', 200, []);

            const total = await capabilities.resolveTotalCount!({ ...creator, loaded: 50 });
            expect(total).toBe(100);
        });

        it('探测遇到API错误时返回已累计数量', async () => {
            __setResponse('https://pawchive.pw/api/v1/fanbox/user/2629698/posts?o=50', 500, { error: 'Server Error' });

            const total = await capabilities.resolveTotalCount!({ ...creator, loaded: 50 });
            expect(total).toBe(50);
        });

        it('探测筛选后的总数时携带q参数', async () => {
            __setResponse('https://pawchive.pw/api/v1/fanbox/user/2629698/posts?o=50&q=live', 200, pageOf50().slice(0, 3));

            const total = await capabilities.resolveTotalCount!({ ...creator, loaded: 50, query: 'live' });
            expect(total).toBe(53);
        });
    });
});

describe('pawchive.hosts', () => {
    it('命中主域与子域，不命中其他站点', () => {
        expect(testChecker(pawchive.hosts)).toBe(true); // beforeEach已设location.host为pawchive.pw
        (globalThis as any).location.host = 'sub.pawchive.pw';
        expect(testChecker(pawchive.hosts)).toBe(true);
        (globalThis as any).location.host = 'kemono.cr';
        expect(testChecker(pawchive.hosts)).toBe(false);
        (globalThis as any).location.host = 'pawchive.pw';
    });
});
