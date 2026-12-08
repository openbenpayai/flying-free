/**
 * 工具并发闸门：pi 的 parallel 模式对整批 `Promise.all`，没有上限（agent-design-v1 §7.4）。
 * 在工具工厂里统一套一层，abort 时 acquire 直接 reject。
 */
import { abortError } from "./path-guard.ts";

export interface Semaphore {
  readonly limit: number;
  /** 拿到一个 release 函数；signal abort 时 reject */
  acquire(signal?: AbortSignal): Promise<() => void>;
}

interface Waiter {
  grant: (release: () => void) => void;
  fail: (error: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

export const createSemaphore = (limit: number): Semaphore => {
  if (!Number.isInteger(limit) || limit < 1) throw new Error(`闸门上限必须是不小于 1 的整数：${limit}`);
  const waiters: Waiter[] = [];
  let active = 0;

  const pump = (): void => {
    while (active < limit && waiters.length > 0) {
      const waiter = waiters.shift() as Waiter;
      if (waiter.signal?.aborted) {
        waiter.fail(abortError());
        continue;
      }
      if (waiter.onAbort) waiter.signal?.removeEventListener("abort", waiter.onAbort);
      active++;
      waiter.grant(release);
    }
  };

  const release = (): void => {
    active--;
    pump();
  };

  return {
    limit,
    acquire(signal) {
      if (signal?.aborted) return Promise.reject(abortError());
      if (active < limit) {
        active++;
        return Promise.resolve(release);
      }
      return new Promise<() => void>((grant, fail) => {
        const waiter: Waiter = { grant, fail, ...(signal === undefined ? {} : { signal }) };
        waiter.onAbort = () => {
          const index = waiters.indexOf(waiter);
          if (index >= 0) waiters.splice(index, 1);
          fail(abortError());
        };
        signal?.addEventListener("abort", waiter.onAbort, { once: true });
        waiters.push(waiter);
      });
    },
  };
};
