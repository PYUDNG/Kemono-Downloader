import type { DownloadPreferences, FilePreviewItem } from '@/modules/downloader/types/model.js';
import type { FileItem } from './api-types/common.js';
import type { PostApiResponse } from './api-types/post.js';
import type { PostsApiItem } from './api-types/posts.js';

/**
 * 「下载选项」面板的预览文件  
 * 只根据已拿到的 API 数据估算（文件是否真的可下载以展开时的候选为准），用于按类型统计
 */

/**
 * 取预览用的文件名  
 * 与 `post-resource.ts` 的 `resolveFileName` 规则一致：优先 `name`/`path` 的 basename，
 * 没有时回退到临时 URL 的 basename
 */
function previewFileName(file: Partial<FileItem>): string | null {
    const source = file.name ?? file.path;
    if (source) return source.substring(source.lastIndexOf('/') + 1) || null;

    for (const url of [file.temp_download_url, file.temp_url]) {
        if (!url) continue;
        try {
            const basename = new URL(url).pathname.split('/').pop();
            if (basename) return decodeURIComponent(basename);
        } catch {
            // URL 解析失败就忽略这个候选
        }
    }
    return null;
}

/**
 * 附件 + 封面（按用户偏好排除不下载的封面）
 */
function previewAttachments(
    attachments: readonly Partial<FileItem>[],
    cover: Partial<FileItem> | undefined,
    preferences: DownloadPreferences,
): FilePreviewItem[] {
    const items: FilePreviewItem[] = [];
    for (const attachment of attachments) {
        const name = previewFileName(attachment);
        if (name) items.push({ name, role: 'attachment' });
    }

    // 与 post-resource 的候选生成保持一致：只有带可下载信息的封面才算
    if (
        !preferences.noCoverFile
        && cover
        && (cover.path || cover.temp_url || cover.temp_download_url)
    ) {
        const name = previewFileName(cover);
        if (name) items.push({ name, role: 'cover' });
    }
    return items;
}

/**
 * 帖子详情 API → 预览文件（含文字内容）  
 * 文字内容的扩展名跟随「同时下载文字内容」的设置
 */
export function previewItemsFromPost(data: PostApiResponse, preferences: DownloadPreferences): FilePreviewItem[] {
    const post = data.post;
    const items = previewAttachments(post.attachments ?? [], post.file, preferences);
    if (preferences.textContent !== 'none' && post.content) {
        items.unshift({ name: `content.${preferences.textContent}`, role: 'content' });
    }
    return items;
}

/**
 * 帖子列表 API 的条目 → 预览文件  
 * 列表接口没有 `content`，只有 `substring` 摘要；有摘要就估算为“有这个文字内容文件”（预计值）
 */
export function previewItemsFromPostsItem(item: PostsApiItem, preferences: DownloadPreferences): FilePreviewItem[] {
    const items = previewAttachments(item.attachments ?? [], item.file, preferences);
    if (preferences.textContent !== 'none' && item.substring) {
        items.unshift({ name: `content.${preferences.textContent}`, role: 'content' });
    }
    return items;
}
