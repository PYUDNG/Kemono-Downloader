/**
 * 进度节流器  
 * 高频 onprogress 写入合并为每 interval 一次，并在结束时强制 flush 最终值
 */
export interface ProgressThrottler {
    update(total: number, finished: number): void;
    flush(): void;
}

export function createProgressThrottler(
    apply: (total: number, finished: number) => void,
    interval: number = 100,
): ProgressThrottler {
    let last = 0;
    let pending: [number, number] | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const flush = () => {
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
        if (!pending) return;
        const [total, finished] = pending;
        pending = null;
        apply(total, finished);
    };

    return {
        update(total, finished) {
            pending = [total, finished];
            const now = Date.now();
            const elapsed = now - last;

            if (elapsed >= interval) {
                last = now;
                flush();
                return;
            }

            if (timer === null) {
                timer = setTimeout(() => {
                    timer = null;
                    last = Date.now();
                    flush();
                }, interval - elapsed);
            }
        },
        flush() {
            last = Date.now();
            flush();
        },
    };
}
