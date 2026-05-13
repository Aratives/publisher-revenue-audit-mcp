export type TaskLimiter = <T>(task: () => Promise<T>) => Promise<T>;

export function normalizeConcurrency(value: number | undefined): number {
  if (!Number.isFinite(value)) return 2;
  return Math.max(1, Math.min(5, Math.trunc(value ?? 2)));
}

export function createLimiter(concurrency: number): TaskLimiter {
  const max = normalizeConcurrency(concurrency);
  let active = 0;
  const queue: Array<() => void> = [];

  const runNext = (): void => {
    if (active >= max) return;
    const next = queue.shift();
    if (!next) return;
    active += 1;
    next();
  };

  return async function limit<T>(task: () => Promise<T>): Promise<T> {
    await new Promise<void>((resolve) => {
      queue.push(resolve);
      runNext();
    });

    try {
      return await task();
    } finally {
      active -= 1;
      runNext();
    }
  };
}
