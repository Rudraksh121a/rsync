export interface BatchTaskItem {
  id: string;
  name: string;
  relativePath?: string;
  size: number;
}

export interface BatchQueueOptions<T extends BatchTaskItem> {
  maxConcurrent?: number;
  runItem: (item: T) => Promise<void>;
  onProgress?: (summary: BatchRunSummary) => void;
}

export interface BatchRunSummary {
  total: number;
  succeeded: number;
  failed: number;
  completedCount: number;
  errors: Record<string, string>;
}

export class BatchQueueScheduler<T extends BatchTaskItem> {
  private readonly maxConcurrent: number;
  private readonly runItem: (item: T) => Promise<void>;
  private readonly onProgress?: (summary: BatchRunSummary) => void;

  constructor(options: BatchQueueOptions<T>) {
    this.maxConcurrent = Math.max(1, options.maxConcurrent ?? 2);
    this.runItem = options.runItem;
    this.onProgress = options.onProgress;
  }

  async runBatch(items: readonly T[]): Promise<BatchRunSummary> {
    const summary: BatchRunSummary = {
      total: items.length,
      succeeded: 0,
      failed: 0,
      completedCount: 0,
      errors: {},
    };
    if (items.length === 0) return summary;

    let cursor = 0;
    const workerCount = Math.min(this.maxConcurrent, items.length);

    const runWorker = async () => {
      while (true) {
        const idx = cursor;
        cursor += 1;
        if (idx >= items.length) return;
        const item = items[idx]!;
        try {
          await this.runItem(item);
          summary.succeeded += 1;
        } catch (err) {
          summary.failed += 1;
          summary.errors[item.id] = err instanceof Error ? err.message : 'Batch item failed';
        } finally {
          summary.completedCount += 1;
          this.onProgress?.({ ...summary, errors: { ...summary.errors } });
        }
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    return summary;
  }
}
