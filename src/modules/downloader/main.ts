import { createShadowApp, persistShadowHost, registerLocalizedMenuCommand, toast } from "@/utils/main";
import { defineModule } from "../types.js";
import * as providers from './providers/main.js';
import { registerModule } from "../settings/main.js";
import i18n, { i18nKeys } from "@/i18n/main.js";
import { globalStorage, makeStorageRef } from '@/storage.js';
import App from './gui/app.vue';
import AppTaskDetail from './gui/app-taskdetail.vue';
import { computed, markRaw, reactive, watch } from "vue";
import FilenameHelpComp from "./gui/setting-help/Filename.vue";
import ProviderHelpComp from "./gui/setting-help/Provider.vue";
import { BaseDownloadProvider, PROVIDER_ORDER } from "./types/base/provider.js";
import { featureSupported } from "./types/base/capabilities.js";
import type { EngineCapability, Feature } from "./types/base/capabilities.js";
import type { ProviderType } from "./types/base/provider.js";
import { TaskStore } from "./types/base/task-store.js";
import { currentEngine } from "./engine.js";
import { DisabledGUI } from "../settings/types.js";
import { firstError, hasPendingRetry } from "./types/base/state.js";
import { downloaderUI } from "./gui/store.js";
import type { TabBucket } from "./gui/status-view.js";
import { getFilenameTemplate } from "./utils/main.js";
import type { DownloadOptions, ExpandFn, Resource } from "./types/model.js";
export { default as gui } from './gui/app.vue';
import DownloadIcon from '~icons/prime/download';
import FileEditIcon from '~icons/prime/file-edit';
import ImageIcon from '~icons/prime/image';
import FolderIcon from '~icons/prime/folder';
import ARALIcon from '~icons/prime/arrow-right-arrow-left';
import AlignJustifyIcon from '~icons/prime/align-justify';
import PrimeRefresh from '~icons/prime/refresh'
import HistoryIcon from '~icons/prime/history';

const t = i18n.global.t;
const storage = globalStorage.withKeys('downloader');

// 翻译key前缀
const $downloader = i18nKeys.$downloader;
const $settings = $downloader.$settings;
const $gui = $downloader.$gui;

// 模块定义
export default defineModule({
    id: 'downloader',
    name: t(i18nKeys.$downloader.$name),
});

