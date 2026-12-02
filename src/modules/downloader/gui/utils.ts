import type { InjectionKey } from "vue";
import type { BaseDownloadProvider } from "../types/base/provider";

export const providerInjectionKey = Symbol('provider injection key') as InjectionKey<BaseDownloadProvider>;
