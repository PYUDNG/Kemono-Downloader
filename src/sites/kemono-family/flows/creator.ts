// 创作者页面流程（Kemono系）：挂载下载按钮，弹出帖子选择器，下载所选帖子

import { createShadowApp, persistShadowHost, logger as globalLogger, Nullable, Optional, toast } from '@/utils/main.js';
import { defineModule } from '@/modules/types.js';
import { currentDownloadCapabilities, downloadResource } from '@/modules/downloader/main.js';
import { effectivePreferences, readDownloadPreferences } from '@/modules/downloader/policy.js';
import { openDownloadOptions } from '@/modules/downloader/gui/download-options.js';
import { previewItemsFromPostsItem } from '../file-preview.js';
import PostsDialog from '../components/PostsSelector/PostsDialog.vue';
import { isErrorResponse } from '@/modules/api/main.js';
import type { Site, DownloadRequest } from '../../types.js';
import type { PageDefinition, SiteApi, SiteCapabilities } from '../types.js';
import type { PostInfo } from '../api-types/common.js';
import { App, computed, reactive, watch } from 'vue';
import type { PageState } from 'primevue';
import i18n, { i18nKeys } from '@/i18n/main.js';
import type { PostsApiItem } from '../api-types/posts.js';
import { ToastMessageOptions } from 'primevue';
import PrimeDownload from '~icons/prime/download';
import PrimeTimes from '~icons/prime/times';
import { mountDownloadButton, waitForDetach } from './mount.js';

const t = i18n.global.t;
const $creator = i18nKeys.$creator;
const $optionsButton = i18nKeys.$downloader.$downloadOptions.$buttonLabel;
const logger = globalLogger.withPath('pages', 'creator');

/**
 * 创作者页面流程所需的上下文（Kemono系家族依赖 + 通用site）
 */
export interface KemonoCreatorContext {
    /**
     * 通用site（提供resolve/expand/id）
     */
    site: Site;
    /**
     * 创作者页定义（URL匹配/挂载点/请求解析）
     */
    page: PageDefinition;
    /**
     * 家族API访问
     */
    api: SiteApi;
    /**
     * 家族能力位（如搜索最小长度）
     */
    capabilities: SiteCapabilities;
}

/**
 * 创建创作者页面模块（Kemono系）  
 * 页面URL解析、API访问、能力差异全部来自上下文
 */
