import { describe, expect, it } from 'bun:test';
import { BatchQueueScheduler } from '../../services/batchQueue';

describe('services/batchQueue', () => {
  it('enforces maxConcurrent = 2 and reports mixed success/failure summary', async () => {
    let activeNow = 0;
    let maxObservedActive = 0;

    const tasks = ['a.bin', 'b.bin', 'c.bin', 'd.bin', 'e.bin'].map((name, idx) => ({
      id: `item-${idx}`,
      name,
      relativePath: `folder/${name}`,
      size: 1000,
    }));

    const scheduler = new BatchQueueScheduler({
      maxConcurrent: 2,
      runItem: async (item) => {
        activeNow += 1;
        maxObservedActive = Math.max(maxObservedActive, activeNow);
        await new Promise((r) => setTimeout(r, 15));
        activeNow -= 1;
        if (item.name === 'c.bin') {
          throw new Error('Simulated stream drop');
        }
      },
    });

    const summary = await scheduler.runBatch(tasks);
    expect(maxObservedActive).toBeLessThanOrEqual(2);
    expect(maxObservedActive).toBe(2);
    expect(summary.total).toBe(5);
    expect(summary.succeeded).toBe(4);
    expect(summary.failed).toBe(1);
    expect(summary.errors['item-2']).toBe('Simulated stream drop');
  });
});
