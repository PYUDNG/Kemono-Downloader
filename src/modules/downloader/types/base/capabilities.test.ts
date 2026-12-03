import { describe, expect, it } from 'vitest';
import {
    capabilitiesToFeatures,
    FEATURE_CAPABILITY,
    featureSupported,
} from './capabilities.js';

describe('engine capabilities', () => {
    it('功能由能力派生：textContent 需要 save，abortFiles 需要 delete', () => {
        expect(FEATURE_CAPABILITY.textContent).toBe('save');
        expect(FEATURE_CAPABILITY.abortFiles).toBe('delete');

        expect(featureSupported(['download', 'save'], 'textContent')).toBe(true);
        expect(featureSupported(['download'], 'textContent')).toBe(false);
        expect(featureSupported(['download', 'delete'], 'abortFiles')).toBe(true);
        expect(featureSupported(['download'], 'abortFiles')).toBe(false);
    });

    it('capabilitiesToFeatures 只返回能力覆盖到的功能', () => {
        expect(capabilitiesToFeatures(['download', 'save', 'concurrency']))
            .toEqual(['concurrent', 'textContent']);
        expect(capabilitiesToFeatures(['download', 'pause'])).toEqual(['pause']);
        expect(capabilitiesToFeatures([])).toEqual([]);
    });
});
