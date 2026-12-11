/**
 * 极简 zip 写入器（只使用 store 方法，不压缩）
 *
 * 为什么自己实现：只需要「把若干 Blob 装进一个包」。条目内容在打包前已经是完整 Blob，
 * 因此尺寸与 CRC 都可以先算出来，不需要 data descriptor，也不需要压缩库。
 *
 * 故意不做：zip64、加密、分卷、注释、extra field、目录条目、压缩。
 * 这些上限（条目 65535 / 2 GiB）会在超限时抛 {@link ZipLimitError}，由调用方转成用户提示。
 */

/** 条目上限（zip 非 zip64 的硬上限） */
export const ZIP_MAX_ENTRIES = 65535;

/** 单个条目与总量的上限（浏览器 Blob 的现实上限更保守，取 2 GiB） */
export const ZIP_MAX_BYTES = 2 * 1024 * 1024 * 1024;

/** 包内路径（相对根，使用 `/` 分隔）长度上限（UTF-8 字节） */
export const ZIP_MAX_NAME_BYTES = 65535;

/**
 * zip 超出了本写入器支持的上限（条目数 / 体积 / 名字长度）
 */
export class ZipLimitError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ZipLimitError';
    }
}

/**
 * 一个待写入的条目
 */
export interface ZipEntryInput {
    /** 包内路径（相对根，使用 `/` 分隔） */
    path: string;

    /** 条目内容 */
    data: Blob;

    /** 条目时间（毫秒时间戳），会转成 DOS 时间写入 */
    mtime: number;
}

export interface ZipBuildOptions {
    /** 打包进度（已处理的原始字节数 / 总字节数） */
    onProgress?: (finished: number, total: number) => void;

    /** 每个数据块之间检查一次；返回 true 时中止打包并抛出 AbortError */
    shouldAbort?: () => boolean;
}

/**
 * 把若干条目打成一个 zip（store 方法，不压缩）
 * @param entries 待写入的条目（顺序会保持）
 * @param options 进度与中止回调
 * @returns zip 内容的 Blob
 */
export async function buildZip(
    entries: readonly ZipEntryInput[],
    options: ZipBuildOptions = {},
): Promise<Blob> {
    if (entries.length > ZIP_MAX_ENTRIES)
        throw new ZipLimitError(`too many entries (${ entries.length } > ${ ZIP_MAX_ENTRIES })`);

    const encoder = new TextEncoder();
    const total = entries.reduce((sum, entry) => sum + entry.data.size, 0);
    if (total >= ZIP_MAX_BYTES)
        throw new ZipLimitError(`archive too large (${ total } >= ${ ZIP_MAX_BYTES })`);

    const parts: BlobPart[] = [];
    const central: Uint8Array[] = [];
    let offset = 0;
    let finished = 0;

    for (const entry of entries) {
        const nameBytes = encoder.encode(entry.path);
        if (!nameBytes.length) throw new ZipLimitError('empty entry name');
        if (nameBytes.length > ZIP_MAX_NAME_BYTES)
            throw new ZipLimitError(`entry name too long (${ nameBytes.length })`);
        if (entry.data.size >= ZIP_MAX_BYTES)
            throw new ZipLimitError(`entry too large (${ entry.data.size })`);

        const dos = toDosDateTime(entry.mtime);
        const utf8 = hasNonAscii(entry.path) ? 0x0800 : 0;

        // store 方法的条目尺寸与 CRC 都已知，因此直接写进局部头（不使用 data descriptor）
        const crc = await crcOfBlob(entry.data, {
            shouldAbort: options.shouldAbort,
            onChunk: size => {
                finished += size;
                options.onProgress?.(finished, total);
            },
        });

        const header = writeLocalHeader(nameBytes, utf8, crc, entry.data.size, dos);
        parts.push(header, entry.data);
        central.push(writeCentralHeader({
            nameBytes,
            utf8Flag: utf8,
            crc,
            size: entry.data.size,
            offset,
            dos,
        }));
        offset += header.byteLength + entry.data.size;
    }

    const centralBytes = concat(central);
    const end = writeEndOfCentralDirectory(central.length, centralBytes.byteLength, offset);
    parts.push(centralBytes, end);

    return new Blob(parts, { type: 'application/zip' });
}

/** DOS 日期/时间（本地时区、2 秒精度） */
interface DosDateTime {
    date: number;
    time: number;
}

/**
 * 毫秒时间戳 → DOS 日期时间
 * 超出 zip 可表示范围（1980-2107）时夹到边界
 */
