<script setup lang="ts" generic="T extends TaskLike = TaskLike">
import ProgressBar from '@/volt/ProgressBar.vue';
import type { TaskLike } from '../../types/model.js';
import { useI18n } from 'vue-i18n';
import { computed } from 'vue';
import Button from '@/volt/Button.vue';
import { globalStorage, makeStorageRef } from '@/storage';
import { supports } from './utils.js';
import { getResourceTypeUI } from '../../resource-types.js';
import { hasRetryableError } from '../../types/base/state.js';
import { useTaskView } from '../composables/useTaskView.js';
import { requestTaskConfirm, type TaskConfirmAction } from '../task-confirm.js';
import { openTaskMenu } from '../task-menu.js';
import { showsEngineBadge } from '../utils.js';
import { i18nKeys } from '@/i18n/utils.js';
import DownloadIcon from '~icons/prime/download'
import FileIcon from '~icons/prime/file'
import FolderIcon from '~icons/prime/folder'
import PlayIcon from '~icons/prime/play'
import PauseIcon from '~icons/prime/pause'
import StopIcon from '~icons/prime/stop'
import RefreshIcon from '~icons/prime/refresh'
import PrimeEllipsisH from '~icons/prime/ellipsis-h'

const { t } = useI18n();
const storage = globalStorage.withKeys('downloader');
const $common = i18nKeys.$downloader.$gui.$taskComponent.$common;
const $providerOptions = i18nKeys.$downloader.$settings.$provider.$options;

/**
 * 任务行上的下载器徽标：任务在创建时钉住下载器，切换设置不会改变已有任务
 */
const engineLabel = computed(() => t(`${$providerOptions}.${task.engine}`));
// props
const { task, isSubtask = false, loading = false } = defineProps<{
    /**
     * 下载任务实例
     */
    task: T;

    /**
     * 当前task是否从属于某父级task
     * @default false
     */
    isSubtask?: boolean;

    /**
     * 加载状态下，不允许点击操作按钮
     * @default false
     */
    loading?: boolean;
}>();

/**
 * 是否显示下载器徽标  
 * 根任务恒显示；子任务只在引擎已脱离本树时显示（被改绑到别的下载器的文件）
 */
const showEngineBadge = computed(() => showsEngineBadge(task, isSubtask));

// emits
const emit = defineEmits<{
    restart: [deleteFiles: boolean];
    abort: [deleteFiles: boolean];
    remove: [deleteFiles: boolean];
    pause: [];
    unpause: [];
    retry: [];
    click: [event: PointerEvent, task: T];
}>();

// 插槽定义
defineSlots<{
    /**
     * 标题插槽
     */
    title?: (props: { task: any }) => any;

    /**
     * 副标题-状态文本插槽
     * @param props 
     */
    status?: (props: { task: any }) => any;

    /**
     * 副标题-进度文本插槽
     * @param props 
     */
    progress?: (props: { task: any }) => any;
    
    /**
     * 副标题文字插槽  
     * 使用此插槽则会覆盖status和progress插槽
     */
    caption?: (props: { task: any }) => any;
    
    /**
     * 额外操作按钮插槽
     */
    extraActions?: (props: { task: any }) => any;
    
    /**
     * 点击事件插槽（用于自定义点击行为）
     */
    default?: (props: { task: any }) => any;
}>();

/**
 * 适配Progress类型的数值转字符串：当数值为-1时，展示“未知”；其余数值展示原值的字符串表示
 * @param num 进度数值
 */
const toProgressString = (num: number) => num > -1 ? num.toString() : t($common.$unknown);
const { statusView, statusText, hasPercentage, percent, errorText, errorTooltip, retryLabel, droppedHint, droppedTooltip, selectionTag } = useTaskView(task);
const progress = computed(() => Object.assign({
    color: statusView.value.color,
    percentage: percent.value,
    hasPercentage: hasPercentage.value,
}, task.progress));
const progreebarMode = computed(() => {
    const bar = statusView.value.bar;
    if (bar === 'auto') return progress.value.hasPercentage ? 'determinate' : 'indeterminate';
    return bar;
});

/**
 * 当前状态允许的操作（由注册表 + provider 能力收窄）
 */
const actions = computed(() => statusView.value.actions);

