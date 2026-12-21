<script setup lang="ts">
import { Optional } from '@/utils/main';
import { getCurrentInstance, onMounted, ref, watch } from 'vue';
import SpinnerIcon from '~icons/prime/spinner';
import SlidersIcon from '~icons/prime/sliders-h';

const props = defineProps<{
    /**
     * 加载中状态下，展示加载中图标且不接受点击，不触发点击回调
     */
    loading?: boolean;

    /**
     * 按钮点击回调
     */
    onClick?: (e: PointerEvent) => any;

    /**
     * 按钮的文本
     */
    /**
     * 按钮文本：直接字符串，或返回字符串的getter（getter在渲染/监听时求值，支持随语言切换实时更新）
     */
    label?: string | (() => string);

    /**
     * 旁边的「下载选项」按钮点击回调  
     * 不提供时不显示这个按钮
     */
    onOptionsClick?: (e: PointerEvent) => any;

    /**
     * 「下载选项」按钮的无障碍文本/工具提示
     */
    optionsLabel?: string | (() => string);
}>()

const loading = ref(props.loading ?? false);
watch(() => props.loading, val => loading.value = val);
const label = ref(resolveLabel(props));
watch(() => resolveLabel(props), val => label.value = val ?? '');

/**
 * 解析按钮文本：字符串原样返回，getter形式调用求值（调用内部t()时会追踪i18n locale，实现响应式）
 */
function resolveLabel(p: typeof props): string {
    return typeof p.label === 'function' ? p.label() : p.label ?? '';
}
const onClick = ref(props.onClick);
watch(() => props.onClick, val => onClick.value = val);

const optionsLabel = ref(resolveText(props.optionsLabel));
watch(() => resolveText(props.optionsLabel), val => optionsLabel.value = val ?? '');

function resolveText(value: string | (() => string) | undefined): string {
    return typeof value === 'function' ? value() : value ?? '';
}

async function buttonClick(e: PointerEvent) {
    loading.value = true;
    await Promise.resolve(onClick.value?.(e));
    loading.value = false;
}

// button 继承 Shadow DOM 外的样式
// 去除createShadowApp添加的text-base类名即可
const instance = getCurrentInstance();
onMounted(() => {
    const span = instance?.root.vnode.el?.parentElement as Optional<HTMLSpanElement>;
    span?.classList.remove('text-base');
});

defineExpose({ loading, label, onClick });
</script>

<template>
    <span class="inline-flex items-stretch">
        <!-- 左侧：下载。分隔符本身不属于任何一侧，点它不应该触发任何动作 -->
        <span
            class="inline-flex cursor-pointer items-center"
            :class="onOptionsClick ? 'pr-1.5' : ''"
            @click="buttonClick"
        >
            <SpinnerIcon v-show="loading"
                class="animate-spin brightness-75 cursor-not-allowed"
            />
            <span v-show="!loading">{{ label }}</span>
        </span>
        <span
            v-if="onOptionsClick"
            class="w-px shrink-0 cursor-default self-stretch bg-current/30"
            aria-hidden="true"
        />
        <button
            v-if="onOptionsClick"
            type="button"
            class="inline-flex cursor-pointer items-center self-stretch border-0 bg-transparent py-0 pr-0 pl-1.5 leading-none opacity-80 transition-opacity hover:opacity-100"
            :title="optionsLabel"
            :aria-label="optionsLabel"
            @click="onOptionsClick"
        >
            <SlidersIcon class="size-[1em]" />
        </button>
    </span>
</template>
