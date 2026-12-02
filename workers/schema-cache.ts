const positiveSchemaCache = new WeakMap<object, Set<string>>();
const inFlightSchemaChecks = new WeakMap<object, Map<string, Promise<boolean>>>();
const lastLazyCleanupByDb = new WeakMap<object, number>();

export const READ_ONLY_CLEANUP_THROTTLE_MS = 30_000;

function dbCacheKey(env: Env): object | null {
  const candidate = (env as { DB?: unknown } | null | undefined)?.DB;
  return candidate && (typeof candidate === "object" || typeof candidate === "function")
    ? (candidate as object)
    : null;
}

/**
 * Cache kết quả kiểm tra schema đã sẵn sàng (`true`) theo từng instance `env.DB`
 * và gộp các truy vấn trùng lặp đang chạy song song trong cùng request.
 * Không lưu vĩnh viễn kết quả `false` để tương thích với môi trường đang chạy migration.
 */
export async function memoizePositiveSchema(
  key: string,
  env: Env,
  probe: (env: Env) => Promise<boolean>,
): Promise<boolean> {
  const cacheOwner = dbCacheKey(env);
  if (!cacheOwner) return probe(env);

  let readySet = positiveSchemaCache.get(cacheOwner);
  if (readySet?.has(key)) return true;

  let inFlightMap = inFlightSchemaChecks.get(cacheOwner);
  const existing = inFlightMap?.get(key);
  if (existing) return existing;

  if (!inFlightMap) {
    inFlightMap = new Map();
    inFlightSchemaChecks.set(cacheOwner, inFlightMap);
  }

  const task = (async () => {
    try {
      const available = await probe(env);
      if (available) {
        if (!readySet) {
          readySet = new Set();
          positiveSchemaCache.set(cacheOwner, readySet);
        }
        readySet.add(key);
      }
      return available;
    } finally {
      inFlightMap?.delete(key);
    }
  })();

  inFlightMap.set(key, task);
  return task;
}

const batchReadSupported = new WeakMap<object, boolean>();

/**
 * Gộp nhiều câu lệnh SELECT độc lập vào một round-trip `DB.batch()` trên D1 thật,
 * đồng thời fallback sang `Promise.all` cho các mock adapter trong unit test
 * (nhiều test adapter cài `batch()` chỉ gọi `.run()` và không trả `results`).
 */
export async function batchRead(
  db: D1Database,
  statements: readonly D1PreparedStatement[],
): Promise<Array<{ results: unknown[] }>> {
  if (!statements.length) return [];
  const cacheOwner = db && (typeof db === "object" || typeof db === "function")
    ? (db as object)
    : null;
  const knownSupport = cacheOwner ? batchReadSupported.get(cacheOwner) : undefined;
  const batchFn = (db as { batch?: unknown }).batch;
  if (typeof batchFn === "function" && knownSupport !== false) {
    const batchResults = (await db.batch([...statements])) as unknown as Array<{
      results?: unknown;
    }>;
    if (
      Array.isArray(batchResults) &&
      batchResults.length === statements.length &&
      batchResults.every((item) => item && Array.isArray(item.results))
    ) {
      if (cacheOwner && knownSupport === undefined)
        batchReadSupported.set(cacheOwner, true);
      return batchResults as Array<{ results: unknown[] }>;
    }
    if (cacheOwner) batchReadSupported.set(cacheOwner, false);
  }
  return Promise.all(
    statements.map(
      (statement) => statement.all() as Promise<{ results: unknown[] }>,
    ),
  );
}

/**
 * Giảm tải cho các endpoint chỉ đọc (danh sách / chi tiết sản phẩm):
 * giới hạn tần suất dọn reservation quá hạn tối đa 1 lần / 30s trên mỗi DB instance
 * và đẩy xuống `ctx.waitUntil` khi chạy trên Worker để không chặn phản hồi đọc.
 */
export async function scheduleReadOnlyReservationCleanup(
  env: Env,
  runCleanup: (env: Env, now: Date) => Promise<unknown>,
  ctx?: ExecutionContext,
  now = new Date(),
): Promise<void> {
  const cacheOwner = dbCacheKey(env);
  const nowMs = now.getTime();
  if (cacheOwner) {
    const previousMs = lastLazyCleanupByDb.get(cacheOwner);
    if (
      previousMs !== undefined &&
      nowMs >= previousMs &&
      nowMs - previousMs < READ_ONLY_CLEANUP_THROTTLE_MS
    ) {
      return;
    }
    lastLazyCleanupByDb.set(cacheOwner, nowMs);
  }

  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(
      runCleanup(env, now).catch(() => {
        // Lỗi dọn nền đã được log chi tiết bên trong cleanupExpiredReservationsDetailed.
      }),
    );
    return;
  }

  await runCleanup(env, now);
}