/** 当前provider是否支持abortFiles功能 */
const abortFilesSupported = computed(() => supports(task, 'abortFiles'));
/** 用户设定的如何处理已下载文件设置 */
const abortFiles = makeStorageRef('abortFiles', storage);
/** 是否展示删除文件复选框 */
const showCheckbox = computed(() => abortFiles.value === 'prompt' && abortFilesSupported.value);
/** 默认是否勾选删除文件 */
const defaultDeleteFiles = computed(() =>
    abortFilesSupported.value && abortFiles.value === 'delete',
);

/**
 * 请求共享确认框（主列表/详情各一个，host 区分）
 */
function requestConfirm(action: TaskConfirmAction) {
    requestTaskConfirm({
        action,
        task,
        host: isSubtask ? 'detail' : 'main',
        showDeleteFiles: showCheckbox.value,
        defaultDeleteFiles: defaultDeleteFiles.value,
        onAccept: deleteFiles => {
            if (action === 'restart') emit('restart', deleteFiles);
            else if (action === 'abort') emit('abort', deleteFiles);
            else emit('remove', deleteFiles);
        },
    });
}

/**
 * 任务是否可以用户主动暂停/解除暂停
 */
const pausable = computed(() =>
    supports(task, 'pause')
    && (actions.value.includes('pause') || actions.value.includes('unpause')),
);

/**
 * 任务是否可以用户主动终止
 */
const abortable = computed(() => actions.value.includes('abort'));

/**
 * 任务是否可以用户主动重试（不可重试项走菜单里的“强制重试”）
 */
const retryable = computed(() =>
    actions.value.includes('retry') && hasRetryableError(task),
);

/**
 * 任务是否可以用户主动重新开始
 */
const restartable = computed(() => actions.value.includes('restart'));

/**
 * 任务是否可以用户主动移除
 */
const removable = computed(() => !isSubtask && actions.value.includes('remove'));

/**
 * 用户停止下载任务
 */
const confirmAbort = function(e?: Event) {
    e?.stopPropagation();
    requestConfirm('abort');
}

/**
 * 根据任务类型展示对应的图标
 */
const icon = computed(() => {
    // 文件任务：按资源类型（网络下载/内存保存）区分
    if (task.type === 'file') {
        return task.target.kind === 'save' ? FileIcon : DownloadIcon;
    }
    // 资源任务：按资源语义类型查表（站点注册 → 核心默认 → 通用文件夹图标）
    return getResourceTypeUI(task.resource.type)?.icon ?? FolderIcon;
});

/**
 * 文件任务是否有可复制的下载链接
 */
const hasCopy = computed(() =>
    task.type === 'file' && task.target.kind === 'download',
);

/**
 * 打开共享“更多菜单”（主列表/详情各一个 Menu host）
 */
function openMenu(e: Event): void {
    e.stopPropagation();
    openTaskMenu({
        host: isSubtask ? 'detail' : 'main',
        task,
        event: e,
        target: e.currentTarget as HTMLElement | null,
        removable: removable.value,
    });
}
</script>

