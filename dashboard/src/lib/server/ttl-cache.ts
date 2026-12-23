import "server-only";

/**
 * Memoizes an async loader per key for ttlMs, in process memory. Concurrent callers share one in-flight promise;
 * a rejected load is dropped at once so the next call retries instead of serving the error for the whole TTL.
 */
export function ttlCache<V>(ttlMs: number, load: (key: string) => Promise<V>): (key?: string) => Promise<V> {
  const entries = new Map<string, { expires: number; value: Promise<V> }>();
  return (key = "") => {
    const now = Date.now();
    const hit = entries.get(key);
    if (hit && hit.expires > now) return hit.value;
    // Sweep expired entries so keys that are no longer requested (e.g. removed nodes) do not accumulate.
    for (const [k, e] of entries) if (e.expires <= now) entries.delete(k);
    const value = load(key);
    entries.set(key, { expires: now + ttlMs, value });
    value.catch(() => {
      if (entries.get(key)?.value === value) entries.delete(key);
    });
    return value;
  };
}
