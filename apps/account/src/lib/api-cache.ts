let userId: string | null = null;
let clearRevision = 0;
let generation = 0;
let revision = 0;
const entries = new Map<string, { data: unknown; at: number }>();
const pending = new Map<string, Promise<unknown>>();
const clearListeners = new Set<() => void>();

export function onCacheClear(listener: () => void) {
  clearListeners.add(listener);
  return () => { clearListeners.delete(listener); };
}

export function clearCache() {
  clearRevision++;
  entries.clear();
  pending.clear();
  for (const listener of clearListeners) listener();
}

export function setCacheUser(id: string | null, nextRevision = 0) {
  if (userId !== id) {
    generation++;
    userId = id;
    revision = 0;
    clearCache();
  }
  rememberRevision(nextRevision);
}

export function cacheClearRevision() { return clearRevision; }
export function cacheGeneration() { return generation; }
export function workRevision() { return revision; }
export function rememberRevision(value: number) {
  revision = Math.max(revision, value);
}

export function cachedData<T>(key: string): T | undefined {
  const entry = entries.get(key);
  if (!entry || (key !== "/navigation/intent" && Date.now() - entry.at > 30_000)) return undefined;
  return entry.data as T;
}

export async function loadCached<T>(key: string, load: () => Promise<T>, signal?: AbortSignal | null): Promise<T> {
  signal?.throwIfAborted();
  const started = generation;
  let request = pending.get(key);
  if (!request) {
    request = load().then(data => {
      if (userId && pending.get(key) === request) {
        entries.delete(key);
        if (entries.size >= 96) entries.delete(entries.keys().next().value!);
        entries.set(key, { data, at: Date.now() });
      }
      return data;
    }).finally(() => {
      if (pending.get(key) === request) pending.delete(key);
    });
    pending.set(key, request);
  }
  const result = await request;
  signal?.throwIfAborted();
  if (started !== generation) throw new DOMException("Session changed", "AbortError");
  return result as T;
}
