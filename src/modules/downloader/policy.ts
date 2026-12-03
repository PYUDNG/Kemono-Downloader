import { globalStorage } from '@/storage.js';
import type {
    DownloadPreferences,
    DroppedFile,
    FileCandidate,
    FileRole,
    FileSpec,
    FileVariant,
    FileVariantId,
} from './types/model.js';
import type { EngineCapability } from './types/base/capabilities.js';

export type { DownloadPreferences, FileCandidate } from './types/model.js';

const storage = globalStorage.withKeys('downloader');

/**
 * 读取下载相关的用户偏好
 */
export function readDownloadPreferences(): DownloadPreferences {
    return {
        textContent: storage.get('textContent'),
        noCoverFile: storage.get('noCoverFile'),
        downloadOriginalImage: storage.get('downloadOriginalImage'),
    };
}

/**
 * 构造只有一个版本的候选（普通附件、视频、压缩包等没有偏好可选项的文件）
 * @param file 最终文件规格
 * @param role 文件角色（策略层据此解释用户偏好）
 */
export function singleCandidate(file: FileSpec, role?: FileRole): FileCandidate {
    return {
        role,
        kind: file.kind,
        variants: [{ id: 'default', name: file.name, create: () => file }],
    };
}

/**
 * 用户偏好希望选中的版本（按角色解释偏好）  
 * 只表达“优先想要哪个”，实际选中由{@link selectVariant}兜底
 */
function preferredVariant(role: FileRole | undefined, preferences: DownloadPreferences): FileVariantId {
    if (role === 'content') return preferences.textContent === 'html' ? 'html' : 'txt';
    if (role === 'attachment' || role === 'cover') {
        return preferences.downloadOriginalImage ? 'original' : 'thumbnail';
    }
    return 'default';
}

/**
 * 版本兜底顺序：偏好版本不可用时按此顺序退让  
 * 顺序保证“要原图但没有原图”退到缩略图，而视频这类只有`default`的候选总能命中
 */
const FALLBACK_VARIANTS: readonly FileVariantId[] = ['default', 'thumbnail', 'original', 'txt', 'html'];

/**
 * 从候选中选定一个版本  
 * 偏好版本 → 兜底顺序 → 候选自带的第一个版本
 */
function selectVariant(candidate: FileCandidate, preferences: DownloadPreferences): FileVariant | null {
    const preferred = preferredVariant(candidate.role, preferences);
    for (const id of [preferred, ...FALLBACK_VARIANTS]) {
        const found = candidate.variants.find(variant => variant.id === id);
        if (found) return found;
    }
    return candidate.variants[0] ?? null;
}

/**
 * 策略层：把候选列表收敛为最终要下载的文件  
 * - 先看用户偏好（要不要），再看引擎能力（能不能），最后选版本（哪个）；
 * - 顺序保持不变，文件任务的 `{P}` 编号基于最终列表；
 * - 被丢弃的候选连同原因返回，供 UI 提示。
 */
export function resolveFiles(
    candidates: readonly FileCandidate[],
    capabilities: readonly EngineCapability[],
    preferences: DownloadPreferences = readDownloadPreferences(),
): { selected: FileSpec[]; dropped: DroppedFile[] } {
    const selected: FileSpec[] = [];
    const dropped: DroppedFile[] = [];

    for (const candidate of candidates) {
        const drop = (reason: DroppedFile['reason']) => dropped.push({
            // 丢弃提示只需要“用户能认出来的名字”：取第一个版本的文件名（无需构造文件内容）
            name: candidate.variants[0]?.name ?? '',
            role: candidate.role,
            reason,
        });

        // 1. 用户偏好：要不要
        if (candidate.role === 'content' && preferences.textContent === 'none') {
            drop('preference');
            continue;
        }
        if (candidate.role === 'cover' && preferences.noCoverFile) {
            drop('preference');
            continue;
        }

        // 2. 引擎能力：能不能（写入通道；版本之间不会改变通道，因此无需先构造版本）
        if (!capabilities.includes(candidate.kind)) {
            drop('engine-capability');
            continue;
        }

        // 3. 选版本：文字内容的格式、图片的原图/缩略图（只构造被选中的那个）
        const variant = selectVariant(candidate, preferences);
        if (!variant) {
            drop('variant-unavailable');
            continue;
        }

        selected.push(variant.create());
    }

    return { selected, dropped };
}