// 设置项
registerModule({
    id: 'downloader',
    name: computed(() => t($settings.$label)),
    items: [{
        id: 'provider',
        type: 'select',
        label: computed(() => t($settings.$provider.$label)),
        caption: computed(() => t($settings.$provider.$caption)),
        icon: DownloadIcon,
        help: markRaw(ProviderHelpComp),
        props: {
            optionLabel: 'label',
            optionValue: 'value',
            // 顺序由 PROVIDER_ORDER 决定：ESM 命名空间的键按字母序枚举，直接用 Object.keys 会把 aria2 排到最前
            options: computed(() => PROVIDER_ORDER
                .filter(name => name in providers)
                .map(name => ({
                    label: t($settings.$provider.$options + '.' + name),
                    value: name,
                }))),
        },
        value: makeStorageRef('provider', storage, true, false),
        group: 'regular',
    }, {
        id: 'filename',
        type: 'text',
        icon: FileEditIcon,
        label: computed(() => t($settings.$filename.$label)),
        help: markRaw(FilenameHelpComp),
        props: {
            placeholder: storage.default('filename'),
        },
        value: makeStorageRef('filename', storage, true, false),
        group: 'regular',
    }, {
        id: 'noCoverFile',
        type: 'switch',
        icon: ImageIcon,
        label: computed(() => t($settings.$noCoverFile)),
        value: makeStorageRef('noCoverFile', storage, true, false),
        group: 'regular',
    }, {
        id: 'downloadOriginalImage',
        type: 'switch',
        icon: ImageIcon,
        label: computed(() => t($settings.$downloadOriginalImage.$label)),
        caption: computed(() => t($settings.$downloadOriginalImage.$caption)),
        value: makeStorageRef('downloadOriginalImage', storage, true, false),
        group: 'regular',
    }, {
        id: 'textContent',
        type: 'select',
        label: computed(() => t($settings.$textContent.$label)),
        caption: computed(() => t($settings.$textContent.$caption)),
        icon: AlignJustifyIcon,
        props: {
            optionLabel: 'label',
            optionValue: 'value',
            options: computed(() => ['none', 'txt', 'html'].map(val => ({
                label: t($settings.$textContent.$options + '.' + val),
                value: val,
            }))),
        },
        value: makeStorageRef('textContent', storage, true, false),
        disabled: featureRelatedDisabled(
            'textContent',
            provider => ({
                text: t(
                    $settings.$textContent.$featureNotSupported + '.' + provider, {
                        provider: t($settings.$provider.$options + '.' + provider),
                    }
                ),
                value: 'none',
            }),
        ),
        group: 'regular',
    }, {
        id: 'rememberDownloadOptions',
        type: 'switch',
        icon: HistoryIcon,
        label: computed(() => t($settings.$rememberDownloadOptions.$label)),
        caption: computed(() => t($settings.$rememberDownloadOptions.$caption)),
        value: makeStorageRef('rememberDownloadOptions', storage, true, false),
        group: 'regular',
    }, {
        id: 'concurrent',
        type: 'number',
        icon: ARALIcon,
        label: computed(() => t($settings.$concurrent.$label)),
        caption: computed(() => t($settings.$concurrent.$caption)),
        props: {
            placeholder: storage.default('concurrent').toString(),
        },
        value: makeStorageRef('concurrent', storage, true, false),
        disabled: featureRelatedDisabled(
            'concurrent',
            provider => ({
                text: t(
                    $settings.$concurrent.$featureNotSupported + '.' + provider, {
                        provider: t($settings.$provider.$options + '.' + provider),
                    }
                ),
                value: -1,
            }),
        ),
        group: 'regular',
    }, {
        id: 'auto-retry',
        type: 'number',
        label: computed(() => t($settings.$autoRetry.$label)),
        caption: computed(() => t($settings.$autoRetry.$caption)),
        icon: PrimeRefresh,
        props: {
            placeholder: storage.default('autoRetry').toString(),
        },
        value: makeStorageRef('autoRetry', storage, true, false),
        group: 'regular',
    }, {
        id: 'abortFiles',
        type: 'select',
        icon: FolderIcon,
        label: computed(() => t($settings.$abortFiles.$label)),
        caption: computed(() => t($settings.$abortFiles.$caption)),
        value: makeStorageRef('abortFiles', storage, true, false),
        props: {
            optionLabel: 'label',
            optionValue: 'value',
            options: computed(() => ['prompt', 'delete', 'preserve'].map(action => ({
                label: t($settings.$abortFiles.$options + '.' + action),
                value: action,
            }))),
        },
        disabled: (function() {
            const provider = makeStorageRef('provider', storage);
            return computed(() => 
                featureSupported(providers[provider.value as ProviderType].capabilities, 'abortFiles') ?
                    false :
                    ({
                        text: t($settings.$featureNotSupported, {
                            provider: t($settings.$provider.$options + '.' + provider.value),
                        }),
                        props: {
                            class: 'text-yellow-500'
                        },
                        value: 'preserve',
                    } satisfies DisabledGUI)
            );
        }) (),
        group: 'regular',
    }],
    index: 1,
    groups: [{
        id: 'regular',
        name: computed(() => t($settings.$group)),
        index: 1,
    }],
});

// 初始化下载器：任务归 TaskStore 所有，provider 只是“当前默认下载方式”
// 共享同一个 store，因此不同下载器的任务可以混在同一份列表里（见 docs/design/provider-decoupling.md）
const taskStore = new TaskStore();

function createProvider(type: ProviderType): BaseDownloadProvider {
    return reactive(new providers[type](taskStore)) as unknown as BaseDownloadProvider;
}

let provider = createProvider(storage.get('provider'));

// 热切换：只替换“新建任务使用的下载器”；已有任务各自钉住了 engine，会继续用原下载器完成
watch(currentEngine, value => {
    const type = (value ?? storage.default('provider')) as ProviderType;
    if (!(type in providers) || provider.name === type) return;
    provider = createProvider(type);
});

// 创建GUI
const { host: hostTaskDetail } = createShadowApp(AppTaskDetail, {
    props: { provider },
    options: {
        app: {},
    }
});
// 常驻UI：宿主SPA重渲染会移除body下的元素，注册后自动挂回
persistShadowHost(hostTaskDetail);

