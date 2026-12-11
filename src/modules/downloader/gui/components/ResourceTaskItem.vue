<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import BaseTaskItem from './BaseTaskItem.vue';
import { downloaderUI } from '../store.js';
import { i18nKeys } from '@/i18n/utils.js';
import { useTaskActions } from '../composables/useTaskActions.js';
import { stringifyBytes } from '@/utils/main.js';
import type { TaskLike } from '../../types/model.js';

const { t } = useI18n();
const $common = i18nKeys.$downloader.$gui.$taskComponent.$common;
const $resource = i18nKeys.$downloader.$gui.$taskComponent.$resource;

// props
const { task, isSubtask = false } = defineProps<{
    /**
     * 资源任务实例
     */
    task: TaskLike & { type: 'resource' };

    /**
     * 当前task是否从属于某父级task
     */
    isSubtask?: boolean;
}>();

// 操作组合式函数（主列表与详情共享单飞）
const { loading, abort, remove, restart, pause, unpause, retry } = useTaskActions(task);

/**
 * 适配Progress类型的数值转字符串：当数值为-1时，展示“未知”；其余数值展示原值的字符串表示
 * @param num 进度数值
 * @param formatter 数值不为-1时，将数值转化为字符串的方法；不提供时，调用该数值的.toString方法
 */
const toProgressString = (num: number, formatter?: (num: number) => string) =>
    num > -1 ?
        formatter ? formatter(num) : num.toString() :
        t($common.$unknown);

/**
 * 用户查看任务详情
 * @param _e 点击事件
 * @param task 任务实例，和props传入的task应当相同
 */
function detail(_e: PointerEvent, task: TaskLike) {
    // 主列表点击替换详情栈；详情内点击子资源则压栈
    if (isSubtask) downloaderUI.pushDetail(task);
    else downloaderUI.showDetail(task);
}
</script>

<template>
    <BaseTaskItem
        :task="task"
        :is-subtask="isSubtask"
        :loading="loading"
        @abort="abort"
        @remove="remove"
        @restart="restart"
        @pause="pause"
        @unpause="unpause"
        @retry="retry"
        @click="detail"
    >
        <!-- 标题插槽：当资源尚未展开完成时，先展示占位文本 -->
        <template #title>
            {{ task.name ?? t($common.$titleNodata) }}
        </template>

        <!-- 副标题-进度文本插槽 -->
        <template #progress>
            <!-- 收尾工作（如打包成 zip）：按字节显示处理进度 -->
            <span v-if="task.state.finalizing">{{
                t($resource.$captionFinalizing, {
                    finished: toProgressString(task.progress.finished, stringifyBytes),
                    total: toProgressString(task.progress.total, stringifyBytes),
                })
            }}</span>
            <template v-else>
                <span>{{
                    t($resource.$caption, {
                        total: toProgressString(task.progress.total),
                        finished: toProgressString(task.progress.finished),
                    })
                }}</span>
                <span v-if="task.subTasks.some(t => t.progress.status === 'aborted')">{{
                    t($resource.$captionAborted, {
                        aborted: task.subTasks.filter(t => t.progress.status === 'aborted').length
                    })
                }}</span>
            </template>
        </template>
    </BaseTaskItem>
</template>
