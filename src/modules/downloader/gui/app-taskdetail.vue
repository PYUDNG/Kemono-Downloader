<script setup lang="ts">
import Dialog from '@/volt/Dialog.vue';
import Button from '@/volt/Button.vue';
import { computed, provide } from 'vue';
import { useI18n } from 'vue-i18n';
import TaskItem from './components/TaskItem.vue';
import TaskConfirmDialog from './components/TaskConfirmDialog.vue';
import TaskRecoveryDialog from './components/TaskRecoveryDialog.vue';
import TaskMenuHost from './components/TaskMenuHost.vue';
import { providerInjectionKey } from './utils.js';
import { i18nKeys } from '@/i18n/utils.ts';
import { downloaderUI, detailTop } from './store.ts';
import type { BaseDownloadProvider } from '../types/base/provider.ts';
import ArrowLeftIcon from '~icons/prime/arrow-left';

const { t } = useI18n();
const $gui = i18nKeys.$downloader.$gui;

// props
const { provider } = defineProps<{
    provider: BaseDownloadProvider;
}>();

// provides
provide(providerInjectionKey, provider);

/**
 * 详情栈（main → 子资源 → …）；关闭时清空
 */
const stack = computed(() => downloaderUI.detailStack);

const visible = computed({
    get: () => stack.value.length > 0,
    set: value => {
        if (!value) downloaderUI.clearDetail();
    },
});

const header = computed(() => detailTop.value?.name ?
    t($gui.$titleDetail, { name: detailTop.value.name }) :
    t($gui.$titleDetailNoname));

/** 自定义 header 插槽后，手动维护对话框的可访问名称 */
const titleId = 'kd-task-detail-title';

function back() {
    if (stack.value.length > 1) downloaderUI.popDetail();
}
</script>

<template>
    <Dialog
        v-model:visible="visible"
        class="w-[80vw] h-[80vh]"
        append-to="self"
        dismissable-mask
        modal
        :pt:root:aria-labelledby="titleId"
    >
        <template #header>
            <div class="flex min-w-0 flex-1 items-center gap-2">
                <!-- 返回按钮放在 Header 最左侧，使用图标避免额外占一行 -->
                <Button
                    v-if="stack.length > 1"
                    variant="text"
                    rounded
                    :title="t($gui.$back)"
                    :aria-label="t($gui.$back)"
                    pt:root:class="-ml-2 p-2"
                    @click="back"
                >
                    <template #icon>
                        <ArrowLeftIcon class="text-xl" />
                    </template>
                </Button>

                <span :id="titleId" class="min-w-0 truncate text-xl font-semibold">
                    {{ header }}
                </span>
            </div>
        </template>

        <div v-if="detailTop" class="flex flex-col gap-2">
            <!-- 直接渲染响应式 subTasks：新增子任务无需 deep watch 也会出现 -->
            <TaskItem
                v-for="task of detailTop.subTasks"
                :key="task.id"
                :task="task"
                is-subtask
            />
        </div>
    </Dialog>

    <TaskConfirmDialog host="detail" />
    <TaskRecoveryDialog host="detail" />
    <TaskMenuHost host="detail" />
</template>
