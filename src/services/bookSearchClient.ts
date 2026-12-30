import { iterateSearchMatches } from './bookSearchCore.ts';

export interface IndexedBookSearchUnit {
  id: number;
  normalized: string;
}

export interface WorkerSearchMatch {
  unitId: number;
  start: number;
  end: number;
}

interface SearchCallbacks {
  onBatch: (matches: WorkerSearchMatch[]) => void;
  onProgress: (processed: number, total: number) => void;
  onDone: () => void;
  onError: (error: unknown) => void;
}

/**
 * 单会话单 Worker。查询变化由 requestId 失效旧任务，Worker 按章节主动让出事件循环；
 * Worker 不可用时退回分片主线程计算，保证浏览器测试和受限环境同样可用。
 */
export class BookSearchWorkerClient {
  private worker: Worker | null = null;
  private workerDisabled = typeof Worker === 'undefined';
  private readonly units = new Map<number, IndexedBookSearchUnit>();
  private latestRequestId = 0;
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private fallbackWake: (() => void) | null = null;
  private disposed = false;

  addUnits(units: IndexedBookSearchUnit[]) {
    if (this.disposed || !units.length) return;
    for (const unit of units) this.units.set(unit.id, unit);
    const worker = this.ensureWorker();
    worker?.postMessage({ type: 'add', units });
  }

  search(normalizedQuery: string, unitIds: number[], callbacks: SearchCallbacks) {
    if (this.disposed) return;
    if (this.fallbackTimer) {
      clearTimeout(this.fallbackTimer);
      this.fallbackTimer = null;
    }
    this.fallbackWake?.();
    this.fallbackWake = null;
    const requestId = ++this.latestRequestId;
    this.lastQuery = normalizedQuery;
    const worker = this.ensureWorker();
    if (worker) {
      worker.postMessage({ type: 'search', requestId, query: normalizedQuery, unitIds });
      this.pendingCallbacks = callbacks;
      return;
    }
    void this.runFallback(requestId, normalizedQuery, unitIds, callbacks);
  }

  private pendingCallbacks: SearchCallbacks | null = null;
  private activeFallbackCallbacks: SearchCallbacks | null = null;

  private ensureWorker() {
    if (this.workerDisabled || this.worker || this.disposed) return this.worker;
    try {
      this.worker = new Worker(new URL('./bookSearch.worker.ts', import.meta.url), { type: 'module' });
      this.worker.addEventListener('message', event => this.onWorkerMessage(event.data));
      this.worker.addEventListener('error', () => this.disableBrokenWorker());
      this.worker.addEventListener('messageerror', () => this.disableBrokenWorker());
    } catch {
      this.workerDisabled = true;
      this.worker = null;
    }
    return this.worker;
  }

  private disableBrokenWorker() {
    const callbacks = this.activeFallbackCallbacks || this.pendingCallbacks;
    this.worker?.terminate();
    this.worker = null;
    this.workerDisabled = true;
    this.pendingCallbacks = null;
    if (callbacks && this.latestRequestId) {
      void this.runFallback(this.latestRequestId, this.lastQuery, [...this.units.keys()], callbacks);
    }
  }

  private lastQuery = '';

  private onWorkerMessage(raw: unknown) {
    const message = raw as {
      type?: string;
      requestId?: number;
      matches?: WorkerSearchMatch[];
      processed?: number;
      total?: number;
    };
    if (!message || message.requestId !== this.latestRequestId) return;
    const callbacks = this.activeFallbackCallbacks || this.pendingCallbacks;
    if (!callbacks) return;
    if (message.type === 'batch' && Array.isArray(message.matches)) {
      callbacks.onBatch(message.matches);
    } else if (message.type === 'progress') {
      callbacks.onProgress(Number(message.processed) || 0, Number(message.total) || 0);
    } else if (message.type === 'done') {
      this.pendingCallbacks = null;
      callbacks.onDone();
    }
  }

  private async runFallback(
    requestId: number,
    normalizedQuery: string,
    unitIds: number[],
    callbacks: SearchCallbacks
  ) {
    this.activeFallbackCallbacks = callbacks;
    let processed = 0;
    let batch: WorkerSearchMatch[] = [];
    try {
      for (const unitId of unitIds) {
        if (requestId !== this.latestRequestId || this.disposed) return;
        const unit = this.units.get(unitId);
        if (unit) {
          for (const match of iterateSearchMatches(unit.normalized, normalizedQuery)) {
            if (requestId !== this.latestRequestId || this.disposed) return;
            batch.push({ unitId, ...match });
            if (batch.length >= 240) {
              callbacks.onBatch(batch);
              batch = [];
              await new Promise<void>(resolve => {
                this.fallbackWake = resolve;
                this.fallbackTimer = setTimeout(() => {
                  this.fallbackTimer = null;
                  this.fallbackWake = null;
                  resolve();
                }, 0);
              });
              this.fallbackTimer = null;
              this.fallbackWake = null;
            }
          }
        }
        processed++;
        if (processed % 8 === 0) {
          if (batch.length) callbacks.onBatch(batch);
          batch = [];
          callbacks.onProgress(processed, unitIds.length);
          await new Promise<void>(resolve => {
            this.fallbackWake = resolve;
            this.fallbackTimer = setTimeout(() => {
              this.fallbackTimer = null;
              this.fallbackWake = null;
              resolve();
            }, 0);
          });
          this.fallbackTimer = null;
          this.fallbackWake = null;
        }
      }
      if (requestId !== this.latestRequestId || this.disposed) return;
      if (batch.length) callbacks.onBatch(batch);
      callbacks.onDone();
    } catch (error) {
      callbacks.onError(error);
    } finally {
      if (this.activeFallbackCallbacks === callbacks) this.activeFallbackCallbacks = null;
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.latestRequestId++;
    if (this.fallbackTimer) clearTimeout(this.fallbackTimer);
    this.fallbackTimer = null;
    this.fallbackWake?.();
    this.fallbackWake = null;
    this.worker?.terminate();
    this.worker = null;
    this.units.clear();
    this.pendingCallbacks = null;
    this.activeFallbackCallbacks = null;
  }

  cancel() {
    this.latestRequestId++;
    this.pendingCallbacks = null;
    if (this.fallbackTimer) clearTimeout(this.fallbackTimer);
    this.fallbackTimer = null;
    this.fallbackWake?.();
    this.fallbackWake = null;
  }
}
