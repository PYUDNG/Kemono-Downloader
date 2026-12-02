import { describe, expect, it } from 'vitest';
import zhHans from '@/i18n/zh/zh-Hans.js';
import zhHant from '@/i18n/zh/zh-Hant.js';
import en from '@/i18n/en/en.js';
import type { TaskError } from '../types/model.js';

const KINDS: TaskError['kind'][] = [
    'network', 'timeout', 'http', 'rate-limit', 'auth', 'not-found',
    'fs', 'quota', 'permission', 'unsupported', 'aborted', 'unknown',
];

const locales = {
    'zh-Hans': zhHans,
    'zh-Hant': zhHant,
    en,
};

describe('task error i18n', () => {
    for (const [locale, messages] of Object.entries(locales)) {
        it(`${locale} 覆盖全部错误类别`, () => {
            const common = messages.downloader.gui['task-component'].common;

            for (const kind of KINDS) {
                expect(common.errors[kind as keyof typeof common.errors], kind).toBeTruthy();
            }

            // 聚合文案依赖这些占位符，避免翻译时误删
            expect(common['error-summary-files']).toContain('{succeeded}');
            expect(common['error-summary-files']).toContain('{failed}');
            expect(common['error-summary-files']).toContain('{total}');
            expect(common['error-summary-with-reason']).toContain('{summary}');
            expect(common['error-summary-with-reason']).toContain('{reason}');
        });
    }
});
