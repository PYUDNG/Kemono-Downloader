import { browserTransport } from './browser/main.js';
import { fsaTransport } from './fsa/main.js';
import { aria2Transport } from './aria2/main.js';
import type { Transport } from '../types/base/transport.js';
import type { ProviderType } from '../types/base/provider.js';

/**
 * 引擎 → 传输器  
 * 与 provider 类分开导出，避免污染 `ProviderType`（它是 provider 类名的联合）
 */
export const transports: Record<ProviderType, Transport> = {
    browser: browserTransport,
    fsa: fsaTransport,
    aria2: aria2Transport,
};

export { browserTransport, fsaTransport, aria2Transport };
