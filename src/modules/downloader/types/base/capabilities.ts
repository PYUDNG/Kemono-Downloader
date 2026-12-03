/**
 * 引擎能力（primitive）：下载器“能做什么”  
 * 只描述传输层的能力，不包含任何用户功能名
 */
export const engineCapabilities = [
    /** 把 URL 下载成文件 */
    'download',
    /** 把内存数据写成文件（无 URL） */
    'save',
    /** 删除已下载的文件 */
    'delete',
    /** 暂停/继续 */
    'pause',
    /** 本地并发队列可调 */
    'concurrency',
] as const;

export type EngineCapability = typeof engineCapabilities[number];

/**
 * 用户功能（UI 设置项 / 能力开关）  
 * 由引擎能力派生，只用于设置项禁用与文案，**不参与引擎匹配**
 */
export const features = [
    'pause',
    'abortFiles',
    'concurrent',
    'textContent',
] as const;

export type Feature = typeof features[number];

/**
 * 功能 → 所需能力  
 * 单一映射：设置项禁用、候选过滤都从这里派生，避免两份声明漂移
 */
export const FEATURE_CAPABILITY: Readonly<Record<Feature, EngineCapability>> = {
    pause: 'pause',
    abortFiles: 'delete',
    concurrent: 'concurrency',
    textContent: 'save',
};

/**
 * 当前能力集合是否支持某个功能
 */
export function featureSupported(
    capabilities: readonly EngineCapability[],
    feature: Feature,
): boolean {
    return capabilities.includes(FEATURE_CAPABILITY[feature]);
}

/**
 * 能力集合 → 支持的 UI 功能列表
 */
export function capabilitiesToFeatures(capabilities: readonly EngineCapability[]): Feature[] {
    return features.filter(feature => featureSupported(capabilities, feature));
}
