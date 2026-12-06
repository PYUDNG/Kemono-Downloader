/**
 * 下载目录写权限探测
 *
 * 浏览器记录的 `granted` 不代表磁盘真的可写：目录被移动/删除、卷被挂载为只读、
 * 系统级授权被收回时，`queryPermission` 仍然返回 `granted`，只有真正落盘才会失败。
 * 大文件往往要下载几分钟甚至更久，等到 `close()` 才发现写不进去代价太大，
 * 所以在传输开始前先做一次极小的真实写入。
 */

/** 探测文件名前缀；加随机后缀避免与用户的文件重名 */
const PROBE_PREFIX = '.kemono-write-probe-';

/**
 * 在指定目录里真实写入一个探测文件再删掉，确认“确实能写”  
 *
 * 覆盖创建文件、创建写入流（浏览器会在同目录建立交换文件）、写入、提交（`close`）、删除：
 * 只读卷通常在“建交换文件”或“提交”这两步暴露，这两步都包含在内。  
 *
 * 任一步失败都以原始异常拒绝（`DOMException` 交由 `classifyError` 归类为
 * `permission` / `fs` / `quota`）；删除探测文件失败不算探测失败，避免把
 * “能写但不能删”误判成不可写。
 */
export async function verifyDirectoryWritable(dirHandle: FileSystemDirectoryHandle): Promise<void> {
    const name = `${PROBE_PREFIX}${Math.random().toString(36).slice(2, 8)}`;

    try {
        const fileHandle = await dirHandle.getFileHandle(name, { create: true });
        const writable = await fileHandle.createWritable({ keepExistingData: false });

        // 分别捕获写入与提交的错误：写入失败后仍要 close 释放句柄，
        // 但不能让 close 的异常盖掉写入阶段的原始原因
        let failure: unknown;
        try {
            await writable.write(new Uint8Array([0]));
        } catch (err) {
            failure = err;
        }
        try {
            // close 是真正提交（重命名交换文件）的时刻
            await writable.close();
        } catch (err) {
            failure ??= err;
        }
        if (failure) throw failure;
    } finally {
        await dirHandle.removeEntry(name).catch(() => { });
    }
}
