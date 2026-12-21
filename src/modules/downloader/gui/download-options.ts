import { reactive } from 'vue';
import type {
    DownloadOptions,
    FileCategory,
    FilePreviewItem,
} from '../types/model.js';
import {
    applyRememberedSelection,
    captureRememberedSelection,
    categoryOfExtension,
    readRememberedSelection,
    saveRememberedSelection,
    summarizePreview,
    type PreviewSummary,
} from '../file-selection.js';

/**
 * 「下载选项」弹窗的入参  
 * 站点流程根据本次下载的数据生成文件预览，弹窗只负责展示与选择，不认识站点
 */
export interface DownloadOptionsRequest {
    /** 本次下载涉及的文件预览（名字+角色） */
    items: readonly FilePreviewItem[];
}

/**
 * 「下载选项」弹窗的全局状态（单例）  
 * 主列表/详情是两个 Vue App，这里只挂一份，由 app.vue 里的 DownloadOptionsDialog 渲染
 */
export const downloadOptions = reactive({
    visible: false,
    summary: { extensions: [], total: 0 } as PreviewSummary,
    presentExts: [] as string[],
    selectedExts: [] as string[],
    /** 用户是否动过选择（没动过时确认下载保留原来的「上次选择」意图） */
    touched: false,
});

let resolveRequest: ((result: DownloadOptions | null) => void) | null = null;

/**
 * 打开「下载选项」弹窗，等待用户确认/取消  
 * 确认返回本次下载的选项；取消/关闭返回 null
 */
export function openDownloadOptions(request: DownloadOptionsRequest): Promise<DownloadOptions | null> {
    // 上一次未结束的请求直接作废
    resolveRequest?.(null);
    resolveRequest = null;

    const summary = summarizePreview(request.items);
    const presentExts = summary.extensions.map(stat => stat.ext);
    const memory = readRememberedSelection();
    const selected = applyRememberedSelection(memory, presentExts);

    downloadOptions.summary = summary;
    downloadOptions.presentExts = presentExts;
    downloadOptions.selectedExts = selected;
    downloadOptions.touched = false;
    downloadOptions.visible = true;

    return new Promise<DownloadOptions | null>(resolve => {
        resolveRequest = resolve;
    });
}

/** 选中的扩展名（保持 presentExts 的顺序） */
function setSelected(next: Iterable<string>): void {
    const set = new Set(next);
    downloadOptions.selectedExts = downloadOptions.presentExts.filter(ext => set.has(ext));
    downloadOptions.touched = true;
}

/** 切换某个类型（该类型下出现的扩展名整体全选/取消） */
export function toggleDownloadCategory(category: FileCategory): void {
    const affected = downloadOptions.presentExts.filter(ext => categoryOfExtension(ext) === category);
    const selected = new Set(downloadOptions.selectedExts);
    const allSelected = affected.length > 0 && affected.every(ext => selected.has(ext));
    for (const ext of affected) {
        if (allSelected) selected.delete(ext);
        else selected.add(ext);
    }
    setSelected(selected);
}

/** 切换单个扩展名 */
export function toggleDownloadExtension(ext: string): void {
    const selected = new Set(downloadOptions.selectedExts);
    if (selected.has(ext)) selected.delete(ext);
    else selected.add(ext);
    setSelected(selected);
}

/** 全选 */
export function selectAllDownloadTypes(): void {
    setSelected(downloadOptions.presentExts);
}

/** 清空 */
export function clearDownloadSelection(): void {
    setSelected([]);
}

/**
 * 确认下载  
 * - 用户动过选择：把本次选择记为「上次选择」（全选则清除记忆）
 * - 没动过：保留原来的「上次选择」意图（比如上次选图片、本次只有图片，不清掉图片的偏好）
 * - 选中的正好是本次全部 → 返回 `extensions: null`（不限），避免扩展名清单漏掉实际才出现的类型
 */
export function confirmDownloadOptions(): void {
    const { selectedExts, presentExts, touched } = downloadOptions;
    if (touched) {
        saveRememberedSelection(captureRememberedSelection(selectedExts, presentExts));
    }

    const allSelected = presentExts.length > 0 && presentExts.every(ext => selectedExts.includes(ext));
    finish(allSelected ? { extensions: null } : { extensions: [...selectedExts] });
}

/** 取消/关闭：不改动「上次选择」，返回 null */
export function cancelDownloadOptions(): void {
    finish(null);
}

function finish(result: DownloadOptions | null): void {
    const resolve = resolveRequest;
    resolveRequest = null;
    downloadOptions.visible = false;
    resolve?.(result);
}
