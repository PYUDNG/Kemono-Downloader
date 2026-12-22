import { globalStorage } from '@/storage.js';
import { featureSupported } from './types/base/capabilities.js';
import type {
    DownloadPreferences,
    DownloadOptions,
    DroppedFile,
    FileCandidate,
    FileRole,
    FileSpec,
    FileVariant,
    FileVariantId,
} from './types/model.js';
import type { EngineCapability } from './types/base/capabilities.js';
import { extensionOfFileName } from './file-selection.js';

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
 * 有效偏好：引擎做不到的偏好按“不要”处理  
 * 设置页在这种情况下会禁用该项、并把选择框显示成“不下载”，用户看到的就是“不会有这个文件”；
 * 因此这里把它当作用户没要（`preference`），而不是报成能力问题——否则每篇帖子都会多一行“已跳过”
 * @param preferences 用户存储的偏好
 * @param capabilities 该任务所用引擎的能力
 */
export function effectivePreferences(
    preferences: DownloadPreferences,
    capabilities: readonly EngineCapability[],
): DownloadPreferences {
    if (featureSupported(capabilities, 'textContent')) return preferences;
    return { ...preferences, textContent: 'none' };
}

/**
 * 策略层：把候选列表收敛为最终要下载的文件  
 * - 先看用户偏好（要不要），再看引擎能力（能不能），最后选版本（哪个）；
 * - 若本次下载带了下载选项（如「只下载图片」），在偏好之后再按扩展名过滤；
 * - 顺序保持不变，文件任务的 `{P}` 编号基于最终列表；
 * - 被丢弃的候选连同原因返回，供 UI 提示。
 */
export function resolveFiles(
    candidates: readonly FileCandidate[],
    capabilities: readonly EngineCapability[],
    preferences: DownloadPreferences = readDownloadPreferences(),
    options?: DownloadOptions | null,
): { selected: FileSpec[]; dropped: DroppedFile[] } {
    const selected: FileSpec[] = [];
    const dropped: DroppedFile[] = [];
    const prefs = effectivePreferences(preferences, capabilities);

    for (const candidate of candidates) {
        // 只做版本选择，不构造文件内容；扩展名筛选必须按实际交付的那个版本判断：
        // 文字内容候选的 variants[0] 固定是 txt，但 textContent=html 时交付的是 content.html。
        const variant = selectVariant(candidate, prefs);
        const drop = (reason: DroppedFile['reason']) => dropped.push({
            // 丢弃提示只需要“用户能认出来的名字”：取实际会交付的版本名（无需构造文件内容）
            name: variant?.name ?? candidate.variants[0]?.name ?? '',
            role: candidate.role,
            reason,
        });

        // 1. 用户偏好：要不要（引擎做不到的项已在 effectivePreferences 里归为“不要”）
        if (candidate.role === 'content' && prefs.textContent === 'none') {
            drop('preference');
            continue;
        }
        if (candidate.role === 'cover' && prefs.noCoverFile) {
            drop('preference');
            continue;
        }

        // 2. 本次下载的下载选项：按扩展名筛选（属于用户本次的选择，静默丢弃）
        if (options?.extensions != null && variant) {
            const ext = extensionOfFileName(variant.name);
            if (!options.extensions.includes(ext)) {
                drop('preference');
                continue;
            }
        }

        // 3. 引擎能力：能不能（写入通道；版本之间不会改变通道，因此无需先构造版本）
        if (!capabilities.includes(candidate.kind)) {
            drop('engine-capability');
            continue;
        }

        // 4. 构造选中的版本（文字内容的格式、图片的原图/缩略图已在上面按偏好选定）
        if (!variant) {
            drop('variant-unavailable');
            continue;
        }

        selected.push(variant.create());
    }

    return { selected, dropped };
}
