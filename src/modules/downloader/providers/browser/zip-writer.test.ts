import { describe, expect, it } from 'vitest';
import { buildZip, toDosDateTime, ZIP_MAX_ENTRIES, ZIP_MAX_BYTES, ZipLimitError } from './zip-writer.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** 固定的条目时间（本地时区 2024-06-15 10:30:42） */
const FIXED_TIME = new Date(2024, 5, 15, 10, 30, 42).getTime();

interface ParsedEntry {
    name: string;
    bytes: Uint8Array;
    crc: number;
    utf8: boolean;
    date: number;
    time: number;
}

/**
 * 极简解包器：只处理本写入器产出的 store 方法 zip，用于真实往返验证
 * @param blob zip 内容
 */
async function readZip(blob: Blob): Promise<ParsedEntry[]> {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    // EOCD 是最后一条记录，从尾部往前找签名
    let eocd = -1;
    for (let i = bytes.byteLength - 22; i >= 0; i--) {
        if (view.getUint32(i, true) === 0x06054b50) {
            eocd = i;
            break;
        }
    }
    if (eocd < 0) throw new Error('EOCD not found');

    const count = view.getUint16(eocd + 10, true);
    const centralSize = view.getUint32(eocd + 12, true);
    const centralOffset = view.getUint32(eocd + 16, true);
    expect(centralOffset + centralSize).toBe(eocd);

    const entries: ParsedEntry[] = [];
    let cursor = centralOffset;
    for (let i = 0; i < count; i++) {
        expect(view.getUint32(cursor, true)).toBe(0x02014b50);
        const flags = view.getUint16(cursor + 8, true);
        const time = view.getUint16(cursor + 12, true);
        const date = view.getUint16(cursor + 14, true);
        const crc = view.getUint32(cursor + 16, true);
        const size = view.getUint32(cursor + 24, true);
        const nameLength = view.getUint16(cursor + 28, true);
        const extraLength = view.getUint16(cursor + 30, true);
        const commentLength = view.getUint16(cursor + 32, true);
        const localOffset = view.getUint32(cursor + 42, true);
        const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));

        expect(view.getUint32(localOffset, true)).toBe(0x04034b50);
        const localNameLength = view.getUint16(localOffset + 26, true);
        const localExtraLength = view.getUint16(localOffset + 28, true);
        const dataStart = localOffset + 30 + localNameLength + localExtraLength;

        entries.push({
            name,
            bytes: bytes.subarray(dataStart, dataStart + size),
            crc,
            utf8: (flags & 0x0800) !== 0,
            date,
            time,
        });
        cursor += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
}

/**
 * DOS 时间 → Date（本地时区）
 */
function fromDosDateTime(date: number, time: number): Date {
    return new Date(
        1980 + (date >> 9),
        ((date >> 5) & 0x0f) - 1,
        date & 0x1f,
        time >> 11,
        (time >> 5) & 0x3f,
        (time & 0x1f) * 2,
    );
}

