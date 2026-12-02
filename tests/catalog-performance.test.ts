import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import worker from "../workers/app";
import { getThumbnailStorageKey } from "../shared/images";

function migration(name: string) {
  return readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8");
}

class StatementAdapter {
  private values: unknown[] = [];

  constructor(
    readonly sql: string,
    private readonly statement: StatementSync,
  ) {}

  bind(...values: unknown[]) {
    const next = new StatementAdapter(this.sql, this.statement);
    next.values = values;
    return next;
  }

  all<T>() {
    return Promise.resolve({ results: this.statement.all(...this.values) as T[] });
  }

  first<T>() {
    return Promise.resolve(
      (this.statement.get(...this.values) as T | undefined) ?? null,
    );
  }

  run() {
    this.statement.run(...this.values);
    return Promise.resolve({ meta: { changes: 1 } });
  }
}

class CountingD1Adapter {
  readonly queries: string[] = [];
  readonly batchSizes: number[] = [];

  constructor(readonly database: DatabaseSync) {}

  prepare(sql: string) {
    this.queries.push(sql);
    return new StatementAdapter(sql, this.database.prepare(sql));
  }

  async batch(statements: StatementAdapter[]) {
    this.batchSizes.push(statements.length);
    return Promise.all(statements.map((statement) => statement.all()));
  }
}

function createMemoryR2() {
  const objects = new Map<
    string,
    { bytes: Uint8Array; httpMetadata?: R2HTTPMetadata; httpEtag: string }
  >();
  let etagSeq = 0;

  async function toBytes(value: unknown): Promise<Uint8Array> {
    if (value instanceof ReadableStream) {
      const reader = value.getReader();
      const chunks: Uint8Array[] = [];
      while (true) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        chunks.push(chunk);
      }
      const total = chunks.reduce((sum, item) => sum + item.byteLength, 0);
      const out = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return out;
    }
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (value instanceof Blob) return new Uint8Array(await value.arrayBuffer());
    return new Uint8Array();
  }

  return {
    objects,
    bucket: {
      async put(key: string, value: unknown, options?: R2PutOptions) {
        const bytes = await toBytes(value);
        const httpEtag = `"etag-${++etagSeq}"`;
        objects.set(key, {
          bytes,
          httpMetadata: options?.httpMetadata as R2HTTPMetadata | undefined,
          httpEtag,
        });
        return { key, httpEtag } as R2Object;
      },
      async head(key: string) {
        const entry = objects.get(key);
        if (!entry) return null;
        return {
          key,
          size: entry.bytes.byteLength,
          httpMetadata: entry.httpMetadata,
          httpEtag: entry.httpEtag,
        } as R2Object;
      },
      async get(key: string) {
        const entry = objects.get(key);
        if (!entry) return null;
        return {
          key,
          size: entry.bytes.byteLength,
          httpMetadata: entry.httpMetadata,
          httpEtag: entry.httpEtag,
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(entry.bytes);
              controller.close();
            },
          }),
          writeHttpMetadata(headers: Headers) {
            if (entry.httpMetadata?.contentType) {
              headers.set("content-type", entry.httpMetadata.contentType);
            }
          },
        } as unknown as R2ObjectBody;
      },
      async delete(keys: string | string[]) {
        for (const key of Array.isArray(keys) ? keys : [keys]) {
          objects.delete(key);
        }
      },
    } as unknown as R2Bucket,
  };
}

const databases: DatabaseSync[] = [];

function createFullSchemaDb() {
  const database = new DatabaseSync(":memory:");
  const migrationFiles = readdirSync(
    new URL("../migrations/", import.meta.url),
  )
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const file of migrationFiles) {
    database.exec(migration(file));
  }
  databases.push(database);
  return database;
}

afterEach(() => {
  while (databases.length) databases.pop()?.close();
});