export function createKemonoCreatorModule({ site, page, api, capabilities }: KemonoCreatorContext) {
    /**
     * 存储当前用户输入的筛选文本  
     * 以方便在翻页时使用同样的筛选文本访问api
     */
    let search: string | undefined = undefined;
    // 注：页码不需要存，因为筛选文本改变时页码会自动复原到第一页（PostList内部实现如此）

    /**
     * 探测代次：用于竞态守卫，仅最后一次探测的结果生效  
     * （翻页/切换筛选会触发多次探测，避免旧探测结果覆盖新结果）
     */
    let probeSeq = 0;

    /**
     * 已加载过的帖子数据缓存（按帖子 id）  
     * 「下载选项」面板需要按文件类型估算所选帖子的文件，列表接口已带附件名，不必重新请求
     */
    const postCache = new Map<string, PostsApiItem>();
    const cachePosts = (posts: readonly PostsApiItem[]) => {
        for (const post of posts) postCache.set(post.id, post);
    };

    /**
     * 探测创作者全部作品总数并更新分页器  
     * 仅当站点提供`resolveTotalCount`能力（API不返回总数）时使用；
     * 第一页未满时无需探测（总数即已加载数）；探测失败静默回退，不阻塞UI
     * @param loaded 已加载条数（探测起点，避免重复请求第一页）
     * @param query 当前筛选文本（探测筛选后的总数）
     */
    async function probeTotalCount(loaded: number, query?: string) {
        const resolver = capabilities.resolveTotalCount;
        const request = currentRequest();
        if (!resolver || !request || loaded < (props.rows ?? 50)) return;
        const seq = ++probeSeq;
        // 每探测完一页即更新分页器（分页器页数随累计总数渐进增长）；仅最后一次探测生效
        const onProgress = (partialTotal: number) => {
            if (seq === probeSeq) props.total = partialTotal;
        };
        try {
            const total = await resolver({
                service: request.service,
                creatorId: request.creatorId,
                query,
                loaded,
                onProgress,
            });
            if (seq === probeSeq && total !== null) props.total = total;
        } catch (err) {
            // 探测失败：保持已加载数量，不影响浏览/下载
            logger.asLevel('Warning', err);
        }
    }

    /**
     * 传入PostsDialog根组件的属性
     * 注：不用ComponentProps注解——reactive对computed的UnwrapRef推断会被复杂目标类型的上下文检查干扰，
     * 故让reactive自行推断，再在createShadowApp调用处以组件props类型校验
     */
    const props = reactive({
        header: computed(() => t($creator.$gui.$postsSelector.$header)),
        posts: [] as PostsApiItem[],
        rows: 50,
        total: 0,
        mode: 'remote' as const,
        selectedPosts: [] as PostInfo[],
        buttons: [{
            type: 'secondary' as const,
            label: computed(() => t($creator.$gui.$postsSelector.$buttons.$cancel)),
            disabled: false,
            icon: PrimeTimes,
            onclick(_submit: () => void, cancel: () => void) {
                cancel();
            },
        }, {
            type: 'primary' as const,
            label: computed(() => t($creator.$gui.$postsSelector.$buttons.$download)),
            disabled: true,
            icon: PrimeDownload,
            onclick(submit: () => void, _cancel: () => void) {
                submit();
            },
        }],
        async onPageUpdate(page: PageState) {
            const allPosts = await api.posts({
                ...currentRequest()!,
                index: page.first,
                query: search,
            });
            if (isErrorResponse(allPosts)) throw new Error(allPosts.error);
            cachePosts(allPosts);
            props.posts.splice(0, props.posts.length, ...allPosts);
        },
        async onFilter(keyword: string) {
            // 站点能力：搜索关键字最小长度（如pawchive要求至少3字符）
            if (keyword.length < capabilities.searchMinLength) return;
            search = keyword;
            const allPosts = await api.posts({
                ...currentRequest()!,
                query: keyword,
            });
            if (isErrorResponse(allPosts)) throw new Error(allPosts.error);
            cachePosts(allPosts);
            props.posts.splice(0, props.posts.length, ...allPosts);
            // 筛选结果同样需要探测总数（站点API不提供总数时）
            probeTotalCount(allPosts.length, keyword);
        },
        async onSelectAll(_e: PointerEvent) {
            // 展示加载中Toast
            const message: ToastMessageOptions = {
                closable: false,
                summary: t($creator.$gui.$selectAllPages.$summary),
                detail: t($creator.$gui.$selectAllPages.$detail),
                severity: 'info',
            };
            toast.add(message);

            // 加载全部页数据
            const allPosts: PostsApiItem[] = [];
            for (let i = 0; ; i += 50) {
                const page = await api.posts({
                    ...currentRequest()!,
                    index: i,
                    query: search,
                });
                if (isErrorResponse(page) || page.length === 0) break;
                allPosts.push(...page);
            }
            cachePosts(allPosts);

            // 全部选中
            const infos = allPosts.map(post => ({
                service: post.service,
                creatorId: post.user,
                postId: post.id,
            }));
            root.selectedPosts.splice(
                0,
                root.selectedPosts.length,
                ...infos
            );

            // 移除加载中Toast
            toast.remove(message);
        },
    })
    const { host, root } = createShadowApp(PostsDialog, {
        options: {
            app: {},
        },
        props: props,
    });
    // 常驻UI：宿主SPA重渲染会移除body下的元素，注册后自动挂回
    persistShadowHost(host);

    // 帖子选择器：当选中数量为0时禁用提交按钮
    watch(() => root.selectedPosts.length, length => props.buttons![1].disabled = length === 0);

    /**
     * 从当前页面路径解析创作者请求（供对话框分页/筛选使用）
     */
    function currentRequest(): Extract<DownloadRequest, { kind: 'creator' }> | null {
        const request = page.parseRequest(location.pathname);
        if (!request || request.kind !== 'creator') return null;
        return request as Extract<DownloadRequest, { kind: 'creator' }>;
    }

    /**
     * 打开帖子选择器，并按用户选择创建下载任务  
     * @param withOptions 是否先打开「下载选项」面板（按文件类型等筛选）
     */
    async function pickAndDownload(withOptions: boolean): Promise<void> {
        const request = currentRequest();
        if (!request) return;

        const [creator, allPosts] = await Promise.all([
            api.profile({
                service: request.service,
                creatorId: request.creatorId,
            }),
            api.posts({
                service: request.service,
                creatorId: request.creatorId,
            }),
        ]);
        if (isErrorResponse(creator)) throw new Error(creator.error);
        if (isErrorResponse(allPosts)) throw new Error(allPosts.error);
        cachePosts(allPosts);
        props.posts = allPosts;
        props.total = creator.post_count ?? allPosts.length;
        props.selectedPosts = [];

        // 站点API不提供总数时（如pawchive）：后台探测真实总数，分页器页数自动更新
        probeTotalCount(allPosts.length);

        const infos = await root.show().catch(() => null) as Nullable<PostInfo[]>;
        if (!infos) return;

        // 用户选择了需要下载的Posts
        const resource = site.resolve({
            kind: 'batch',
            name: creator.name,
            requests: infos.map(info => ({
                kind: 'post',
                service: info.service,
                creatorId: info.creatorId,
                postId: info.postId,
            })),
        });

        if (!withOptions) {
            downloadResource(resource, site.expand, site.id);
            return;
        }

        // 用已加载的列表数据估算文件类型（不额外请求）；缺失数据的帖子跳过
        const preferences = effectivePreferences(readDownloadPreferences(), currentDownloadCapabilities());
        const items = infos.flatMap(info => {
            const post = postCache.get(info.postId);
            return post ? previewItemsFromPostsItem(post, preferences) : [];
        });
        const options = await openDownloadOptions({ items });
        if (!options) return;

        downloadResource(resource, site.expand, site.id, options);
    }

    return defineModule({
        id: 'creator',
        name: t($creator.$name),
        checkers: page.checkers,
        // 页面级UI：同类型页面跳转时由loader重新挂载
        remountOnUrlChange: true,
        readyState: 'interactive',
        async enter() {
            // 记录本次挂载代次：若挂载等待期间发生leave（页面再次跳转），放弃本次挂载
            const generation = this.context!.generation;
            // 同类型跳转重新挂载：宿主SPA尚未重渲染，旧挂载点可能仍在文档中；先等它被替换，避免挂进即将被丢弃的旧元素
            this.context!.mountTarget && await waitForDetach(this.context!.mountTarget);
            // 挂载下载按钮
            const { container, app, mountTarget } = await mountDownloadButton(page.mount, {
                loading: false,
                label: () => t($creator.$gui.$download),
                async onClick(_e) {
                    try {
                        await pickAndDownload(false);
                    } catch (err) {
                        // 出现错误，测试中多半为API网络错误
                        logger.simple('Error', 'Error in downloadButton.onclick');
                        logger.asLevel('Error', err);
                    }
                },
                optionsLabel: () => t($optionsButton),
                async onOptionsClick(_e) {
                    try {
                        await pickAndDownload(true);
                    } catch (err) {
                        logger.simple('Error', 'Error in downloadButton.onOptionsClick');
                        logger.asLevel('Error', err);
                    }
                },
            });
            // 挂载期间发生了leave（页面又跳转）：放弃本次挂载
            if (this.context!.generation !== generation) {
                app.unmount();
                container.remove();
                return;
            }
            this.context!.container = container;
            this.context!.app = app;
            this.context!.mountTarget = mountTarget;
        },
        leave() {
            // 自增代次，使挂载中（await）的enter失效
            this.context!.generation++;
            this.context!.app?.unmount();
            this.context!.container?.remove();
            this.context!.container = undefined;
            this.context!.app = undefined;
        },
        context: {
            container: undefined as Optional<HTMLElement>,
            app: undefined as Optional<App>,
            /** 上次挂载点元素（leave时不清理，供下次enter等待其被SPA替换） */
            mountTarget: undefined as Optional<HTMLElement>,
            /** 挂载代次：leave时自增，用于取消等待中的enter挂载 */
            generation: 0,
        },
    });
}