describe('buildZip', () => {
    it('按顺序写入条目并保留路径', async () => {
        const blob = await buildZip([
            { path: 'creator/post/a.jpg', data: new Blob([encoder.encode('hello')]), mtime: FIXED_TIME },
            { path: 'creator/post/b.txt', data: new Blob([encoder.encode('world!')]), mtime: FIXED_TIME },
        ]);

        const entries = await readZip(blob);
        expect(entries.map(entry => entry.name)).toEqual(['creator/post/a.jpg', 'creator/post/b.txt']);
        expect(decoder.decode(entries[0]!.bytes)).toBe('hello');
        expect(decoder.decode(entries[1]!.bytes)).toBe('world!');
    });

    it('写入正确的 CRC32', async () => {
        const blob = await buildZip([
            { path: 'hello.txt', data: new Blob([encoder.encode('hello')]), mtime: FIXED_TIME },
        ]);
        const [entry] = await readZip(blob);
        // CRC32('hello') = 0x3610a686
        expect(entry!.crc).toBe(0x3610a686);
    });

    it('非 ASCII 文件名置 UTF-8 标志位', async () => {
        const blob = await buildZip([
            { path: 'ascii.txt', data: new Blob([encoder.encode('a')]), mtime: FIXED_TIME },
            { path: '中文/标题.txt', data: new Blob([encoder.encode('内容')]), mtime: FIXED_TIME },
        ]);
        const entries = await readZip(blob);
        expect(entries[0]!.utf8).toBe(false);
        expect(entries[1]!.utf8).toBe(true);
        expect(decoder.decode(entries[1]!.bytes)).toBe('内容');
    });

    it('条目时间来自传入的毫秒时间戳（2 秒精度、本地时区）', async () => {
        const blob = await buildZip([
            { path: 'a.txt', data: new Blob([encoder.encode('a')]), mtime: FIXED_TIME },
        ]);
        const [entry] = await readZip(blob);
        const date = fromDosDateTime(entry!.date, entry!.time);
        expect(date.getFullYear()).toBe(2024);
        expect(date.getMonth()).toBe(5);
        expect(date.getDate()).toBe(15);
        expect(date.getHours()).toBe(10);
        expect(date.getMinutes()).toBe(30);
        expect(date.getSeconds()).toBe(42);
    });

    it('时间戳越界时夹到 zip 可表示的年份范围', async () => {
        const tooOld = await buildZip([
            { path: 'a.txt', data: new Blob([encoder.encode('a')]), mtime: new Date(1975, 5, 1).getTime() },
        ]);
        const [oldEntry] = await readZip(tooOld);
        expect(fromDosDateTime(oldEntry!.date, oldEntry!.time).getFullYear()).toBe(1980);

        const tooNew = await buildZip([
            { path: 'a.txt', data: new Blob([encoder.encode('a')]), mtime: new Date(2200, 0, 1).getTime() },
        ]);
        const [newEntry] = await readZip(tooNew);
        expect(fromDosDateTime(newEntry!.date, newEntry!.time).getFullYear()).toBe(2107);
    });

    it('包含 0 字节条目', async () => {
        const blob = await buildZip([
            { path: 'empty.txt', data: new Blob([]), mtime: FIXED_TIME },
            { path: 'a.txt', data: new Blob([encoder.encode('a')]), mtime: FIXED_TIME },
        ]);
        const entries = await readZip(blob);
        expect(entries).toHaveLength(2);
        expect(entries[0]!.bytes.byteLength).toBe(0);
        expect(entries[0]!.crc).toBe(0);
    });

    it('相同输入两次打包得到完全相同的字节（可复现）', async () => {
        const make = () => [
            { path: 'a/b.txt', data: new Blob([encoder.encode('xyz')]), mtime: FIXED_TIME },
            { path: 'c.txt', data: new Blob([encoder.encode('123')]), mtime: FIXED_TIME },
        ];
        const first = new Uint8Array(await (await buildZip(make())).arrayBuffer());
        const second = new Uint8Array(await (await buildZip(make())).arrayBuffer());
        expect(first).toEqual(second);
    });

    it('进度单调递增且以总量收尾', async () => {
        const sizes = [3, 5, 7];
        const inputs = sizes.map((size, index) => ({
            path: `f${ index }.bin`,
            data: new Blob([new Uint8Array(size)]),
            mtime: FIXED_TIME,
        }));

        const progress: Array<{ finished: number; total: number }> = [];
        await buildZip(inputs, { onProgress: (finished, total) => progress.push({ finished, total }) });

        const total = sizes.reduce((sum, size) => sum + size, 0);
        expect(progress.length).toBeGreaterThan(0);
        expect(progress.at(-1)).toEqual({ finished: total, total });
        expect(progress.every(item => item.total === total)).toBe(true);
        for (let i = 1; i < progress.length; i++)
            expect(progress[i]!.finished).toBeGreaterThanOrEqual(progress[i - 1]!.finished);
    });

    it('shouldAbort 为真时以 AbortError 中止', async () => {
        await expect(buildZip([
            { path: 'a.bin', data: new Blob([new Uint8Array(16)]), mtime: FIXED_TIME },
        ], { shouldAbort: () => true })).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('超出条目数上限时抛 ZipLimitError', async () => {
        const empty = { path: 'a', data: new Blob([]), mtime: FIXED_TIME };
        const tooMany = Array.from({ length: ZIP_MAX_ENTRIES + 1 }, () => empty);
        await expect(buildZip(tooMany)).rejects.toBeInstanceOf(ZipLimitError);
    });

    it('超出体积上限时抛 ZipLimitError', async () => {
        // 体积校验发生在读取内容之前，用桩对象即可
        const huge = { size: ZIP_MAX_BYTES, stream: () => { throw new Error('should not read'); } } as unknown as Blob;
        await expect(buildZip([
            { path: 'huge.bin', data: huge, mtime: FIXED_TIME },
        ])).rejects.toBeInstanceOf(ZipLimitError);
    });

    it('条目名过长时抛 ZipLimitError', async () => {
        await expect(buildZip([
            { path: 'a'.repeat(65536), data: new Blob([encoder.encode('a')]), mtime: FIXED_TIME },
        ])).rejects.toBeInstanceOf(ZipLimitError);
    });
});

describe('toDosDateTime', () => {
    it('非法时间戳退回当前时间', () => {
        const dos = toDosDateTime(Number.NaN);
        expect(dos.date).toBeGreaterThan(0);
    });
});
