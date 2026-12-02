import type { TaskError, TaskLike } from '../types/model.js';

/**
 * 一种错误类别的聚合结果
 */
export interface TaskErrorGroup {
    kind: TaskError['kind'];
    count: number;
    /** 该类别下第一个错误，供 tooltip 展示原始信息 */
    sample: TaskError;
}

/**
 * 任务子树的错误摘要  
 * 把“父任务错误”和“子任务错误”分开：父任务自身只可能是展开失败，子任务错误则聚合成统计
 */
export interface TaskErrorSummary {
    /** 当前任务自身错误（资源=展开失败；文件=传输失败） */
    self: TaskError | null;

    /** 递归统计的文件叶子数量 */
    totalFiles: number;
    succeededFiles: number;
    failedFiles: number;
    abortedFiles: number;

    /** 子资源（不含当前任务自身）展开失败的数量 */
    failedResources: number;

    /** 所有错误按类别聚合，出现次数降序 */
    groups: TaskErrorGroup[];
}

/**
 * 递归汇总任务子树的错误  
 * - 文件叶子按状态计入成功/失败/取消
 * - 子资源展开失败单独计数（此时没有文件叶子可统计）
 * - 父任务不会把某个子任务的原始错误当成自己的错误
 */
export function summarizeTaskErrors(task: TaskLike): TaskErrorSummary {
    const summary: TaskErrorSummary = {
        // 取消后可能保留取消前的错误，不能继续当成当前失败
        self: task.progress.status === 'aborted' ? null : task.state.error,
        totalFiles: 0,
        succeededFiles: 0,
        failedFiles: 0,
        abortedFiles: 0,
        failedResources: 0,
        groups: [],
    };

    const groupMap = new Map<TaskError['kind'], TaskErrorGroup>();
    const addGroup = (error: TaskError) => {
        const group = groupMap.get(error.kind);
        if (group) {
            group.count++;
            return;
        }
        groupMap.set(error.kind, { kind: error.kind, count: 1, sample: error });
    };

    const visit = (node: TaskLike, isRoot: boolean) => {
        if (node.type === 'file') {
            summary.totalFiles++;
            const status = node.progress.status;
            if (status === 'complete') summary.succeededFiles++;
            else if (status === 'aborted') summary.abortedFiles++;
            else if (status === 'error') {
                summary.failedFiles++;
                if (node.state.error) addGroup(node.state.error);
            }
            return;
        }

        // 容器自身展开失败：只统计自身，不再遍历可能残留的旧子树
        if (!isRoot && node.progress.status === 'error' && node.state.error) {
            summary.failedResources++;
            addGroup(node.state.error);
            return;
        }

        for (const child of node.subTasks) visit(child, false);
    };

    visit(task, true);
    summary.groups = [...groupMap.values()].sort((a, b) => b.count - a.count);
    return summary;
}