const { host } = createShadowApp(App, {
    props: { provider },
    options: {
        app: {},
    }
});
persistShadowHost(host);

registerLocalizedMenuCommand('kd-show-ui', () => t($downloader.$showUi), () => showUI('active'))

// 「一键重试」只存在可重试的失败时才注册：否则菜单里没有可操作的对象
registerLocalizedMenuCommand('kd-retry-failed', () => t($gui.$retryAll), () => {
    // 菜单项在可见时才会被注册；这里仍做一次校验，覆盖“菜单打开后失败项被重试完”的竞态
    if (!provider.hasRetryableTargets()) {
        toast({
            severity: 'info',
            summary: t($gui.$retryAllEmpty),
            life: 3000,
        });
        return;
    }

    showUI('error');
    provider.retryFailed();
}, { visible: () => provider.hasRetryableTargets() })

/**
 * 下载一个资源（资源树根）  
 * 页面流工厂在调用前先用站点adapter将下载意图解析为资源
 * @param resource 站点adapter解析出的资源
 * @param expand 站点adapter提供的展开函数
 * @param siteId 站点ID（用于解析站点专属文件名模板）
 * @param downloadOptions 本次下载的选项（「下载选项」弹窗的产物）；缺省 = 不筛选
 */
export async function downloadResource(resource: Resource, expand: ExpandFn, siteId?: string, downloadOptions?: DownloadOptions) {
    const template = getFilenameTemplate(siteId);
    // 注：provider的download可能为异步（如fsa需先获取目录句柄），统一await
    await Promise.resolve(provider.download(resource, expand, template, downloadOptions));
    downloaderUI.open('active');
}

export function showUI(tab?: TabBucket) {
    downloaderUI.open(tab);
}

/**
 * 当前默认下载器支持的能力  
 * 站点流程在打开「下载选项」前按它计算「有效偏好」（与真正下载时的策略层判定保持一致，
 * 例如 aria2 不支持保存文字内容时，预览里就不该出现文字内容文件）
 */
export function currentDownloadCapabilities(): readonly EngineCapability[] {
    return providers[currentEngine.value as ProviderType].capabilities;
}

/**
 * 当前下载状态（任务执行状态的高层聚合）  
 * - `'downloading'`: 存在执行中的任务（init/queue/ongoing），优先级最高
 * - `'paused'`: 无执行中任务，但存在已暂停任务
 * - `'none'`: 既无执行中也无暂停任务
 */
export const downloadState = computed<'none' | 'downloading' | 'paused'>(() => {
    const tasks = provider.tasks;
    // `finalizing` 是下载结束后的收尾工作（如打包成 zip），同样属于「正在忙」，不应放行关闭页面
    if (tasks.some(t => ['init', 'queue', 'ongoing', 'finalizing'].includes(t.progress.status) || hasPendingRetry(t))) return 'downloading';
    if (tasks.some(t => t.progress.status === 'paused')) return 'paused';
    return 'none';
});

/**
 * 是否存在失败任务（用于标题 [!] 标记）
 */
export const hasFailedTasks = computed(() => provider.tasks.some(task =>
    firstError(task) !== null,
));

/**
 * 根据当前provider是否支持某一特定feature决定设置项是否禁用
 * @param provider 若当前provider支持此feature，则**不禁用**；反之为禁用
 * @param gui 当被禁用时，在界面上展示什么文本提示；入参为当前provider，
 *            返回{ text, value }等提示信息（工厂形式：在响应式计算内调用，保证文本随语言实时更新）
 * @returns 表示设置项禁用状态的响应式变量，可以直接填入SettingItem的disabled属性
 */
function featureRelatedDisabled(
    feature: Feature,
    gui: (provider: ProviderType) => Partial<DisabledGUI> | undefined) {
    return computed<boolean | DisabledGUI>(() => {
        const provider = currentEngine.value as ProviderType;
        const entry = gui(provider);
        return featureSupported(providers[provider].capabilities, feature) ?
            false :
            ({
                text: entry?.text ??
                    t($settings.$featureNotSupported, { provider }),
                props: entry?.props ??
                    { class: 'text-yellow-500' },
                value: entry?.value,
            })
    });
}