<template>
    <!-- 主要任务内容 -->
    <div
        class="w-full flex flex-col px-3 py-2 hover:bg-emphasis transition-colors duration-200"
        v-ripple
        @click="$emit('click', $event, task)"
    >
        <!-- 上方主要空间 -->
        <div class="flex flex-row relative items-center">
            <!-- 左侧图标/缩略图 -->
            <div class="flex flex-row justify-center items-center h-full min-w-10 min-h-10 relative px-3 py-2">
                <!-- 如果是图片且已经下载完毕，就加载为缩略图 -->
                <!-- 缩略图尚未实现 -->
                <!-- 没有缩略图时，展示图标 -->
                <component :is="icon" class="max-w-full max-h-full absolute left-1/2 top-1/2 -translate-1/2 text-2xl flex justify-center items-center" />
            </div>
            
            <!-- 中间文字区域 -->
            <div class="flex flex-col flex-1 px-3 py-2">
                <div class="text-base flex items-center gap-2">
                    <!-- 标题插槽 -->
                    <slot name="title" :task="task">
                        {{ task.name }}
                    </slot>
                    <!-- 本次下载的文件类型选择（只展示在根任务上） -->
                    <span
                        v-if="selectionTag && !isSubtask"
                        class="shrink-0 rounded bg-highlight px-1.5 py-0.5 text-xs font-normal text-primary"
                    >
                        {{ selectionTag }}
                    </span>
                    <!-- 下载器徽标：根任务恒显示；子任务只在引擎已脱离本树（改绑过）时显示 -->
                    <span
                        v-if="showEngineBadge"
                        class="shrink-0 rounded bg-surface-100 px-1.5 py-0.5 text-xs font-normal text-surface-600 dark:bg-surface-800 dark:text-surface-300"
                        :title="t($common.$engineTooltip)"
                    >
                        {{ engineLabel }}
                    </span>
                </div>
                <div class="text-sm text-surface-500 dark:text-surface-400 flex flex-row items-center">
                    <!-- 副标题插槽 -->
                    <slot name="caption" :task="task">
                        <span class="mr-3">
                            <!-- 副标题-状态文本插槽 -->
                            <slot name="status" :task="task">
                                {{ statusText }}
                            </slot>
                        </span>
                        <span v-if="retryLabel" class="mr-3 text-primary">
                            {{ retryLabel }}
                        </span>
                        <span>
                            <!-- 副标题-进度文本插槽 -->
                            <slot name="progress" :task="task">
                                {{
                                    t($common.$caption, {
                                        total: toProgressString(task.progress.total),
                                        finished: toProgressString(task.progress.finished),
                                    })
                                }}
                            </slot>
                        </span>
                    </slot>
                </div>
                <div
                    v-if="errorText"
                    class="mt-1 text-sm leading-5 break-all line-clamp-2 text-red-600 dark:text-red-400"
                    :title="errorTooltip"
                >
                    {{ errorText }}
                </div>
                <div
                    v-if="droppedHint"
                    class="mt-1 text-xs leading-5 text-surface-500 dark:text-surface-400"
                    :title="droppedTooltip"
                >
                    {{ droppedHint }}
                </div>
            </div>

            <!-- 右侧操作按钮 -->
            <div class="flex items-center px-3 py-2">
                <!-- 额外操作按钮插槽 -->
                <slot name="extraActions" :task="task" />

                <!-- 暂停下载任务按钮 -->
                <Button
                    v-show="pausable"
                    variant="text"
                    :loading="loading"
                    @click="task.progress.status === 'paused' ? emit('unpause') : emit('pause')"
                    :title="t($common + '.' + (task.progress.status === 'paused' ? 'unpause' : 'pause'))"
                    pt:root:class="p-2"
                >
                    <template #icon>
                        <PlayIcon v-if="task.progress.status === 'paused'" />
                        <PauseIcon v-else />
                    </template>
                </Button>

                <!-- 重试下载任务按钮 -->
                <Button
                    v-show="retryable"
                    variant="text"
                    :loading="loading"
                    @click="task.progress.status === 'error' && emit('retry')"
                    :title="t($common.$retry)"
                    pt:root:class="p-2"
                >
                    <template #icon>
                        <RefreshIcon />
                    </template>
                </Button>

                <!-- 停止下载任务按钮 -->
                <Button
                    v-show="abortable"
                    variant="text"
                    :loading="loading"
                    @click="confirmAbort"
                    :title="t($common.$confirmAbort.$label)"
                    pt:root:class="p-2"
                >
                    <template #icon>
                        <StopIcon />
                    </template>
                </Button>

                <!-- 更多菜单操作按钮 -->
                <Button
                    v-show="restartable || removable || hasCopy"
                    variant="text"
                    @click="openMenu"
                    :title="t($common.$more)"
                    pt:root:class="p-2"
                >
                    <template #icon>
                        <PrimeEllipsisH />
                    </template>
                </Button>
            </div>
        </div>

        <!-- 下方进度条 -->
        <ProgressBar
            :mode="progreebarMode"
            :value="progress.percentage"
            pt:root:class="h-1 mt-1"
            :pt:value:class="[ progress.color, 'transition-colors' ]"
        >
            <!-- Volt进度条默认自带一个百分比文字，这里我们需要去掉它 -->
            <span></span>
        </ProgressBar>
    </div>
</template>
