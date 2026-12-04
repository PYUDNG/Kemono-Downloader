// 脚本菜单命令工具：注册后标题随界面语言切换实时更新，并支持按条件动态显示/隐藏

import { watch } from 'vue';
import i18n from '@/i18n/main.js';
import { GM_registerMenuCommand, GM_unregisterMenuCommand } from '$';

/**
 * 已注册的菜单命令条目
 */
interface MenuEntry {
    /**
     * 稳定命令ID（注册/注销都基于它，保证始终是同一命令）
     */
    id: string;
    /**
     * 返回当前语言下标题文本的函数（内部读取i18n locale，具备响应式）
     */
    translate: () => string;
    /**
     * 命令点击回调
     */
    onClick: (event: MouseEvent | KeyboardEvent) => void;
    /**
     * 返回该命令当前是否应出现在菜单里；省略表示恒显示  
     * 脚本菜单没有“禁用”能力，因此用注册/注销实现“没有可操作对象时不显示”
     */
    visible?: () => boolean;
    /**
     * 最近一次注册返回的命令ID（TM返回数字ID；VM返回id字符串）
     * `null` 表示当前未注册（隐藏中）
     */
    menuId: string | number | null;
}

/**
 * 全部已注册命令的登记表（按注册顺序）  
 * 语言切换时整体注销后按同一顺序重新注册，保持脚本菜单项顺序不变
 */
const registry: MenuEntry[] = [];

/**
 * 求值可见性；访问器抛错时按“可见”处理，避免一个坏判断把菜单项永久藏起来
 */
function isVisible(entry: MenuEntry): boolean {
    try {
        return entry.visible?.() ?? true;
    } catch (err) {
        console.error('menu command visibility check failed', entry.id, err);
        return true;
    }
}

/**
 * 按当前可见性同步一条命令的注册状态（只处理注册/注销，不处理标题更新）
 */
function syncRegistration(entry: MenuEntry): void {
    const visible = isVisible(entry);

    if (visible && entry.menuId === null) {
        entry.menuId = GM_registerMenuCommand(entry.translate(), entry.onClick, { id: entry.id });
        return;
    }

    if (!visible && entry.menuId !== null) {
        GM_unregisterMenuCommand(entry.menuId);
        entry.menuId = null;
    }
}

/**
 * 注册脚本菜单命令的可选项
 */
export interface MenuCommandOptions {
    /**
     * 返回该命令当前是否应出现；提供时随其依赖的响应式状态自动注册/注销  
     * 用于“没有可操作对象就别显示”的场景（如没有可重试任务时不显示「一键重试」）
     */
    visible?: () => boolean;
}

/**
 * 注册脚本菜单命令，标题随界面语言切换实时更新  
 * 两个管理器均无可靠修改标题的API（同id重复注册仅TM新版为原地更新，不可依赖），
 * 采用“注销旧命令 → 以新标题重新注册”的方式；
 * 更新时对登记表中所有命令按注册顺序整体注销再整体重注册，避免菜单项顺序被打乱
 * @param id 稳定命令ID
 * @param translate 返回当前语言下标题文本的函数
 * @param onClick 命令点击回调
 * @param options 可选项（`visible` 提供时命令会随状态出现/消失）
 */
export function registerLocalizedMenuCommand(
    id: string,
    translate: () => string,
    onClick: (event: MouseEvent | KeyboardEvent) => void,
    options?: MenuCommandOptions,
): void {
    const entry: MenuEntry = { id, translate, onClick, visible: options?.visible, menuId: null };
    // 按调用顺序入表并立即注册（菜单项顺序 = 注册顺序）
    registry.push(entry);
    syncRegistration(entry);

    if (options?.visible) {
        // 响应式：可见性变化时自动注册/注销（不可见时菜单里根本没有这一项）
        watch(
            () => {
                try {
                    return options.visible!();
                } catch {
                    return true;
                }
            },
            () => syncRegistration(entry),
        );
    }
}

// 语言切换（i18n.global.locale变化）时更新全部菜单命令标题
watch(() => i18n.global.locale?.value, () => {
    // 1. 按登记顺序全部注销（隐藏中的项本来就未注册，跳过）
    for (const entry of registry) {
        if (entry.menuId === null) continue;
        GM_unregisterMenuCommand(entry.menuId);
        entry.menuId = null;
    }

    // 2. 按登记顺序重新注册（新标题 = 当前语言；不可见的项保持隐藏）
    for (const entry of registry) syncRegistration(entry);
});
