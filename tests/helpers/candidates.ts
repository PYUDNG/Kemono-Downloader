import type {
    FileCandidate,
    FileRole,
    FileSpec,
    FileVariantId,
    Resource,
} from '@/modules/downloader/types/model.js';

/**
 * 站点测试辅助：按角色取候选  
 * 站点适配器只负责给出候选与版本，选哪个版本由策略层决定（见`policy.test.ts`），
 * 因此站点测试断言的是“有哪些版本/URL是什么”，而不是“最终选了哪个”
 */
export function candidatesByRole(resource: Resource, role: FileRole): FileCandidate[] {
    return (resource.files ?? []).filter(candidate => candidate.role === role);
}

/**
 * 站点测试辅助：候选的版本标识列表（顺序即适配器产出顺序）
 */
export function variantIds(candidate: FileCandidate | undefined): FileVariantId[] {
    return candidate?.variants.map(variant => variant.id) ?? [];
}

/**
 * 站点测试辅助：候选各版本的下载URL（键为版本标识）
 */
export function variantUrls(candidate: FileCandidate | undefined): Partial<Record<FileVariantId, string>> {
    const urls: Partial<Record<FileVariantId, string>> = {};
    for (const variant of candidate?.variants ?? []) {
        const file = variant.create();
        if (file.kind === 'download') urls[variant.id] = file.url;
    }
    return urls;
}

/**
 * 站点测试辅助：取候选的某个版本的文件规格（省略`id`时取第一个版本）
 */
export function variantFile(candidate: FileCandidate | undefined, id?: FileVariantId): FileSpec | undefined {
    if (!candidate) return undefined;
    const variant = id ? candidate.variants.find(item => item.id === id) : candidate.variants[0];
    return variant?.create();
}
