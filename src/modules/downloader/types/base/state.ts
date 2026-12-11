import type { Status, TaskError, TaskLike, TaskRuntimeState } from '../model.js';

/**
 * 视为“活动”的任务状态
 */
export const ACTIVE_STATUSES: ReadonlySet<Status> = new Set<Status>(['init', 'queue', 'ongoing']);

/**
 * 任务是否已经 settle（完成或取消），用于 restart/run 跳过
 */
export function isSettled(task: TaskLike): boolean {
    return task.progress.status === 'complete' || task.progress.status === 'aborted';
}

/**
 * 子级中是否存在可暂停/正在暂停的任务  
 * 用于避免“全部已完成时点暂停”显示成 paused
 */
function hasPausableChild(children: readonly TaskLike[]): boolean {
    return children.some(child =>
        child.progress.status === 'paused' || ACTIVE_STATUSES.has(child.progress.status));
}

/**
 * 容器状态派生（唯一真源）  
 * 顺序即优先级；不要在别处再写容器的 status
 */
export function deriveContainerStatus(
    state: TaskRuntimeState,
    children: readonly TaskLike[],
): Status {
    // 根级取消是粘性的，直到 restart
    if (state.intent === 'abort') return 'aborted';

    // 容器自身 expand 失败（不能因为 0 子任务就判成 complete）
    if (state.phase === 'failed' || state.error) return 'error';

    // 收尾工作（例如把文件打包成一个压缩包）：语义由下载器决定，框架只负责呈现
    if (state.finalizing) return 'finalizing';

    if (state.phase === 'init') return 'init';
    if (state.phase === 'expanding') return 'ongoing';

    // 用户点了暂停：立即反馈；全部已完成时不误显示暂停；子任务已出错时错误优先
    if (
        state.intent === 'pause'
        && hasPausableChild(children)
        && !children.some(child => child.progress.status === 'error')
    ) return 'paused';

    // 展开完成但尚未 run：不能判成 complete
    if (!state.started) return 'queue';

    // 活动优先于 error：还有下载时不要提前跳到 error tab
    if (children.some(child => ACTIVE_STATUSES.has(child.progress.status))) return 'ongoing';
    if (children.some(child => child.progress.status === 'error')) return 'error';
    if (children.some(child => child.progress.status === 'paused')) return 'paused';

    return 'complete';
}

/**
 * 取任务树的根任务
 * @param task 任务
 */
export function getRootTask(task: TaskLike): TaskLike {
    let node: TaskLike = task;
    while (node.parent) node = node.parent;
    return node;
}

/**
 * 任务（或它所在的下载任务）是否正在「打包成一个文件交付」  
 * 只看根任务上的标记：子任务自己没有这个标记，但同样不能改绑
 * @param task 任务
 */
export function isBundledDelivery(task: TaskLike): boolean {
    let node: TaskLike | null = task;
    while (node) {
        if (node.state.bundled) return true;
        node = node.parent ?? null;
    }
    return false;
}

/**
 * 递归判断任务子树里是否有待触发的自动重试  
 * 用于标题标记/关闭守护：退避期间任务仍是 error，但实际处于“重试中”
 */
export function hasPendingRetry(task: TaskLike): boolean {
    if (task.state.retrying || task.state.retryAt !== null) return true;
    return task.subTasks.some(hasPendingRetry);
}

/**
 * 递归取第一个仍然有效的错误（优先自身错误，再按子任务顺序）  
 * 已取消的任务可能保留取消前的错误，不能继续当成失败
 */
export function firstError(task: TaskLike): TaskError | null {
    if (task.progress.status === 'aborted') return null;
    if (task.state.error) return task.state.error;
    for (const child of task.subTasks) {
        const error = firstError(child);
        if (error) return error;
    }
    return null;
}

/**
 * 递归判断任务子树里是否至少有一个可重试错误  
 * 多子任务报错时，不能用第一个错误决定整棵树是否显示重试按钮
 */
export function hasRetryableError(task: TaskLike): boolean {
    if (task.progress.status === 'aborted') return false;
    if (task.state.error?.retryable) return true;
    return task.subTasks.some(hasRetryableError);
}

/**
 * 递归收集 error 叶子；容器自身 expand 失败时容器本身也算一个目标
 */
export function collectErrorLeaves(task: TaskLike, out: TaskLike[] = []): TaskLike[] {
    if (task.type === 'file') {
        if (task.progress.status === 'error') out.push(task);
        return out;
    }
    for (const child of task.subTasks) collectErrorLeaves(child, out);
    return out;
}

/**
 * 收集“需要重试的节点”，与根任务当前状态无关  
 * - 文件叶子：`status === 'error'`
 * - 容器：自身 expand 失败（`phase === 'failed'`）时整棵交给它重新展开，不再下钻旧子树
 * - 仍在下传/展开中的容器：继续向下找，能救的先救
 */
export function collectRetryTargets(task: TaskLike, out: TaskLike[] = []): TaskLike[] {
    // 取消前的错误不能当成待重试项
    if (task.progress.status === 'aborted') return out;

    if (task.type === 'file') {
        if (task.progress.status === 'error') out.push(task);
        return out;
    }

    if (task.state.phase === 'failed' || task.state.error) {
        out.push(task);
        return out;
    }

    for (const child of task.subTasks) collectRetryTargets(child, out);
    return out;
}

/**
 * 收集子树里所有文件叶子（含未失败的），用于重试后的结果结算
 */
export function collectFileLeaves(task: TaskLike, out: TaskLike[] = []): TaskLike[] {
    if (task.type === 'file') {
        out.push(task);
        return out;
    }
    for (const child of task.subTasks) collectFileLeaves(child, out);
    return out;
}

/**
 * 收集“展开失败且没有文件叶子”的容器（含嵌套）  
 * 这种情况没有文件可以计数，只能把任务本身当成 1 个单元
 */
function collectFailedContainers(node: TaskLike, out: TaskLike[]): void {
    if (node.type === 'file') return;

    if (node.state.phase === 'failed' || node.state.error) {
        if (collectFileLeaves(node).length === 0) out.push(node);
        return;
    }

    for (const child of node.subTasks) collectFailedContainers(child, out);
}

/**
 * 一个重试目标对应的“下载单元”  
 * - 文件：自己
 * - 展开失败的容器：展开成功后按其文件叶子计；仍失败（没有叶子）则按容器本身计 1 个
 * - 展开成功但内部仍有子任务展开失败：那些没有叶子的容器也各算 1 个
 */
export function outcomeUnitsOf(target: TaskLike): TaskLike[] {
    if (target.type === 'file') return [target];

    const units = collectFileLeaves(target);
    for (const child of target.subTasks) collectFailedContainers(child, units);
    return units.length > 0 ? units : [target];
}

