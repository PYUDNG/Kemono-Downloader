<script setup lang="ts">
import Menu from '@/volt/Menu.vue';
import { computed, getCurrentInstance, inject, nextTick, onMounted, ref, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { Component } from 'vue';
import type { MenuItem } from 'primevue/menuitem';
import { GM_setClipboard } from '$';
import { toast } from '@/utils/main.js';
import { globalStorage, makeStorageRef } from '@/storage';
import { i18nKeys } from '@/i18n/utils.js';
import { supports } from './utils.js';
import { firstError, hasRetryableError, collectErrorLeaves } from '../../types/base/state.js';
import { STATUS_VIEW } from '../status-view.js';
import { requestTaskConfirm } from '../task-confirm.js';
import { requestTaskRecovery } from '../task-recovery.js';
import { taskMenu, type TaskMenuHost } from '../task-menu.js';
import { canRebind as canRebindTask, providerInjectionKey } from '../utils.js';
import { currentEngine, getTransport, rebindTask } from '../../engine.js';
import { canRebindWith, type BaseFileTask } from '../../types/base/task.js';
import { getZipPackager } from '../../providers/browser/zip.js';
import RefreshIcon from '~icons/prime/refresh'
import FolderIcon from '~icons/prime/folder'
import BoxIcon from '~icons/prime/box'
import TrashIcon from '~icons/prime/trash'
import PrimeCopy from '~icons/prime/copy'

const props = defineProps<{
    host: TaskMenuHost;
}>();

const { t } = useI18n();
const $common = i18nKeys.$downloader.$gui.$taskComponent.$common;
const $providerOptions = i18nKeys.$downloader.$settings.$provider.$options;
const provider = inject(providerInjectionKey)!;
const storage = globalStorage.withKeys('downloader');

const task = computed(() => taskMenu.task);
const actions = computed(() => task.value
    ? (STATUS_VIEW[task.value.progress.status] ?? STATUS_VIEW.ongoing).actions
    : []);
const restartable = computed(() => actions.value.includes('restart'));
const removable = computed(() => taskMenu.removable && actions.value.includes('remove'));
const canRebind = computed(() => !!task.value && canRebindTask(task.value, currentEngine.value));

const forceRetry = computed(() => task.value && actions.value.includes('forceRetry')
    && firstError(task.value) !== null
    && !hasRetryableError(task.value));

/**
 * 当前任务的失败能否就地修复（如重新选择下载目录）  
 * 用子树里第一个同类错误的文件叶子去问传输实现；能修就在菜单里给一个入口，
 * 与失败时自动弹出的修复提示是同一个动作
 */
const recoveryEntry = computed(() => {
    const current = task.value;
    if (!current) return null;

    const error = firstError(current);
    if (!error) return null;

    const leaf = collectErrorLeaves(current).find(item => item.state.error?.kind === error.kind);
    if (!leaf) return null;

    const action = getTransport(leaf.engine)?.recover?.(leaf as BaseFileTask, error);
    return action ? { action, engine: leaf.engine, kind: error.kind } : null;
});

/**
 * 「打包成 zip」的手动入口  
 * 只出现在根任务上（一次下载动作产出一个压缩包），用于「有文件失败时不自动打包，但我想先拿走已成功的部分」
 */
const zipExport = computed(() => {
    const current = task.value;
    if (!current || current.type !== 'resource' || current.parent !== null) return null;

    const packager = getZipPackager(current);
    if (!packager?.canExport) return null;

    return {
        packager,
        label: t(packager.exported ? $common.$repackArchive : $common.$packArchive),
    };
});

const abortFilesSupported = computed(() => task.value ? supports(task.value, 'abortFiles') : false);const abortFiles = makeStorageRef('abortFiles', storage);
const showCheckbox = computed(() => abortFiles.value === 'prompt' && abortFilesSupported.value);
const defaultDeleteFiles = computed(() => abortFilesSupported.value && abortFiles.value === 'delete');

const copy = computed(() => {
    const current = task.value;
    if (!current || current.type !== 'file' || current.target.kind !== 'download') return null;
    return {
        label: t(i18nKeys.$downloader.$gui.$taskComponent.$file.$copyLink),
        value: current.target.url!,
    };
});

function run(action: () => Promise<unknown> | unknown): void {
    Promise.resolve(action()).catch(err => {
        console.error('task menu action failed', err);
    });
}

function requestConfirm(action: 'restart' | 'remove' | 'rebind'): void {
    if (!task.value) return;
    const current = task.value;

    // 改绑前先确认目标引擎能处理这个文件：做不到就直接告诉用户，不必再走确认框
    if (action === 'rebind') {
        const engine = currentEngine.value;
        const capabilities = getTransport(engine)?.capabilities ?? [];
        if (!canRebindWith(current, capabilities)) {
            // 面向用户只说他能理解的差异：这个下载器做不了这类文件
            const message = current.type === 'file' && current.target.kind === 'save'
                ? $common.$rebindUnsupportedSave
                : $common.$rebindUnsupportedDownload;
            toast({
                severity: 'warn',
                summary: t(message, {
                    provider: t(`${ $providerOptions }.${ engine }`),
                }),
                life: 4500,
            });
            return;
        }
    }

    requestTaskConfirm({
        action,
        task: current,
        host: props.host,
        showDeleteFiles: action !== 'rebind' && showCheckbox.value,
        defaultDeleteFiles: defaultDeleteFiles.value,
        onAccept: deleteFiles => {
            if (action === 'restart') {
                run(() => current.restart(deleteFiles));
            } else if (action === 'remove') {
                run(() => provider.removeTask(current.id, deleteFiles));
            } else {
                // 整棵子树改用当前下载器重下（资源复用，不重新展开）
                run(() => rebindTask(current, currentEngine.value));
            }
        },
    });
}

type CustomMenuItem = {
    [P in keyof MenuItem]: P extends 'icon'
        ? Component | undefined
        : P extends 'items'
            ? CustomMenuItem[] | undefined
            : MenuItem[P];
}

const menuButtons = computed<CustomMenuItem[]>(() => {
    const items: CustomMenuItem[] = [];

    if (restartable.value) {
        items.push({
            label: t($common.$confirmRestart.$label),
            icon: RefreshIcon,
            command() {
                requestConfirm('restart');
            },
        });
    }

    if (removable.value) {
        items.push({
            label: t($common.$confirmRemove.$label),
            icon: TrashIcon,
            command() {
                requestConfirm('remove');
            },
        });
    }

    if (copy.value) {
        items.push({
            label: copy.value.label,
            icon: PrimeCopy,
            command() {
                GM_setClipboard(copy.value!.value, 'text');
                toast({
                    summary: copy.value!.label,
                    detail: t($common.$copied),
                    severity: 'success',
                    life: 3500,
                });
            },
        });
    }

    if (canRebind.value) {
        items.unshift({
            label: t($common.$confirmRebind.$label),
            icon: RefreshIcon,
            command() {
                requestConfirm('rebind');
            },
        });
    }

    if (zipExport.value) {
        items.unshift({
            label: zipExport.value.label,
            icon: BoxIcon,
            command() {
                const entry = zipExport.value;
                if (entry) run(() => entry.packager.exportNow());
            },
        });
    }

    if (forceRetry.value) {
        items.unshift({
            label: t($common.$forceRetry),
            icon: RefreshIcon,
            command() {
                const current = task.value;
                if (current) run(() => current.retry());
            },
        });
    }

    if (recoveryEntry.value) {
        items.unshift({
            label: recoveryEntry.value.action.label,
            icon: FolderIcon,
            command() {
                const entry = recoveryEntry.value;
                const current = task.value;
                if (!entry || !current) return;
                requestTaskRecovery({
                    task: current,
                    engine: entry.engine,
                    kind: entry.kind,
                    recovery: entry.action,
                    host: props.host,
                });
            },
        });
    }

    return items;
});

const instance = getCurrentInstance()!;

/**
 * 弹层挂载容器：必须是 Shadow DOM 内的应用根元素，否则弹层拿不到 Tailwind 样式  
 *
 * 不能在渲染期读 `root.vnode.el`：应用首次渲染时 DOM 尚未插入，`vnode.el` 还是 null，
 * computed 会把这个 undefined 永久缓存下来，PrimeVue 于是把弹层挂到默认的 `document.body`，
 * 脱离 Shadow DOM 的样式作用域（菜单失去背景/圆角/内边距，还带着 `<ul>` 的原生列表圆点）。
 * 因此改到 mounted 之后再解析；弹层只在用户交互时读取 `appendTo`，那时容器已就绪。
 */
const overlayParent = ref<HTMLElement>();

onMounted(() => {
    // 根组件是 fragment 时 el 为锚点文本节点，是元素时为该元素本身；两种情况父元素都是应用根元素
    overlayParent.value = instance.root.vnode.el?.parentElement ?? undefined;
});

const menu = useTemplateRef<InstanceType<typeof Menu>>('menu');

watch(() => taskMenu.revision, () => {
    if (taskMenu.host !== props.host || !taskMenu.task || !taskMenu.event) return;
    nextTick(() => {
        menu.value?.toggle(taskMenu.event!, taskMenu.target ?? undefined);
    });
});
</script>

<template>
    <Menu
        v-if="overlayParent"
        ref="menu"
        :model="(menuButtons as MenuItem[])"
        :append-to="overlayParent"
        :pt:root:onclick="(e: Event) => e.stopPropagation()"
        popup
    >
        <template #itemicon="{ class: cls, item }">
            <component :is="item.icon" :class="cls" />
        </template>
    </Menu>
</template>