describe("hiệu năng truy vấn, bootstrap và pipeline thumbnail", () => {
  it("migration 0028 dùng LF-only và chạy sạch trên chuỗi migration đầy đủ", () => {
    const raw = migration("0028_catalog_performance_indexes.sql");
    expect(raw.includes("\r\n")).toBe(false);

    const database = createFullSchemaDb();
    const indexRows = database
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_product%'",
      )
      .all() as Array<{ name: string }>;
    const names = indexRows.map((row) => row.name);
    expect(names).toContain("idx_products_status_sort_name");
    expect(names).toContain("idx_products_created_at");
    expect(names).toContain("idx_product_variants_lookup");
    expect(names).toContain("idx_product_images_product_sort");
    expect(names).toContain("idx_product_tags_tag_product");
  });

  it("memoize schema checks giữa các request và không tạo N+1 query cho nhiều Combo", async () => {
    const database = createFullSchemaDb();
    database.exec(`
      INSERT INTO categories (id, name, slug, sort_order, is_active)
      VALUES ('cat-combo', 'Combo ăn dặm', 'combo-an-dam', 1, 1);

      INSERT INTO products (id, name, slug, short_description, description, status, sort_order, product_type, base_price_vnd)
      VALUES
        ('prod-item', 'Bột ăn dặm mẫu', 'bot-an-dam-mau', 'Ngắn gọn', 'Mô tả', 'AVAILABLE', 1, 'STANDARD', 90000),
        ('combo-1', 'Combo 1', 'combo-1', 'Combo A', 'Mô tả dài', 'AVAILABLE', 2, 'COMBO', 150000),
        ('combo-2', 'Combo 2', 'combo-2', 'Combo B', 'Mô tả dài', 'AVAILABLE', 3, 'COMBO', 160000),
        ('combo-3', 'Combo 3', 'combo-3', 'Combo C', 'Mô tả dài', 'AVAILABLE', 4, 'COMBO', 170000);

      INSERT INTO product_categories (product_id, category_id)
      VALUES
        ('prod-item', 'cat-combo'),
        ('combo-1', 'cat-combo'),
        ('combo-2', 'cat-combo'),
        ('combo-3', 'cat-combo');

      INSERT INTO product_variants (id, product_id, name, sku, price_vnd, availability, sort_order, stock_on_hand)
      VALUES
        ('var-item', 'prod-item', 'Gói 100g', 'ITEM-1', 90000, 'AVAILABLE', 0, 10),
        ('var-c1', 'combo-1', 'Mặc định', 'CMB-1', 150000, 'AVAILABLE', 0, 0),
        ('var-c2', 'combo-2', 'Mặc định', 'CMB-2', 160000, 'AVAILABLE', 0, 0),
        ('var-c3', 'combo-3', 'Mặc định', 'CMB-3', 170000, 'AVAILABLE', 0, 0);

      INSERT INTO combo_configs (product_id, group_mode, config_version)
      VALUES
        ('combo-1', 'ALL_GROUPS', 1),
        ('combo-2', 'ALL_GROUPS', 1),
        ('combo-3', 'ALL_GROUPS', 1);

      INSERT INTO combo_groups (id, combo_product_id, name, description, selection_type, min_select, max_select, display_order)
      VALUES
        ('grp-1', 'combo-1', 'Nhóm 1', '', 'FIXED', 1, 1, 0),
        ('grp-2', 'combo-2', 'Nhóm 2', '', 'FIXED', 1, 1, 0),
        ('grp-3', 'combo-3', 'Nhóm 3', '', 'FIXED', 1, 1, 0);

      INSERT INTO combo_group_items (id, group_id, variant_id, fixed_quantity, min_quantity, max_quantity, price_adjustment, display_order)
      VALUES
        ('gi-1', 'grp-1', 'var-item', 1, 1, 1, 0, 0),
        ('gi-2', 'grp-2', 'var-item', 1, 1, 1, 0, 0),
        ('gi-3', 'grp-3', 'var-item', 2, 2, 2, 0, 0);
    `);

    const db = new CountingD1Adapter(database);
    const r2 = createMemoryR2();
    const env = {
      DB: db,
      PRODUCT_IMAGES: r2.bucket,
      ENVIRONMENT: "development",
      STOREFRONT_ACCESS_GATE_ENABLED: "false",
    } as unknown as Env;

    const firstRes = await worker.fetch(
      new Request("https://metraphuong.com/api/products?page=1&limit=24"),
      env,
      { waitUntil() {} } as unknown as ExecutionContext,
    );
    expect(firstRes.status).toBe(200);

    const queriesAfterFirst = db.queries.length;
    const secondRes = await worker.fetch(
      new Request("https://metraphuong.com/api/products?page=1&limit=24"),
      env,
      { waitUntil() {} } as unknown as ExecutionContext,
    );
    expect(secondRes.status).toBe(200);
    const secondPayload = (await secondRes.json()) as {
      data: Array<{ id: string; comboConfig?: unknown }>;
    };
    expect(secondPayload.data).toHaveLength(4);

    const secondRequestQueries = db.queries.slice(queriesAfterFirst);
    const repeatSchemaProbes = secondRequestQueries.filter(
      (sql) =>
        /sqlite_master/i.test(sql) || /pragma_table_info/i.test(sql),
    );
    expect(repeatSchemaProbes).toHaveLength(0);

    const comboItemQueries = secondRequestQueries.filter((sql) =>
      /FROM combo_groups/i.test(sql),
    );
    expect(comboItemQueries.length).toBeLessThanOrEqual(1);
    expect(db.batchSizes.length).toBeGreaterThanOrEqual(2);
  });

  it("/api/catalog-bootstrap trả đầy đủ dữ liệu khởi tạo và tôn trọng Storefront Access Gate", async () => {
    const database = createFullSchemaDb();
    database.exec(`
      INSERT INTO categories (id, name, slug, sort_order, is_active)
      VALUES ('cat-1', 'Ngũ cốc', 'ngu-coc', 1, 1);
      INSERT INTO brands (id, name, slug, sort_order, is_active)
      VALUES ('brand-test-1', 'Thương hiệu Test', 'thuong-hieu-test-perf', 1, 1);
    `);

    const db = new CountingD1Adapter(database);
    const r2 = createMemoryR2();
    const openEnv = {
      DB: db,
      PRODUCT_IMAGES: r2.bucket,
      ENVIRONMENT: "development",
      STOREFRONT_ACCESS_GATE_ENABLED: "false",
    } as unknown as Env;

    const okRes = await worker.fetch(
      new Request("https://metraphuong.com/api/catalog-bootstrap"),
      openEnv,
      { waitUntil() {} } as unknown as ExecutionContext,
    );
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as {
      data: {
        categories: unknown[];
        brands: unknown[];
        tags: unknown[];
        tagGroupsSupported: boolean;
        filterGroups: unknown[];
        storeSettings: { displayName?: string };
      };
    };
    expect(Array.isArray(okJson.data.categories)).toBe(true);
    expect(Array.isArray(okJson.data.brands)).toBe(true);
    expect(Array.isArray(okJson.data.tags)).toBe(true);
    expect(typeof okJson.data.tagGroupsSupported).toBe("boolean");
    expect(Array.isArray(okJson.data.filterGroups)).toBe(true);
    expect(typeof okJson.data.storeSettings.displayName).toBe("string");

    const gatedEnv = {
      ...openEnv,
      ENVIRONMENT: "production",
      STOREFRONT_ACCESS_GATE_ENABLED: "true",
      STOREFRONT_ACCESS_SECRET: "test-secret-1234567890",
    } as unknown as Env;
    const deniedRes = await worker.fetch(
      new Request("https://metraphuong.com/api/catalog-bootstrap"),
      gatedEnv,
      { waitUntil() {} } as unknown as ExecutionContext,
    );
    expect(deniedRes.status).toBe(401);
  });

  it("hỗ trợ upload companion thumbnail WebP và fallback ảnh gốc trên /img/thumb/*", async () => {
    const database = createFullSchemaDb();
    const db = new CountingD1Adapter(database);
    const r2 = createMemoryR2();
    const env = {
      DB: db,
      PRODUCT_IMAGES: r2.bucket,
      ENVIRONMENT: "development",
      STOREFRONT_ACCESS_GATE_ENABLED: "false",
    } as unknown as Env;

    const oldKey = "products/2026-01-01/123e4567-e89b-42d3-a456-426614174000.jpg";
    const originalBytes = new Uint8Array([1, 2, 3, 4]);
    await r2.bucket.put(oldKey, originalBytes, {
      httpMetadata: { contentType: "image/jpeg" },
    });

    // Ảnh cũ chưa có companion thumbnail phải fallback 200 OK sang ảnh gốc.
    const fallbackRes = await worker.fetch(
      new Request(`https://metraphuong.com/img/thumb/${oldKey}`),
      env,
      { waitUntil() {} } as unknown as ExecutionContext,
    );
    expect(fallbackRes.status).toBe(200);
    expect(fallbackRes.headers.get("x-image-variant")).toBe("original-fallback");
    expect(fallbackRes.headers.get("cache-control")).toBe("public, max-age=300");

    // Upload companion thumbnail WebP cho ảnh gốc.
    const thumbBytes = new Uint8Array([82, 73, 70, 70]);
    const uploadThumbRes = await worker.fetch(
      new Request("https://metraphuong.com/api/admin/images/thumb", {
        method: "POST",
        headers: {
          "content-type": "image/webp",
          "x-source-key": oldKey,
        },
        body: thumbBytes,
      }),
      env,
      { waitUntil() {} } as unknown as ExecutionContext,
    );
    expect(uploadThumbRes.status).toBe(201);
    const expectedThumbKey = getThumbnailStorageKey(oldKey);
    expect(expectedThumbKey).toBe(
      "thumbs/products/2026-01-01/123e4567-e89b-42d3-a456-426614174000.webp",
    );
    expect(r2.objects.has(expectedThumbKey!)).toBe(true);

    // Sau khi có companion thumbnail, /img/thumb/* phục vụ bản thumb immutable.
    const thumbHitRes = await worker.fetch(
      new Request(`https://metraphuong.com/img/thumb/${oldKey}`),
      env,
      { waitUntil() {} } as unknown as ExecutionContext,
    );
    expect(thumbHitRes.status).toBe(200);
    expect(thumbHitRes.headers.get("x-image-variant")).toBe("thumb");
    expect(thumbHitRes.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );

    // Khóa không hợp lệ hoặc không tồn tại trả 404.
    const invalidRes = await worker.fetch(
      new Request("https://metraphuong.com/img/thumb/products%2F..%2Fsecret.webp"),
      env,
      { waitUntil() {} } as unknown as ExecutionContext,
    );
    expect(invalidRes.status).toBe(404);

    const missingRes = await worker.fetch(
      new Request(
        "https://metraphuong.com/img/thumb/products/2026-01-01/123e4567-e89b-42d3-a456-426614174999.webp",
      ),
      env,
      { waitUntil() {} } as unknown as ExecutionContext,
    );
    expect(missingRes.status).toBe(404);
  });
});
