<script setup lang="ts">
import Dialog from '@/volt/Dialog.vue';
import Button from '@/volt/Button.vue';
import Checkbox from '@/volt/Checkbox.vue';
import ExclamationTriangleIcon from '@primevue/icons/exclamationtriangle';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { i18nKeys } from '@/i18n/utils.ts';
import {
    acceptTaskConfirm,
    closeTaskConfirm,
    taskConfirm,
    type TaskConfirmHost,
} from '../task-confirm.ts';

const props = defineProps<{
    host: TaskConfirmHost;
}>();

const { t } = useI18n();
const $common = i18nKeys.$downloader.$gui.$taskComponent.$common;

/**
 * 只有当前 host 对应的 App 才显示；主列表/详情窗不会同时弹两个确认框
 */
const visible = computed({
    get: () => taskConfirm.visible && taskConfirm.host === props.host,
    set: value => {
        if (!value) closeTaskConfirm();
    },
});

const view = computed(() => {
    switch (taskConfirm.action) {
        case 'restart': return $common.$confirmRestart;
        case 'rebind': return $common.$confirmRebind;
        case 'remove': return $common.$confirmRemove;
        default: return $common.$confirmAbort;
    }
});

const header = computed(() => t(view.value.$header));
const message = computed(() => t(
    view.value.$message,
    { name: taskConfirm.task?.name ?? '' },
    { escapeParameter: true },
));
const acceptLabel = computed(() => t(view.value.$accept));
const rejectLabel = computed(() => t(view.value.$reject));
const checkboxId = `task-confirm-${props.host}`;
</script>

<template>
    <Dialog
        v-model:visible="visible"
        :header="header"
        class="w-[min(90vw,32rem)]"
        append-to="self"
        dismissable-mask
        modal
    >
        <div class="flex flex-col gap-4">
            <div class="flex items-center gap-4">
                <ExclamationTriangleIcon class="size-6" />
                <span v-html="message" />
            </div>
            <div
                v-if="taskConfirm.showDeleteFiles"
                class="flex flex-row items-center justify-between gap-4"
            >
                <label :for="checkboxId">{{ t($common.$confirmDeleteFiles) }}</label>
                <Checkbox
                    v-model="taskConfirm.deleteFiles"
                    :input-id="checkboxId"
                    binary
                />
            </div>
        </div>

        <template #footer>
            <Button variant="text" @click="closeTaskConfirm">
                {{ rejectLabel }}
            </Button>
            <Button @click="acceptTaskConfirm">
                {{ acceptLabel }}
            </Button>
        </template>
    </Dialog>
</template>
