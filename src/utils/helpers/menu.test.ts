import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';

// #region mock：脚本菜单API与i18n（i18n locale用于验证“语言切换后重新注册”）

const state = vi.hoisted(() => ({
    registered: [] as string[],
    unregistered: [] as unknown[],
    seq: 0,
}));

vi.mock('$', () => ({
    GM_registerMenuCommand: (title: string) => {
        state.seq += 1;
        state.registered.push(title);
        return `cmd-${ state.seq }`;
    },
    GM_unregisterMenuCommand: (id: unknown) => {
        state.unregistered.push(id);
    },
}));

vi.mock('@/i18n/main.js', async () => {
    const { ref } = await import('vue');
    return {
        default: { global: { locale: ref('zh-Hans'), t: (key: string) => key } },
    };
});

// #endregion

import i18n from '@/i18n/main.js';
import { registerLocalizedMenuCommand } from './menu.js';

beforeEach(() => {
    state.registered.length = 0;
    state.unregistered.length = 0;
});

describe('registerLocalizedMenuCommand', () => {
    it('没有 visible 时恒显示：注册一次、不注销', () => {
        registerLocalizedMenuCommand('always', () => 'always', () => {});

        expect(state.registered).toEqual(['always']);
        expect(state.unregistered).toEqual([]);
    });

    it('初始不可见时不注册（菜单里没有这一项）', () => {
        const visible = ref(false);
        registerLocalizedMenuCommand('hidden-initially', () => 'hidden-initially', () => {}, {
            visible: () => visible.value,
        });

        expect(state.registered).toEqual([]);
    });

    it('可见性变化时自动注册/注销', async () => {
        const visible = ref(false);
        registerLocalizedMenuCommand('toggle', () => 'toggle', () => {}, { visible: () => visible.value });

        visible.value = true;
        await nextTick();
        expect(state.registered).toEqual(['toggle']);
        expect(state.unregistered).toEqual([]);

        visible.value = false;
        await nextTick();
        // 只注销这一条（模块级登记表会跨用例累积，这里只断言数量与不再注册）
        expect(state.unregistered).toHaveLength(1);

        // 再次可见时重新注册
        visible.value = true;
        await nextTick();
        expect(state.registered).toEqual(['toggle', 'toggle']);
    });

    it('语言切换时隐藏项保持隐藏，可见项用新标题重新注册', async () => {
        const visible = ref(false);
        registerLocalizedMenuCommand('locale-hidden', () => 'locale-hidden', () => {}, {
            visible: () => visible.value,
        });
        let language = 'zh';
        registerLocalizedMenuCommand('locale-visible', () => `title-${ language }`, () => {});

        state.registered.length = 0;
        state.unregistered.length = 0;

        language = 'en';
        i18n.global.locale.value = 'en';
        await nextTick();

        // 可见项被注销后以新标题重注册；隐藏项保持隐藏，不会被注册回来
        expect(state.registered).toContain('title-en');
        expect(state.registered).not.toContain('locale-hidden');
    });

    it('可见性访问器抛错时按“可见”处理（不把菜单项永久藏起来）', () => {
        registerLocalizedMenuCommand('broken', () => 'broken', () => {}, {
            visible: () => {
                throw new Error('boom');
            },
        });

        expect(state.registered).toEqual(['broken']);
    });
});
