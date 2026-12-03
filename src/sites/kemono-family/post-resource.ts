import { v4 as uuid } from 'uuid';
import { Queue } from '@/utils/main.js';
import { apiErrorStatus, isErrorResponse } from '@/modules/api/main.js';
import { TransportError } from '@/utils/types/errors.js';
import { formatContentHTML, formatContentText } from '@/modules/downloader/utils/main.js';
import type { FileItem, PostInfo } from './api-types/common.js';
import type { PostApiResponse } from './api-types/post.js';
import type {
    FileCandidate,
    FileRole,
    FileSpec,
    FileVariant,
    FileVariantId,
    Resource,
    ResourceMeta,
} from '@/modules/downloader/types/model.js';
import type { DownloadRequest } from '../types.js';
import type { KemonoFamilyDeps } from './types.js';

/**
 * Kemono系站点全局共享API访问队列（限制并发与频率）
 */
const queueApi = new Queue({
    max: 3,
    sleep: 500,
});

/**
 * 下载意图解析工厂  
 * Kemono系站点的资源语义一致：post（单帖）与 batch（合集，子项递归解析）
 */
export function createPostsResolver(): (request: DownloadRequest) => Resource {
    function resolve(request: DownloadRequest): Resource {
        switch (request.kind) {
            case 'post': {
                const { service, creatorId, postId } = request as Extract<DownloadRequest, { kind: 'post' }>;
                return {
                    id: postId,
                    type: 'post',
                    name: null,
                    meta: {},
                    source: { service, creatorId, postId },
                };
            }
            case 'batch': {
                const { name, requests } = request as Extract<DownloadRequest, { kind: 'batch' }>;
                return {
                    id: 'batch-' + uuid(),
                    type: 'posts',
                    name,
                    meta: {},
                    children: requests.map(resolve),
                };
            }
            default:
                throw new Error(`unsupported request kind: ${ request.kind }`);
        }
    }
    return resolve;
}

/**
 * 根据帖子与创作者API数据构建文件名模板meta（推荐词汇表）
 */
export function buildPostMeta(data: PostApiResponse, creator: { name: string }): ResourceMeta {
    const post = data.post;
    const dateText = post.published;
    const date = dateText ? new Date(dateText) : null;
    return {
        PostID: post.id,
        CreatorID: post.user,
        Service: post.service,
        Title: post.title,
        Creator: creator.name,
        Year: date?.getFullYear() ?? null,
        Month: date ? date.getMonth() + 1 : null,
        Date: date?.getDate() ?? null,
        Hour: date?.getHours() ?? null,
        Minute: date?.getMinutes() ?? null,
        Second: date?.getSeconds() ?? null,
        Timestamp: date?.getTime() ?? null,
        TimeText: date?.toLocaleString() ?? null,
    };
}

/**
 * 从文件信息中解析保存时使用的文件名  
 * 优先使用`name`；缺失时回退到`path`/下载URL的basename（URL可能经过百分号编码）
 */
function resolveFileName(file: Partial<FileItem>, url: string): string | null {
    const source = file.name ?? file.path;
    if (source) return source.substring(source.lastIndexOf('/') + 1);

    try {
        const pathname = new URL(url).pathname;
        const basename = pathname.substring(pathname.lastIndexOf('/') + 1);
        return decodeURIComponent(basename) || null;
    } catch {
        return null;
    }
}

/**
 * 文件在服务器上的原始路径  
 * 延迟导入的附件没有`path`，使用下载URL的pathname代替（仅用于文件名模板的`Name`兜底）
 */
function resolveFilePath(file: Partial<FileItem>, url: string): string {
    if (file.path) return file.path;
    try {
        return new URL(url).pathname;
    } catch {
        return url;
    }
}

/**
 * 下载候选的版本构造顺序  
 * 只保证产出顺序确定；选哪个版本由策略层按用户偏好决定
 */
const DOWNLOAD_VARIANT_ORDER = ['default', 'thumbnail', 'original'] as const;

/**
 * 构建单个下载候选  
 * 站点只提供可用版本的URL，不做“原图还是缩略图”的选择（那是策略层的事）；
 * 当前无法获得任何下载地址时（如延迟导入附件仍在处理中）返回`null`
 * @param family 站点家族依赖
 * @param file 文件信息
 * @param data 帖子API数据
 * @param role 文件角色
 */