export function toDosDateTime(mtime: number): DosDateTime {
    const date = new Date(Number.isFinite(mtime) && mtime > 0 ? mtime : Date.now());
    const year = Math.min(2107, Math.max(1980, date.getFullYear()));
    return {
        date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
        time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    };
}

/** 是否含非 ASCII 字符（决定是否置 UTF-8 标志位） */
function hasNonAscii(value: string): boolean {
    for (let i = 0; i < value.length; i++) if (value.charCodeAt(i) > 0x7f) return true;
    return false;
}

/** CRC32 查表 */
const CRC_TABLE: Uint32Array = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[i] = c >>> 0;
    }
    return table;
})();

/**
 * 流式计算 Blob 的 CRC32（不整体读入内存）
 * @param blob 内容
 * @param options 每块回调与中止检查
 * @returns 无符号 CRC32
 */
async function crcOfBlob(
    blob: Blob,
    options: {
        shouldAbort?: () => boolean;
        onChunk?: (size: number) => void;
    } = {},
): Promise<number> {
    let crc = 0xffffffff;
    const reader = blob.stream().getReader();
    try {
        for (;;) {
            if (options.shouldAbort?.()) throw new DOMException('archive build aborted', 'AbortError');
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
            for (let i = 0; i < chunk.length; i++)
                crc = CRC_TABLE[(crc ^ chunk[i]!) & 0xff]! ^ (crc >>> 8);
            options.onChunk?.(chunk.byteLength);
        }
    } finally {
        reader.releaseLock();
    }
    return (crc ^ 0xffffffff) >>> 0;
}

/**
 * 写局部文件头（30 字节 + 文件名）
 */
function writeLocalHeader(
    nameBytes: Uint8Array,
    utf8Flag: number,
    crc: number,
    size: number,
    dos: DosDateTime,
): Uint8Array<ArrayBuffer> {
    const buf = new Uint8Array(30 + nameBytes.byteLength);
    const view = new DataView(buf.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);            // version needed
    view.setUint16(6, utf8Flag, true);      // general purpose flags
    view.setUint16(8, 0, true);             // compression method: store
    view.setUint16(10, dos.time, true);
    view.setUint16(12, dos.date, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, size, true);         // compressed size
    view.setUint32(22, size, true);         // uncompressed size
    view.setUint16(26, nameBytes.byteLength, true);
    view.setUint16(28, 0, true);            // extra field length
    buf.set(nameBytes, 30);
    return buf;
}

interface CentralHeaderInput {
    nameBytes: Uint8Array;
    utf8Flag: number;
    crc: number;
    size: number;
    offset: number;
    dos: DosDateTime;
}

/**
 * 写中央目录项（46 字节 + 文件名）
 */
function writeCentralHeader(input: CentralHeaderInput): Uint8Array<ArrayBuffer> {
    const { nameBytes, utf8Flag, crc, size, offset, dos } = input;
    const buf = new Uint8Array(46 + nameBytes.byteLength);
    const view = new DataView(buf.buffer);
    view.setUint32(0, 0x02014b50, true);
    view.setUint16(4, 20, true);            // version made by
    view.setUint16(6, 20, true);            // version needed
    view.setUint16(8, utf8Flag, true);
    view.setUint16(10, 0, true);            // method: store
    view.setUint16(12, dos.time, true);
    view.setUint16(14, dos.date, true);
    view.setUint32(16, crc, true);
    view.setUint32(20, size, true);
    view.setUint32(24, size, true);
    view.setUint16(28, nameBytes.byteLength, true);
    view.setUint16(30, 0, true);            // extra field length
    view.setUint16(32, 0, true);            // comment length
    view.setUint16(34, 0, true);            // disk number start
    view.setUint16(36, 0, true);            // internal attributes
    view.setUint32(38, 0, true);            // external attributes
    view.setUint32(42, offset, true);
    buf.set(nameBytes, 46);
    return buf;
}

/**
 * 写中央目录结束记录（EOCD）
 */
function writeEndOfCentralDirectory(count: number, size: number, offset: number): Uint8Array<ArrayBuffer> {
    const buf = new Uint8Array(22);
    const view = new DataView(buf.buffer);
    view.setUint32(0, 0x06054b50, true);
    view.setUint16(4, 0, true);             // disk number
    view.setUint16(6, 0, true);             // disk with central directory
    view.setUint16(8, count, true);         // entries on this disk
    view.setUint16(10, count, true);        // total entries
    view.setUint32(12, size, true);         // central directory size
    view.setUint32(16, offset, true);       // central directory offset
    view.setUint16(20, 0, true);            // comment length
    return buf;
}

/**
 * 拼接多个 Uint8Array
 */
function concat(chunks: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
    const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return out;
}
