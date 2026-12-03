import { Feature, featureSupported } from "../../types/base/main.js";
import * as providers from '../../providers/main.js';
import type { TaskLike } from "../../types/model.js";

export function supports(task: TaskLike, feature: Feature): boolean {
    if (!isSupportedProvider(task.engine)) throw new Error(`task's engine (${ task.engine }) is not supported`);
    return featureSupported(providers[task.engine].capabilities, feature);
}

export function isSupportedProvider(provider: string): provider is keyof typeof providers {
    return Object.hasOwn(providers, provider);
}
