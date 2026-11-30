import { expect, test } from "vite-plus/test";
import { makeGuestSessionPool } from "./guest-session-pool";

test("keeps live and draining guest Sessions exclusive, reuses clean ones, and quarantines failures", async () => {
  const pool = makeGuestSessionPool("preview:", (partition) => ({ partition }));
  const first = pool.acquire();
  const second = pool.acquire();
  expect(second.session).not.toBe(first.session);

  let finishCleanup = () => {};
  const cleanup = new Promise<void>((resolve) => {
    finishCleanup = resolve;
  });
  const retirement = first.retire(() => cleanup);
  const third = pool.acquire();
  expect(third.session).not.toBe(first.session);
  expect(third.session).not.toBe(second.session);

  finishCleanup();
  await expect(retirement).resolves.toBe(true);
  const reused = pool.acquire();
  expect(reused.session).toBe(first.session);

  await expect(
    reused.retire(async () => {
      throw new Error("Site data could not be cleared");
    }),
  ).resolves.toBe(false);
  // A stale release must never make a Session available again.
  await first.retire(async () => {});
  expect(pool.acquire().session).not.toBe(first.session);
});
