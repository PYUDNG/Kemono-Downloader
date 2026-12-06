<script setup lang="ts">
import Dialog from '@/volt/Dialog.vue';
import Button from '@/volt/Button.vue';
import ExclamationTriangleIcon from '@primevue/icons/exclamationtriangle';
import { computed, inject, onMounted, onUnmounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { toast } from '@/utils/main.js';
import { i18nKeys } from '@/i18n/utils.ts';
import { collectErrorLeaves } from '../../types/base/state.js';
import { taskEvents, type FileTaskErrorEvent } from '../../types/base/events.js';
import { getTransport } from '../../engine.js';
import type { TaskLike } from '../../types/model.js';
import { providerInjectionKey } from '../utils.js';
import { downloaderUI } from '../store.js';
import {
    closeTaskRecovery,
    markPrompted,
    requestTaskRecovery,
    resetPrompted,
    shouldPrompt,
    taskRecovery,
    type TaskRecoveryHost,
    type TaskRecoveryPrompt,
} from '../task-recovery.js';

const props = defineProps<{
    host: TaskRecoveryHost;
}>();

const provider = inject(providerInjectionKey)!;
const { t } = useI18n();
const $recovery = i18nKeys.$downloader.$gui.$taskComponent.$common.$recovery;

const busy = ref(false);

/**
 * 只有当前 host 对应的 App 才显示；主列表/详情窗不会同时弹两个修复框
 */
const visible = computed({
    get: () => taskRecovery.visible && taskRecovery.host === props.host,
    set: value => {
        if (!value) closeTaskRecovery();
    },
});

const prompt = computed(() => taskRecovery.prompt);
const header = computed(() => prompt.value?.recovery.title ?? '');
const message = computed(() => prompt.value?.recovery.message ?? '');
const acceptLabel = computed(() => prompt.value?.recovery.acceptLabel ?? '');
const rejectLabel = computed(() => t($recovery.$reject));

/**
 * 文件任务落定为错误：如果传输实现给出了修复动作，弹一次提示  
 * 同一原因在 {@link shouldPrompt} 的时间窗内只自动弹一次，避免整批文件失败时反复打断
 */
function onTaskError({ task, error }: FileTaskErrorEvent): void {
    if (taskRecovery.visible) return;

    const recovery = getTransport(task.engine)?.recover?.(task, error);
    if (!recovery) return;

    const key = `${ task.engine }:${ error.kind }:${ recovery.id }`;
    if (!shouldPrompt(key)) return;
    markPrompted(key);

    // 两个 App 都会收到事件；按“详情窗是否打开”统一决定展示位置，
    // 避免先到的那个 App 把提示塞进看不见的层级
    const host: TaskRecoveryHost = downloaderUI.detailStack.length > 0 ? 'detail' : 'main';

    requestTaskRecovery({
        task,
        engine: task.engine,
        kind: error.kind,
        recovery,
        host,
    });
}

/**
 * 圈定要重试的失败文件：同一引擎、同一错误类别  
 * 不能直接用 `retryFailed()`：权限/文件系统错误本身是 `retryable: false`，
 * 一键重试默认会跳过它们
 */
function affectedTasks(target: TaskRecoveryPrompt): TaskLike[] {
    return provider.tasks
        .flatMap(task => collectErrorLeaves(task))
        .filter(task => task.engine === target.engine && task.state.error?.kind === target.kind);
}

async function accept(): Promise<void> {
    const current = prompt.value;
    if (!current || busy.value) return;

    busy.value = true;
    try {
        const fixed = await current.recovery.run();
        if (!fixed) {
            toast({ severity: 'info', summary: t($recovery.$cancelled), life: 4000 });
            closeTaskRecovery();
            return;
        }

        // 目录选好就算修复完成：先关弹窗并给反馈，重试放到后台，
        // 不让用户对着一个“已经做了决定”的弹窗等整批文件重试完
        const targets = affectedTasks(current);
        resetPrompted();
        closeTaskRecovery();
        // 弹窗已关：立即解锁，万一下一步又失败、弹出新的提示时按钮还能点
        busy.value = false;
        toast({ severity: 'success', summary: t($recovery.$done, { count: targets.length }), life: 4000 });

        await Promise.allSettled(targets.map(task => task.retryOnce(false, true)));
    } catch (err) {
        console.error('task recovery failed', err);
        toast({ severity: 'error', summary: t($recovery.$failed), life: 4500 });
        closeTaskRecovery();
    } finally {
        busy.value = false;
    }
}

onMounted(() => taskEvents.on('error', onTaskError));
onUnmounted(() => taskEvents.off('error', onTaskError));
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
        <div class="flex items-start gap-4">
            <ExclamationTriangleIcon class="size-6 flex-shrink-0" />
            <span v-html="message" />
        </div>

        <template #footer>
            <Button variant="text" @click="closeTaskRecovery">
                {{ rejectLabel }}
            </Button>
            <Button :disabled="busy" @click="accept">
                {{ acceptLabel }}
            </Button>
        </template>
    </Dialog>
</template>