function buildDownloadCandidate(
    family: KemonoFamilyDeps,
    file: Partial<FileItem>,
    data: PostApiResponse,
    role: FileRole,
): FileCandidate | null {
    const urls = family.assets.fullFileVariants(file, data);
    const variants: FileVariant[] = [];

    for (const id of DOWNLOAD_VARIANT_ORDER) {
        const url = urls[id];
        if (!url) continue;
        const name = resolveFileName(file, url);
        if (!name) continue;
        // 每个版本各自解析文件名/路径：不同版本的URL可能推导出不同的basename
        const spec: FileSpec = {
            kind: 'download',
            name,
            path: resolveFilePath(file, url),
            url,
        };
        variants.push({ id, name, create: () => spec });
    }

    if (!variants.length) return null;
    return { role, kind: 'download', variants };
}

/** 文字内容文件的内部路径（不落到站点目录结构里） */
const CONTENT_PATH = '__internal_content__';

/**
 * 文字内容候选：两种格式都交上来，由策略层按`textContent`偏好选一个  
 * 版本内容惰性构造：只有被选中的格式才会真正格式化（txt转换需要一次DOM解析）
 * @param sourceHTML 帖子原始html
 */
function buildContentCandidate(sourceHTML: string): FileCandidate {
    const make = (id: FileVariantId, name: string, format: (html: string) => string): FileVariant => ({
        id,
        name,
        create: () => ({
            kind: 'save',
            name,
            path: CONTENT_PATH,
            data: format(sourceHTML),
        }),
    });

    return {
        role: 'content',
        kind: 'save',
        variants: [
            make('txt', 'content.txt', formatContentText),
            make('html', 'content.html', formatContentHTML),
        ],
    };
}

/**
 * 展开帖子资源（Kemono系站点通用）  
 * 拉取帖子+创作者数据，构建meta与文件候选列表  
 * 站点差异（文件URL等）通过`family`依赖传入；文件可用性由API逐文件标记
 * （`preview_only`/`deferred`等），无任何可用版本的文件会被跳过
 */
export async function expandPostResource(
    family: KemonoFamilyDeps,
    resource: Resource,
    signal?: AbortSignal,
): Promise<void> {
    // 合集：子资源各自展开，无需处理
    if (resource.type === 'posts') return;
    if (resource.type !== 'post')
        throw new Error(`unsupported resource type: ${ resource.type }`);

    const source = resource.source as { service: string; creatorId: string; postId: string };

    // 排队访问API，获取帖子数据
    const data = await queueApi.enqueue(() => family.api.post(source as PostInfo, signal), signal);
    if (isErrorResponse(data)) {
        const status = (data as Record<symbol, number | undefined>)[apiErrorStatus];
        throw new TransportError('http', data.error, {
            status,
            retryable: status !== undefined && status >= 500,
        });
    }

    // 获取创作者数据（文件名模板需要）
    const creator = await queueApi.enqueue(() => family.api.profile({
        service: source.service,
        creatorId: source.creatorId,
    }, signal), signal);
    if (isErrorResponse(creator)) {
        const status = (creator as Record<symbol, number | undefined>)[apiErrorStatus];
        throw new TransportError('http', creator.error, {
            status,
            retryable: status !== undefined && status >= 500,
        });
    }

    // 名称与meta
    resource.name = data.post.title;
    resource.meta = buildPostMeta(data, creator);

    // 文件候选列表
    const candidates: FileCandidate[] = [];
    // 参与判定的附件/封面数量，以及其中至少有一个可用版本的
    let attempted = 0;
    let downloadable = 0;

    // 文字内容（插入到最前面；内容未完整导入的帖子同样提供完整文字，可保存）
    // 适配器只给出两种格式的候选，是否保留、用哪个格式由策略层按用户偏好 + 引擎能力决定
    // 完全没有文字的帖子（纯文件帖）不产生内容候选——这是站点事实，与偏好无关
    const sourceHTML = data.post.content ?? '';
    if (sourceHTML) candidates.unshift(buildContentCandidate(sourceHTML));

    // 文件（附件 + 封面）
    for (const file of data.post.attachments) {
        attempted++;
        const candidate = buildDownloadCandidate(family, file, data, 'attachment');
        if (candidate) {
            candidates.push(candidate);
            downloadable++;
        }
    }

    // 封面图：是否下载由策略层按用户偏好决定（cover 角色）
    const cover = data.post.file;
    if (cover?.path || cover?.temp_url || cover?.temp_download_url) {
        attempted++;
        const candidate = buildDownloadCandidate(family, cover, data, 'cover');
        if (candidate) {
            candidates.push(candidate);
            downloadable++;
        }
    }

    resource.files = candidates;
    // 附件/封面全都拿不到可用版本时才视为“仅预览”资源（与用户偏好无关：可用性是站点事实）
    resource.available = attempted === 0 || downloadable > 0;
}
