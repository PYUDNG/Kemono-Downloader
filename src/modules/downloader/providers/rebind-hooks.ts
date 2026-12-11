import type { TaskLike } from "../types/model.js";
import type { BaseResourceTask } from "../types/base/task.js";
import type { Transport } from "../types/base/transport.js";
import type { PromiseOrRaw } from "@/utils/main.js";

/**
 * 「改绑下载器」时下载器可以介入的钩子
 *
 * 为什么需要：任务树只认 {@link Transport}，改绑走的是 `task.rebind(transport)`，
 * **不经过 provider**。而「怎么交付」是 provider 的领域知识（例如浏览器内置下载器的
 * 「下载为 zip」）。把这类知识写成 `engine` 里的 `if (engine === 'xxx')` 会让主框架
 * 反过来依赖某个下载器的实现，所以这里提供一个按引擎注册的扩展点，
 * engine 只按引擎 id 查表，不认识任何具体下载器。
 */
export interface RebindHooks {
    /**
     * 被**从本下载器**改绑走之前的收尾  
     * 例如浏览器下载器要丢弃「打包成 zip」的暂存，并清掉任务上的打包标记
     * @param task 被改绑的任务
     */
    release?(task: TaskLike): PromiseOrRaw<void>;

    /**
     * 改绑**到本下载器**时，准备交付方式  
     * 例如浏览器下载器在「下载为 zip」开启时返回打包传输器
     * @param root 要改绑的根资源任务
     * @returns 自定义交付用的传输器；返回 `null` 表示使用默认传输器
     */
    prepare?(root: BaseResourceTask): PromiseOrRaw<Transport | null>;
}

/** 引擎标识 → 钩子 */
const registry = new Map<string, RebindHooks>();

/**
 * 注册某个下载器的改绑钩子（由 provider 模块在加载时调用）
 * @param engine 引擎标识（与 provider 的 `name` 一致）
 * @param hooks 钩子实现
 */
export function registerRebindHooks(engine: string, hooks: RebindHooks): void {
    registry.set(engine, hooks);
}

/**
 * 取某个下载器的改绑钩子
 * @param engine 引擎标识
 */
export function getRebindHooks(engine: string): RebindHooks | null {
    return registry.get(engine) ?? null;
}
