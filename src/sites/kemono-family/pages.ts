import type { PageDefinition, PageType } from './types.js';

// Kemono系站点的页面URL结构（创作者页 / 帖子页路径一致）
const creatorRegPath = /^\/(boosty|dlsite|fanbox|fantia|gumroad|patreon|subscribestar)\/user\/([^/]+)$/;
const postRegPath = /^\/(boosty|dlsite|fanbox|fantia|gumroad|patreon|subscribestar)\/user\/([^/]+)\/post\/([^/]+)$/;

/**
 * Kemono系站点的页面定义工厂  
 * 页面URL结构与挂载点（`.user-header__actions` / `.post__actions`）在Kemono系站点间一致
 */
export function createKemonoStylePages(): Partial<Record<PageType, PageDefinition>> {
    return {
        creator: {
            checkers: [{
                type: 'regpath',
                value: creatorRegPath,
            }],
            mount: {
                containerSelector: '.user-header__actions',
                containerStyles: {
                    background: 'transparent',
                    border: 'none',
                    color: 'white',
                    width: 'fit-content',
                    height: 'fit-content',
                    // 站点 `.button` 自带 padding / min-width / min-height；这里显示为 inline-block
                    // 才能与同排的链接/按钮在同一行，并让鼠标指针范围与真正可点的内容一致
                    display: 'inline-block',
                    padding: '0',
                    minHeight: '0',
                    minWidth: '0',
                },
                containerClasses: 'button',
                appClasses: ['w-fit'],
            },
            parseRequest(pathname) {
                const match = pathname.match(creatorRegPath);
                return match ? {
                    kind: 'creator',
                    service: match[1],
                    creatorId: match[2],
                } : null;
            },
        },
        post: {
            checkers: [{
                type: 'regpath',
                value: postRegPath,
            }],
            mount: {
                containerSelector: '.post__actions',
                containerStyles: {
                    background: 'transparent',
                    border: 'none',
                    color: 'white',
                    width: 'fit-content',
                    height: 'fit-content',
                    display: 'inline-block',
                    padding: '0',
                    minHeight: '0',
                    minWidth: '0',
                },
                containerClasses: 'button',
                appClasses: ['w-fit'],
            },
            parseRequest(pathname) {
                const match = pathname.match(postRegPath);
                return match ? {
                    kind: 'post',
                    service: match[1],
                    creatorId: match[2],
                    postId: match[3],
                } : null;
            },
        },
    };
}
