let worker;
const pending = new Map();
let nextId = 0;
const deadlines = { warm: 150000, warmVoice: 30000, preview: 18000, recognize: 35000, translate: 100000, voice: 45000, naturalVoice: 30000 };

function getWorker() {
  if (worker) return worker;
  const instance = new Worker(new URL('./engine-worker.js', import.meta.url), { type: 'module' });
  const reset = error => {
    if (worker === instance) resetEngine(error);
  };
  instance.addEventListener('error', event => reset(new Error(event.message || 'Speech engine stopped')));
  instance.addEventListener('messageerror', () => reset(new Error('Speech engine response could not be read')));
  instance.addEventListener('message', ({ data }) => {
    const request = pending.get(data.id);
    if (!request) return;
    if (data.partial) {
      request.onProgress?.(data.partial);
      return;
    }
    clearTimeout(request.timer);
    pending.delete(data.id);
    if (data.error) request.reject(new Error(data.error));
    else request.resolve(data.result);
  });
  worker = instance;
  return worker;
}

export function runEngine(type, payload = {}, transfer = [], onProgress) {
  return new Promise((resolve, reject) => {
    const instance = getWorker();
    const id = ++nextId;
    const timer = setTimeout(() => resetEngine(new Error('Speech processing timed out')), deadlines[type] ?? 30000);
    pending.set(id, { resolve, reject, onProgress, timer });
    try {
      instance.postMessage({ id, type, ...payload }, transfer);
    } catch (error) {
      clearTimeout(timer);
      pending.delete(id);
      reject(error);
    }
  });
}

export function resetEngine(error) {
  worker?.terminate();
  worker = undefined;
  for (const { reject, timer } of pending.values()) {
    clearTimeout(timer);
    reject(error);
  }
  pending.clear();
}

export function cancelCaption() {
  worker?.postMessage({ type: 'cancelCaption' });
}
