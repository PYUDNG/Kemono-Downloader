import { globalStorage } from '@/storage.js';
import type { DownloadPreferences, DroppedFile, FileSpec } from './types/model.js';
import type { EngineCapability } from './types/base/capabilities.js';

export type { DownloadPreferences } from './types/model.js';

/**
 * 候选文件：站点适配器产出的“有什么”，策略层据此决定“要哪些”  
 * 角色（`FileSpec.role`）由适配器标注，策略层不做启发式猜测
 */
export type FileCandidate = FileSpec;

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
            name: candidate.name,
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

        // 2. 引擎能力：能不能（写入通道）
        if (!capabilities.includes(candidate.kind)) {
            drop('engine-capability');
            continue;
        }

        selected.push(candidate);
    }

    return { selected, dropped };
}
