<script setup lang="ts">
import Dialog from '@/volt/Dialog.vue';
import Button from '@/volt/Button.vue';
import type { BaseDownloadProvider } from '../types/base/provider.ts';
import { computed, provide } from 'vue';
import { useI18n } from 'vue-i18n';
import TabLayout from '@/components/TabLayout/TabLayout.vue';
import TabPanel from '@/components/TabLayout/TabPanel.vue';
import TaskItem from './components/TaskItem.vue';
import TaskConfirmDialog from './components/TaskConfirmDialog.vue';
import TaskRecoveryDialog from './components/TaskRecoveryDialog.vue';
import TaskMenuHost from './components/TaskMenuHost.vue';
import DownloadOptionsDialog from './components/DownloadOptionsDialog.vue';
import { providerInjectionKey } from './utils';
import { i18nKeys } from '@/i18n/utils.ts';
import { collectErrorLeaves, firstError } from '../types/base/state.ts';
import { TAB_VIEW } from './status-view.ts';
import { useTaskBuckets } from './composables/useTaskBuckets.ts';
import { downloaderUI } from './store.ts';
import { toast } from '@/utils/main.js';

const { t } = useI18n();
const $gui = i18nKeys.$downloader.$gui;

// props
const { provider } = defineProps<{
    provider: BaseDownloadProvider,
}>();

// provides
provide(providerInjectionKey, provider);

/**
 * 按 bucket 分组的任务（一次遍历）与计数
 */
const { byBucket: tasksByBucket, counts } = useTaskBuckets(() => provider.tasks);

/**
 * 选项卡列表（随语言与数量实时更新）
 */
const options = computed<Record<'label' | 'value', string>[]>(() => TAB_VIEW.map(({ id, i18n }) => ({
    label: `${t(i18nKeys.$downloader.$gui.$tabs + '.' + i18n)} (${counts.value[id]})`,
    value: id,
})));

/**
 * 存在失败子树的任务（根任务视角）
 */
const failedRoots = computed(() => provider.tasks.filter(task => firstError(task) !== null));

/**
 * 失败叶子（文件）数量
 */
const failedFiles = computed(() =>
    failedRoots.value.reduce((count, task) => count + collectErrorLeaves(task).length, 0),
);

/**
 * 当前一键重试句柄（来自 provider，菜单命令触发时也能同步显示）
 */
const bulk = computed(() => provider.activeBulkRetry);

/**
 * 一键重试是否运行中
 */
const bulkRunning = computed(() => bulk.value?.report.status === 'running');

/**
 * 一键重试所有失败任务
 */
async function retryAllFailed() {
    if (bulk.value?.report.status === 'running') return;
    const handle = provider.retryFailed();
    const report = await handle.done;

    if (report.status === 'cancelled') {
        toast({
            severity: 'info',
            summary: t($gui.$retryAllCancelled),
            life: 3000,
        });
    } else {
        toast({
            severity: report.counts.failed > 0 ? 'warn' : 'success',
            summary: t($gui.$retryAllDone),
            detail: t($gui.$retryAllDetail, {
                succeeded: report.counts.succeeded,
                failed: report.counts.failed,
                skipped: report.counts.skipped,
            }),
            life: 5000,
        });
    }
}

function cancelBulkRetry() {
    bulk.value?.cancel();
}
</script>

<template>
    <Dialog
        v-model:visible="downloaderUI.visible"
        :header="t(i18nKeys.$downloader.$gui.$title)"
        append-to="self"
        dismissable-mask
        modal
    >
        <TabLayout
            v-model="downloaderUI.tab"
            :options="options"
            option-label="label"
            option-value="value"
            class="w-[80vw] h-[80vh]"
        >
            <!-- 仅挂载当前 bucket 的行；TabPanel 保留以兼容 TabLayout -->
            <TabPanel name="active">
                <template v-if="downloaderUI.tab === 'active'">
                    <TaskItem v-for="task of tasksByBucket.active" :task="task" :key="task.id" />
                </template>
            </TabPanel>

            <TabPanel name="paused">
                <template v-if="downloaderUI.tab === 'paused'">
                    <TaskItem v-for="task of tasksByBucket.paused" :task="task" :key="task.id" />
                </template>
            </TabPanel>

            <TabPanel name="complete">
                <template v-if="downloaderUI.tab === 'complete'">
                    <TaskItem v-for="task of tasksByBucket.complete" :task="task" :key="task.id" />
                </template>
            </TabPanel>

            <TabPanel name="aborted">
                <template v-if="downloaderUI.tab === 'aborted'">
                    <TaskItem v-for="task of tasksByBucket.aborted" :task="task" :key="task.id" />
                </template>
            </TabPanel>

            <TabPanel name="error">
                <template v-if="downloaderUI.tab === 'error'">
                    <TaskItem v-for="task of tasksByBucket.error" :task="task" :key="task.id" />
                </template>
            </TabPanel>
        </TabLayout>

        <!-- 底栏：失败任务与一键重试 -->
        <template #footer>
            <div v-if="failedRoots.length || bulkRunning" class="flex w-full items-center gap-2">
                <span class="mr-auto text-sm">
                    {{ t($gui.$failedSummary, { roots: failedRoots.length, files: failedFiles }) }}
                </span>

                <template v-if="bulkRunning && bulk">
                    <span class="text-sm">
                        {{ t($gui.$retryAllRunning, {
                            retried: bulk.report.tasksDone,
                            total: bulk.report.tasksTotal,
                        }) }}
                    </span>
                    <Button variant="text" @click="cancelBulkRetry">
                        {{ t($gui.$retryAllCancel) }}
                    </Button>
                </template>
                <Button v-else @click="retryAllFailed">
                    {{ t($gui.$retryAll) }}
                </Button>
            </div>
        </template>
    </Dialog>

    <TaskConfirmDialog host="main" />
    <TaskRecoveryDialog host="main" />
    <TaskMenuHost host="main" />
    <DownloadOptionsDialog />
</template>
