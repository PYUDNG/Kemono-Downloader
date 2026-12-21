<script setup lang="ts">
import Dialog from '@/volt/Dialog.vue';
import Button from '@/volt/Button.vue';
import Checkbox from '@/volt/Checkbox.vue';
import CheckIcon from '~icons/prime/check';
import AngleRightIcon from '~icons/prime/angle-right';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { i18nKeys } from '@/i18n/utils.js';
import type { FileCategory } from '../../types/model.js';
import { FILE_CATEGORIES } from '../../file-selection.js';
import {
    cancelDownloadOptions,
    clearDownloadSelection,
    confirmDownloadOptions,
    downloadOptions,
    selectAllDownloadTypes,
    toggleDownloadCategory,
    toggleDownloadExtension,
} from '../download-options.js';

const { t } = useI18n();
const $opts = i18nKeys.$downloader.$downloadOptions;
const $categories = $opts.$categories;

const visible = computed({
    get: () => downloadOptions.visible,
    set: (value: boolean) => {
        if (!value) cancelDownloadOptions();
    },
});

/** 按类别汇总的类型卡片（只保留本次出现过的类别） */
const categoryCards = computed(() => FILE_CATEGORIES.map(category => {
    const stats = downloadOptions.summary.extensions.filter(stat => stat.category === category);
    const total = stats.reduce((sum, stat) => sum + stat.count, 0);
    const selected = stats.filter(stat => downloadOptions.selectedExts.includes(stat.ext)).length;
    const state: 'on' | 'partial' | 'off' =
        selected === 0 ? 'off' : selected === stats.length ? 'on' : 'partial';
    return { category, total, state };
}).filter(card => card.total > 0));

const selectedCount = computed(() => downloadOptions.summary.extensions
    .filter(stat => downloadOptions.selectedExts.includes(stat.ext))
    .reduce((sum, stat) => sum + stat.count, 0));

const allSelected = computed(() => downloadOptions.presentExts.length > 0
    && downloadOptions.presentExts.every(ext => downloadOptions.selectedExts.includes(ext)));

const downloadLabel = computed(() => {
    if (selectedCount.value === 0) return t($opts.$download);
    if (allSelected.value) return t($opts.$downloadAll, { total: downloadOptions.summary.total });
    return t($opts.$downloadSelected, { count: selectedCount.value });
});

const selectedFilesText = computed(() => selectedCount.value === 0
    ? t($opts.$emptySelection)
    : t($opts.$selectedFiles, { selected: selectedCount.value, total: downloadOptions.summary.total }));

const extLabel = (ext: string) => ext === '' ? t($opts.$noExtension) : ext;

function isSelected(ext: string): boolean {
    return downloadOptions.selectedExts.includes(ext);
}

const extInputId = (ext: string) => `kd-download-option-ext-${ ext || 'none' }`;

const extOpen = ref(false);

function toggleCategory(category: FileCategory): void {
    toggleDownloadCategory(category);
}
</script>

<template>
    <Dialog
        v-model:visible="visible"
        :header="t($opts.$title)"
        class="w-[min(92vw,34rem)]"
        append-to="self"
        dismissable-mask
        modal
    >
        <div class="flex flex-col gap-4">
            <div class="flex flex-col gap-2">
                <div class="flex items-center justify-between gap-2">
                    <span class="text-sm text-surface-500 dark:text-surface-400">{{ t($opts.$typesLabel) }}</span>
                    <span class="flex items-center">
                        <Button variant="text" size="small" @click="selectAllDownloadTypes">
                            {{ t($opts.$selectAll) }}
                        </Button>
                        <Button variant="text" size="small" @click="clearDownloadSelection">
                            {{ t($opts.$clear) }}
                        </Button>
                    </span>
                </div>

                <div class="flex flex-wrap gap-2">
                    <button
                        v-for="card of categoryCards"
                        :key="card.category"
                        type="button"
                        role="checkbox"
                        :aria-checked="card.state === 'on' ? 'true' : card.state === 'partial' ? 'mixed' : 'false'"
                        class="inline-flex cursor-pointer select-none items-center gap-1.5 rounded-md border px-2.5 py-1 text-sm transition-colors"
                        :class="card.state === 'off'
                            ? 'border-surface-200 text-surface-700 hover:bg-surface-100 dark:border-surface-700 dark:text-surface-0 dark:hover:bg-surface-800'
                            : 'border-primary bg-highlight text-primary'"
                        @click="toggleCategory(card.category)"
                    >
                        <span
                            class="flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border"
                            :class="card.state === 'on'
                                ? 'border-primary bg-primary text-primary-contrast'
                                : card.state === 'partial'
                                    ? 'border-primary'
                                    : 'border-surface-300 dark:border-surface-700'"
                        >
                            <CheckIcon v-if="card.state === 'on'" class="h-3 w-3" />
                            <span v-else-if="card.state === 'partial'" class="h-0.5 w-2 rounded bg-primary" />
                        </span>
                        <span>{{ t($categories + '.' + card.category) }}</span>
                        <span class="text-sm text-surface-500 dark:text-surface-400">{{ card.total }}</span>
                    </button>
                </div>
            </div>

            <div class="flex flex-col gap-1">
                <button
                    type="button"
                    class="flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 py-1 text-left text-base text-surface-700 dark:text-surface-0"
                    :aria-expanded="extOpen"
                    @click="extOpen = !extOpen"
                >
                    <AngleRightIcon class="transition-transform" :class="{ 'rotate-90': extOpen }" />
                    <span>{{ t($opts.$byExtension) }}</span>
                    <span class="ml-auto text-sm text-surface-500 dark:text-surface-400">
                        {{ t($opts.$extensionCount, {
                            selected: downloadOptions.selectedExts.length,
                            total: downloadOptions.presentExts.length,
                        }) }}
                    </span>
                </button>

                <div
                    v-if="extOpen"
                    class="grid grid-cols-2 gap-x-5 gap-y-1.5 rounded-lg border border-surface-200 bg-surface-50 p-2 dark:border-surface-700 dark:bg-surface-950"
                >
                    <label
                        v-for="stat of downloadOptions.summary.extensions"
                        :key="stat.ext"
                        :for="extInputId(stat.ext)"
                        class="flex cursor-pointer items-center gap-2 text-sm"
                    >
                        <Checkbox
                            :input-id="extInputId(stat.ext)"
                            binary
                            :model-value="isSelected(stat.ext)"
                            @update:model-value="toggleDownloadExtension(stat.ext)"
                        />
                        <span class="font-mono text-sm">{{ extLabel(stat.ext) }}</span>
                        <span class="ml-auto text-sm text-surface-500 dark:text-surface-400">{{ stat.count }}</span>
                    </label>
                </div>
            </div>
        </div>

        <template #footer>
            <div class="flex w-full items-center justify-between gap-3">
                <span class="text-sm text-surface-500 dark:text-surface-400">{{ selectedFilesText }}</span>
                <span class="flex items-center gap-2">
                    <Button variant="text" @click="cancelDownloadOptions">{{ t($opts.$cancel) }}</Button>
                    <Button :disabled="selectedCount === 0" @click="confirmDownloadOptions">{{ downloadLabel }}</Button>
                </span>
            </div>
        </template>
    </Dialog>
</template>
