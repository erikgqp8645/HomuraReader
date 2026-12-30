import { iterateSearchMatches } from './bookSearchCore.ts';

interface WorkerScopeLike {
  addEventListener(type: 'message', listener: (event: { data?: unknown }) => void): void;
  postMessage(message: unknown): void;
}

interface IndexedUnit {
  normalized: string;
}

type WorkerMessage =
  | { type: 'add'; units: Array<{ id: number; normalized: string }> }
  | { type: 'search'; requestId: number; query: string; unitIds: number[] };

const scope = globalThis as unknown as WorkerScopeLike;
const units = new Map<number, IndexedUnit>();
let latestRequestId = 0;

function yieldToMessages() {
  return new Promise<void>(resolve => setTimeout(resolve, 0));
}

async function runSearch(message: Extract<WorkerMessage, { type: 'search' }>) {
  const requestId = message.requestId;
  latestRequestId = requestId;
  let batch: Array<{ unitId: number; start: number; end: number }> = [];
  let processed = 0;

  for (const unitId of message.unitIds) {
    if (requestId !== latestRequestId) return;
    const unit = units.get(unitId);
    if (unit) {
      for (const match of iterateSearchMatches(unit.normalized, message.query)) {
        if (requestId !== latestRequestId) return;
        batch.push({ unitId, start: match.start, end: match.end });
        if (batch.length >= 240) {
          scope.postMessage({ type: 'batch', requestId, matches: batch });
          batch = [];
          await yieldToMessages();
        }
      }
    }
    processed++;
    if (processed % 8 === 0) {
      scope.postMessage({ type: 'progress', requestId, processed, total: message.unitIds.length });
      await yieldToMessages();
    }
  }

  if (requestId !== latestRequestId) return;
  if (batch.length) scope.postMessage({ type: 'batch', requestId, matches: batch });
  scope.postMessage({ type: 'done', requestId });
}

if (typeof scope.addEventListener === 'function') {
  scope.addEventListener('message', event => {
    const message = event?.data as WorkerMessage | undefined;
    if (!message || typeof message !== 'object') return;
    if (message.type === 'add') {
      for (const unit of message.units) {
        units.set(unit.id, { normalized: unit.normalized });
      }
      return;
    }
    if (message.type === 'search') {
      latestRequestId = message.requestId;
      void runSearch(message);
    }
  });
}
