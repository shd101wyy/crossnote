import { expect, type Page } from '@playwright/test';

/** The page as the driver leaves it. */
interface DriverWindow {
  runSourceScrollTicks(limit: number): void;
  pendingSourceScrollTicks(): number;
}

/**
 * Hold the ticks of the preview's own scroll animation
 * (`scrollToPosition` in src/webview/containers/preview.ts: twelve
 * `setTimeout(…, 10)` ticks), so that a test runs them one at a time while
 * Chromium delivers real paints and scroll events.
 */
export async function scrollAnimationDriver(page: Page) {
  await nextPaint(page);
  await page.evaluate(() => {
    const pending = new Map<number, () => void>();
    const host: Window = window;
    const set = host.setTimeout.bind(host);
    const clear = host.clearTimeout.bind(host);
    let id = 1000000;
    host.setTimeout = (
      callback: TimerHandler,
      delay?: number,
      ...args: unknown[]
    ) => {
      if (delay !== 10 || typeof callback !== 'function')
        return set(callback, delay, ...args);
      pending.set(++id, () => callback(...args));
      return id;
    };
    host.clearTimeout = (timer?: number) => {
      if (timer === undefined || !pending.delete(timer)) clear(timer);
    };
    Object.assign(window, {
      runSourceScrollTicks: (limit: number) => {
        for (let i = 0; i < limit; i++) {
          const next = pending.entries().next();
          if (next.done) return;
          const [key, tick] = next.value;
          pending.delete(key);
          tick();
        }
      },
      pendingSourceScrollTicks: () => pending.size,
    });
  });
  const ticks = (count: number) =>
    page.evaluate((count) => {
      (window as unknown as DriverWindow).runSourceScrollTicks(count);
    }, count);
  const pending = () =>
    page.evaluate(() =>
      (window as unknown as DriverWindow).pendingSourceScrollTicks(),
    );
  return {
    tick: () => ticks(1),
    pending,
    settle: async () => {
      await ticks(30);
      await expect.poll(pending).toBe(0);
      await nextPaint(page);
    },
  };
}

/** Resolve two animation frames on: what was asked for before has run. */
export function nextPaint(page: Page) {
  return page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

/**
 * Keep the scroll events the browser delivers and deliver them only when
 * asked. VS Code's webview can deliver the scroll event of a programmatic
 * scroll a frame after the animation frame that follows the write, later
 * than Chromium does.
 */
export async function lateScrollEvents(page: Page) {
  const held = await page.evaluateHandle(() => {
    let received = false;
    const hold = (event: Event) => {
      received = true;
      event.stopImmediatePropagation();
    };
    window.addEventListener('scroll', hold, true);
    return {
      /** Deliver what was held since the last call, as one event: whether there was any. */
      deliver() {
        const had = received;
        received = false;
        if (had) window.dispatchEvent(new Event('scroll'));
        return had;
      },
      stop() {
        window.removeEventListener('scroll', hold, true);
      },
    };
  });
  return {
    deliver: (): Promise<boolean> =>
      held.evaluate((events) => events.deliver()),
    stop: async () => {
      await held.evaluate((events) => events.stop());
      await held.dispose();
    },
  };
}
