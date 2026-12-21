import { GM_getValue, GM_setValue, GM_deleteValue, GM_listValues, GM_addValueChangeListener } from "$";
import { deepEqual, HintedString, UserscriptStorage } from "@/utils/main.js";
import { ref, watch } from "vue";
import type { ProviderType } from "./modules/downloader/types/base/provider.js";
import type { RememberedDownloadOptions } from "./modules/downloader/types/model.js";
import { LogPage } from "./modules/debugging/types.js";

/**
 * 全局作用域的用户存储管理器
 */
export const globalStorage = new UserscriptStorage(
    { GM_getValue, GM_setValue, GM_deleteValue, GM_listValues, GM_addValueChangeListener },
    {
        api: {
            /**
             * API缓存有效期  
             * 单位：分钟
             */
            cacheExpires: 60 as number,
        },
        downloader: {
            /**
             * 使用哪种下载器
             */
            provider: 'browser' as ProviderType,

            /**
             * 文件名命名模板（通用，所有站点兜底）
             */
            filename: '{Name}' as string,

            /**
             * 各站点的专属文件名命名模板（优先级高于通用模板）
             */
            filenameBySite: {} as Record<string, string>,

            /**
             * 是否不下载封面图文件
             */
            noCoverFile: false as boolean,

            /**
             * 是否下载原图（而非缩略图）
             */
            downloadOriginalImage: true as boolean,

            /**
             * 取消下载任务时，如何处理该任务中已下载的文件
             */
            abortFiles: 'prompt' as 'prompt' | 'delete' | 'preserve',

            /**
             * 并行下载数量
             */
            concurrent: 5 as number,

            /**
             * 是否下载文字内容
             */
            textContent: 'none' as 'none' | 'txt' | 'html',

            /**
             * 是否记住「自定义下载」的上次选项
             */
            rememberDownloadOptions: true as boolean,

            /**
             * 上次在「自定义下载」里确认的选项（目前含文件类型筛选；只在下次打开面板时沿用；null = 未记录/不限）
             */
            lastDownloadOptions: null as RememberedDownloadOptions | null,

            /**
             * 自动重试次数
             */
            autoRetry: 3 as number,

            /**
             * 不同provider自己的设置空间
             */
            providerSettings: {
                browser: {
                    /**
                     * 是否把本次下载打包成单个 zip 文件（内容先暂存在浏览器存储里）
                     */
                    zip: false as boolean,
                },
                fsa: {},
                aria2: {
                    endpoint: 'http://127.0.0.1:6800/jsonrpc',
                    secret: '' as string,
                    dir: '' as string,
                    interval: 1 as number,
                },
            },
        },
        settings: {
            /**
             * 设置项输入时是否保持帮助文本常态化显示（如果有）
             */
            helpOnInput: true as boolean,
        },
        appearance: {
            /**
             * 界面语言：`'auto'`跟随浏览器语言
             */
            language: 'auto' as 'auto' | 'zh-Hans' | 'zh-Hant' | 'en',

            /**
             * 深色模式：`'system'`跟随系统偏好
             */
            darkMode: 'dark' as 'system' | 'light' | 'dark',

            /**
             * 主题色预设id（`'custom'`使用自定义颜色）
             */
            themeColor: 'default' as string,

            /**
             * 自定义主题色（hex）
             */
            customColor: '#ea712f' as string,
        },
        debugging: {
            saveLogs: false as boolean,
            /** 可以存入任何可序列化的数据，数据格式取决于你的序列化方法 */
            logs: [] as LogPage[],
        },
        misc: {
            /**
             * 存在下载中/已暂停任务时，关闭标签页前是否弹出确认提示
             */
            confirmClose: true as boolean,

            /**
             * 下载中/已暂停时，是否在标签页标题前添加状态标记（[↓] / [⏸]）
             */
            titleIndicator: true as boolean,
        },
    }
);

/**
 * 生成某一存储项的响应式变量，存储值与变量值之间实时同步
 * @param key 存储键
 * @param storage 用户存储管理器实例
 * @param autoClear 当响应式变量被修改为空值时，是否从存储空间删除此条目以恢复默认值；默认为false，为true时`['', null, undefined]`中的值被认为是空值，也可以传入自己的空值数组以自定义
 * @param useDefaultValue 当默认值实际未写入存储时，变量值是否设置为默认值，为false时，变量值为undefined；默认为true
 * @returns 
 */
export function makeStorageRef<
    K extends HintedString<keyof D & string>,
    D extends Record<string, any>
>(
    key: K,
    storage: UserscriptStorage<D> = globalStorage as unknown as UserscriptStorage<D>,
    autoClear: boolean | any[] = ['', null, undefined],
    useDefaultValue: boolean = true,
) {
    const val = ref(storage.get(key));
    autoClear === true && (autoClear = [null, undefined, '']);
    autoClear === false && (autoClear = []);

    storage.watch(key, (_key, _oldVal, newVal, _remote) => {
        // 仅当存储和变量确实不再同步时，才更新变量值
        if (!deepEqual(val.value, newVal)) {
            // 若存储当前值已不是本次回调的newVal（期间发生了更新的写入），说明本次回调已过期，忽略
            // 防止快速连续写入（如颜色选择器拖拽）时过期回调覆盖新值，并与写回watch形成A↔B振荡
            if (!deepEqual(storage.get(key), newVal)) return;
            // 接收到的新值有可能确实是存储中的实际值，也有可能在存储中此键已不存在，此时回调的值为默认值
            if (storage.has(key) || useDefaultValue) {
                // 是实际值 或者 指定了使用默认值
                val.value = newVal;
            } else {
                // 是默认值 并且 指定了不使用默认值
                val.value = undefined;
            }
        }
    });
    watch(val, value => {
        if (autoClear.includes(value)) {
            // 当为空值时，删除存储条目以回退到默认值
            storage.has(key) && storage.delete(key)
        } else {
            // 不为空值，就需要考虑是否写入存储
            if (!deepEqual(storage.get(key), value)) {
                // 当存储和变量不同步时，写入存储
                storage.set(key, value);
            } else {
                // 变量和存储值一致，一般来说不需要写入存储
                if (!storage.has(key) && value !== undefined) {
                    // 但是如果存储值未写入且变量值不是代表未写入的undefined，
                    // 那就说明存储（空的）和变量（不是空的）还是不同步（只不过都表现为默认值而通过了值相等性对比）
                    // 此时就得写入一下存储了
                    storage.set(key, value);
                }
            }
        }
    });
    return val;
};
