import { globalStorage } from '@/storage.js';
import type {
    FileCategory,
    FilePreviewItem,
    RememberedDownloadOptions,
} from './types/model.js';

/**
 * 「下载类型」快捷选项：按扩展名归并的类别 → 扩展名表  
 * 只用于把出现的扩展名归组、快选；最终筛选仍以扩展名集合为准（未在表里的扩展名归入 other）
 */
export const FILE_CATEGORY_EXTENSIONS: Readonly<Record<FileCategory, readonly string[]>> = {
    image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif', 'jfif', 'heic', 'heif', 'tif', 'tiff', 'ico'],
    video: ['mp4', 'webm', 'mkv', 'mov', 'avi', 'm4v', 'flv', 'wmv', 'mpg', 'mpeg', 'ts', 'm2ts', '3gp', 'ogv'],
    audio: ['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac', 'opus', 'wma', 'aiff', 'mid', 'midi'],
    archive: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'tgz', 'tbz2', 'txz', 'zst', 'lz4', 'cab', 'iso'],
    text: ['txt', 'md', 'html', 'htm', 'json', 'csv', 'xml', 'yaml', 'yml', 'log', 'srt', 'vtt'],
    other: [],
};

/** 类别展示顺序（同「下载类型」面板按钮顺序） */
export const FILE_CATEGORIES: readonly FileCategory[] = [
    'image', 'video', 'audio', 'archive', 'text', 'other',
];

/**
 * 取文件名的扩展名（小写、不含点）  
 * 无扩展名（或只有点号前缀）时返回空字符串
 */
export function extensionOfFileName(name: string): string {
    const slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
    const basename = name.substring(slash + 1);
    const dot = basename.lastIndexOf('.');
    if (dot <= 0) return '';
    return basename.substring(dot + 1).toLowerCase();
}

/** 扩展名 → 类别（不在任何扩展名表里的归为 other） */
export function categoryOfExtension(ext: string): FileCategory {
    const normalized = ext.toLowerCase();
    for (const category of FILE_CATEGORIES) {
        if (FILE_CATEGORY_EXTENSIONS[category].includes(normalized)) return category;
    }
    return 'other';
}

/** 预览统计里的单个扩展名 */
export interface ExtensionStat {
    ext: string;
    count: number;
    category: FileCategory;
}

/** 一次下载的预览统计（「下载选项」面板展示用） */
export interface PreviewSummary {
    /** 出现的扩展名（按类别、然后数量从多到少排序） */
    extensions: ExtensionStat[];
    /** 文件总数（预计） */
    total: number;
}

/**
 * 把预览文件按扩展名汇总  
 * 没有扩展名的文件归到扩展名 `''`（面板显示为“无扩展名”）
 */
export function summarizePreview(items: readonly FilePreviewItem[]): PreviewSummary {
    const counts = new Map<string, number>();
    for (const item of items) {
        const ext = extensionOfFileName(item.name);
        counts.set(ext, (counts.get(ext) ?? 0) + 1);
    }

    const extensions: ExtensionStat[] = [...counts.entries()].map(([ext, count]) => ({
        ext,
        count,
        category: categoryOfExtension(ext),
    }));

    extensions.sort((a, b) => {
        const byCategory = FILE_CATEGORIES.indexOf(a.category) - FILE_CATEGORIES.indexOf(b.category);
        if (byCategory !== 0) return byCategory;
        if (a.count !== b.count) return b.count - a.count;
        return a.ext.localeCompare(b.ext);
    });

    return {
        extensions,
        total: items.length,
    };
}

/**
 * 把本次选择记为「上次选择」  
 * - 所有出现的扩展名都被选中 → `null`（不限，不必记忆）
 * - 某类别下出现的扩展名全选 → 只记类别（下次该类别新增的扩展名也能沿用）
 * - 其余选中的扩展名逐个记
 * @param selected 选中的扩展名
 * @param present 本次出现的全部扩展名
 */
export function captureRememberedSelection(
    selected: readonly string[],
    present: readonly string[],
): RememberedDownloadOptions | null {
    const presentSet = new Set(present);
    const selectedSet = new Set(selected.filter(ext => presentSet.has(ext)));
    if (present.every(ext => selectedSet.has(ext))) return null;

    const categories: FileCategory[] = [];
    const extensions: string[] = [];
    for (const category of FILE_CATEGORIES) {
        const inCategory = present.filter(ext => categoryOfExtension(ext) === category);
        if (inCategory.length === 0) continue;
        const on = inCategory.filter(ext => selectedSet.has(ext));
        if (on.length === inCategory.length) categories.push(category);
        else extensions.push(...on);
    }
    return { categories, extensions };
}

/**
 * 把上次选择与本次出现的扩展名取交集  
 * 交集为空 → 退回全部，避免出现“0 个文件”的死局
 */
export function applyRememberedSelection(
    memory: RememberedDownloadOptions | null | undefined,
    present: readonly string[],
): string[] {
    if (!memory) return [...present];
    if (memory.categories.length === 0 && memory.extensions.length === 0) {
        return [...present];
    }

    const presentSet = new Set(present);
    const chosen = new Set<string>();

    for (const category of memory.categories) {
        const inCategory = present.filter(ext => categoryOfExtension(ext) === category);
        for (const ext of inCategory) chosen.add(ext);
    }
    for (const ext of memory.extensions) {
        if (presentSet.has(ext)) chosen.add(ext);
    }

    if (chosen.size === 0) {
        return [...present];
    }
    return present.filter(ext => chosen.has(ext));
}

const storage = globalStorage.withKeys('downloader');

/** 设置项：是否记住上次的下载选项（默认开启；关闭时既不读取也不写入） */
export function shouldRememberDownloadOptions(): boolean {
    return storage.get('rememberDownloadOptions', true);
}

/** 校验并归一化存储里的「上次下载选项」；未知类别/非字符串丢弃 */
function parseRememberedSelection(rawValue: unknown): RememberedDownloadOptions | null {
    const raw = rawValue as Partial<RememberedDownloadOptions> | null;
    if (!raw || typeof raw !== 'object') return null;

    const categories = Array.isArray(raw.categories)
        ? raw.categories.filter((c): c is FileCategory => (FILE_CATEGORIES as readonly unknown[]).includes(c))
        : [];
    const extensions = Array.isArray(raw.extensions)
        ? raw.extensions.filter((e): e is string => typeof e === 'string')
        : [];

    if (categories.length === 0 && extensions.length === 0) return null;
    return { categories, extensions };
}

/**
 * 读取「上次下载选项」  
 * 关闭「记住上次的下载选项」时直接视为没有记忆（不删除已存记录）
 */
export function readRememberedSelection(): RememberedDownloadOptions | null {
    if (!shouldRememberDownloadOptions()) return null;

    return parseRememberedSelection(storage.get('lastDownloadOptions'));
}

/**
 * 写入「上次下载选项」；传 null 清除记忆（= 上次选的是全部/不限）  
 * 关闭「记住上次的下载选项」时不写入，也不动已有记录
 */
export function saveRememberedSelection(memory: RememberedDownloadOptions | null): void {
    if (!shouldRememberDownloadOptions()) return;
    if (!memory || (memory.categories.length === 0 && memory.extensions.length === 0)) {
        storage.has('lastDownloadOptions') && storage.delete('lastDownloadOptions');
        return;
    }
    storage.set('lastDownloadOptions', memory);
}
