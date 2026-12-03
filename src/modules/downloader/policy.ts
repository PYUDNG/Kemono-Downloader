import { globalStorage } from '@/storage.js';
import type { FileSpec } from './types/model.js';
import type { EngineCapability } from './types/base/capabilities.js';

/**
 * 候选文件：站点适配器产出的“有什么”，策略层据此决定“要哪些”  
 * 角色（{@link FileRole}）由适配器标注，已包含在 {@link FileSpec} 中
 */
export type FileCandidate = FileSpec;

/**
 * 影响“要哪些文件”的用户偏好  
 * 与引擎能力无关；下载器能力只决定“能不能”
 */
export interface DownloadPreferences {
    textContent: 'none' | 'txt' | 'html';
    noCoverFile: boolean;
    downloadOriginalImage: boolean;
}

/** 候选被丢弃的原因 */
export type DropReason = 'preference' | 'engine-capability';

export interface DroppedFile {
    candidate: FileCandidate;
    reason: DropReason;
}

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
 * 策略层：把候选列表收敛为最终要下载的文件  
 * - 先看用户偏好（要不要），再看引擎能力（能不能），两者都过才保留；
 * - 顺序保持不变，{@link FileTask} 的 `{P}` 编号基于最终列表；
 * - 被丢弃的候选连同原因返回，供 UI 提示（当前仅记录，UI 反馈待接入）。
 */
export function resolveFiles(
    candidates: readonly FileCandidate[],
    capabilities: readonly EngineCapability[],
    preferences: DownloadPreferences = readDownloadPreferences(),
): { selected: FileSpec[]; dropped: DroppedFile[] } {
    const selected: FileSpec[] = [];
    const dropped: DroppedFile[] = [];

    for (const candidate of candidates) {
        // 1. 用户偏好：要不要
        if (candidate.role === 'content' && preferences.textContent === 'none') {
            dropped.push({ candidate, reason: 'preference' });
            continue;
        }
        if (candidate.role === 'cover' && preferences.noCoverFile) {
            dropped.push({ candidate, reason: 'preference' });
            continue;
        }

        // 2. 引擎能力：能不能（写入通道）
        if (!capabilities.includes(candidate.kind)) {
            dropped.push({ candidate, reason: 'engine-capability' });
            continue;
        }

        selected.push(candidate);
    }

    return { selected, dropped };
}
