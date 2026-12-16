import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import worker from "../workers/app";
import { cartDetails } from "../app/components/ui";
import {
  collectCartLookupIds,
  loadProductsByLookup,
  mapApiProduct,
  reconcileCatalogLookupProducts,
  type ApiProduct,
} from "../app/lib/catalog-context";
import type { Product } from "../app/lib/catalog";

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

class MemoryD1Adapter {
  constructor(readonly database: DatabaseSync) {}

  prepare(sql: string) {
    return new StatementAdapter(sql, this.database.prepare(sql));
  }

  async batch(statements: StatementAdapter[]) {
    return Promise.all(statements.map((statement) => statement.all()));
  }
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

function createEnv(database: DatabaseSync, overrides: Partial<Env> = {}) {
  return {
    DB: new MemoryD1Adapter(database),
    ENVIRONMENT: "development",
    STOREFRONT_ACCESS_GATE_ENABLED: "false",
    ...overrides,
  } as unknown as Env;
}

afterEach(() => {
  while (databases.length) databases.pop()?.close();
});

describe("POST /api/products/lookup và hydrate giỏ hàng", () => {
  it("tra cứu đúng sản phẩm thường ngoài trang 1 và Combo, loại trừ biến thể/sản phẩm ẩn hoặc archived", async () => {
    const database = createFullSchemaDb();
    database.exec(`
      INSERT INTO categories (id, name, slug, sort_order, is_active)
      VALUES ('cat-lookup-test', 'Danh mục lookup', 'danh-muc-lookup-test', 1, 1);
    `);

    const insertProduct = database.prepare(`
      INSERT INTO products (id, name, slug, short_description, description, status, sort_order, product_type, base_price_vnd)
      VALUES (?, ?, ?, 'Mô tả ngắn', 'Mô tả', ?, ?, ?, ?)
    `);
    const insertCat = database.prepare(
      `INSERT INTO product_categories (product_id, category_id) VALUES (?, 'cat-lookup-test')`,
    );
    const insertVariant = database.prepare(`
      INSERT INTO product_variants (id, product_id, name, sku, price_vnd, availability, sort_order, track_inventory, stock_on_hand, reserved_quantity, archived_at)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, 0, ?)
    `);

    for (let i = 1; i <= 30; i += 1) {
      const pid = `prod-${String(i).padStart(2, "0")}`;
      const vid = `var-${String(i).padStart(2, "0")}`;
      insertProduct.run(pid, `Sản phẩm ${i}`, `san-pham-${i}`, "AVAILABLE", i, "STANDARD", 50000 + i * 1000);
      insertCat.run(pid);
      insertVariant.run(vid, pid, `Gói ${i}`, `SKU-${i}`, 50000 + i * 1000, "AVAILABLE", 1, 5, null);
    }

    // Thêm sản phẩm hết hàng, biến thể ẩn, biến thể đã archive, và sản phẩm bị ẩn.
    insertProduct.run("prod-oos", "Sản phẩm hết hàng", "san-pham-het", "OUT_OF_STOCK", 31, "STANDARD", 80000);
    insertVariant.run("var-oos", "prod-oos", "Hộp 100g", "SKU-OOS", 80000, "OUT_OF_STOCK", 1, 0, null);
    insertVariant.run("var-hidden-on-active", "prod-30", "Biến thể ẩn", "SKU-HID", 99000, "HIDDEN", 1, 5, null);
    insertVariant.run("var-archived", "prod-30", "Biến thể cũ", "SKU-ARC", 99000, "AVAILABLE", 1, 5, "2026-01-01T00:00:00Z");

    insertProduct.run("prod-hidden", "Sản phẩm ẩn", "san-pham-an", "HIDDEN", 32, "STANDARD", 90000);
    insertVariant.run("var-of-hidden", "prod-hidden", "Mặc định", "SKU-PHID", 90000, "AVAILABLE", 1, 5, null);

    // Thêm Combo hợp lệ.
    insertProduct.run("combo-1", "Combo ăn dặm tiết kiệm", "combo-an-dam", "AVAILABLE", 33, "COMBO", 145000);
    insertCat.run("combo-1");
    insertVariant.run("var-combo-1", "combo-1", "Mặc định", "CMB-1", 145000, "AVAILABLE", 0, 0, null);
    database.exec(`
      INSERT INTO combo_configs (product_id, group_mode, config_version)
      VALUES ('combo-1', 'ALL_GROUPS', 1);
      INSERT INTO combo_groups (id, combo_product_id, name, description, selection_type, min_select, max_select, display_order)
      VALUES ('grp-1', 'combo-1', 'Món chính', '', 'FIXED', 1, 1, 0);
      INSERT INTO combo_group_items (id, group_id, variant_id, fixed_quantity, min_quantity, max_quantity, price_adjustment, display_order)
      VALUES ('gi-1', 'grp-1', 'var-30', 1, 1, 1, 0, 0);
    `);

    const env = createEnv(database);
    const res = await worker.fetch(
      new Request("https://metraphuong.com/api/products/lookup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          variantIds: [
            "var-30",
            "var-oos",
            "var-hidden-on-active",
            "var-archived",
            "var-of-hidden",
            "var-deleted",
          ],
          productIds: ["combo-1", "prod-hidden"],
        }),
      }),
      env,
      { waitUntil() {} } as unknown as ExecutionContext,
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { success: boolean; data: ApiProduct[] };
    expect(body.success).toBe(true);
    const mapped = body.data.map(mapApiProduct);

    // Chỉ trả prod-30 (đang bán), prod-oos (để hiển thị hết hàng), combo-1 (Combo khả dụng).
    expect(mapped.map((p) => p.id).sort()).toEqual(["combo-1", "prod-30", "prod-oos"]);

    const prod30 = mapped.find((p) => p.id === "prod-30");
    expect(prod30?.variants.map((v) => v.id)).toEqual(["var-30"]);
    const combo1 = mapped.find((p) => p.id === "combo-1");
    expect(combo1?.comboConfig?.groups).toHaveLength(1);
    expect(combo1?.comboConfig?.groups[0].items[0]).toMatchObject({
      variantId: "var-30",
      productStatus: "AVAILABLE",
      availableQuantity: 5,
    });

    // Kiểm tra cartDetails hoạt động chính xác với dữ liệu đã hydrate.
    const details = cartDetails(
      [
        { variantId: "var-30", quantity: 2 },
        { variantId: "var-oos", quantity: 1 },
        { variantId: "var-deleted", quantity: 1 },
        {
          variantId: "combo:combo-1:fixed",
          lineType: "COMBO",
          comboProductId: "combo-1",
          comboVersion: 1,
          comboSelection: { items: [] },
          quantity: 1,
          priceVnd: 145000,
        },
      ],
      mapped,
    );
    expect(details).toHaveLength(4);
    expect(details[0].unavailable).toBe(false);
    expect(details[0].lineTotal).toBe(160000);
    expect(details[1].unavailable).toBe(true); // Hết hàng thật sự
    expect(details[2].unavailable).toBe(true); // Đã xóa thật sự
    expect(details[3].unavailable).toBe(false); // Combo hợp lệ
  });

  it("trả mảng rỗng khi danh sách trống và trả 422 khi payload không hợp lệ hoặc vượt 50 ID", async () => {
    const database = createFullSchemaDb();
    const env = createEnv(database);

    const emptyRes = await worker.fetch(
      new Request("https://metraphuong.com/api/products/lookup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ variantIds: [], productIds: [] }),
      }),
      env,
      { waitUntil() {} } as unknown as ExecutionContext,
    );
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).toEqual({ success: true, data: [] });

    const tooManyRes = await worker.fetch(
      new Request("https://metraphuong.com/api/products/lookup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          variantIds: Array.from({ length: 40 }, (_, i) => `v-${i}`),
          productIds: Array.from({ length: 11 }, (_, i) => `p-${i}`),
        }),
      }),
      env,
      { waitUntil() {} } as unknown as ExecutionContext,
    );
    expect(tooManyRes.status).toBe(422);

    const badTypeRes = await worker.fetch(
      new Request("https://metraphuong.com/api/products/lookup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ variantIds: [123] }),
      }),
      env,
      { waitUntil() {} } as unknown as ExecutionContext,
    );
    expect(badTypeRes.status).toBe(422);
  });

  it("tôn trọng Storefront Access Gate trên /api/products/lookup", async () => {
    const database = createFullSchemaDb();
    const gatedEnv = createEnv(database, {
      ENVIRONMENT: "production",
      STOREFRONT_ACCESS_GATE_ENABLED: "true",
      STOREFRONT_ACCESS_SECRET: "test-secret-1234567890",
    });

    const denied = await worker.fetch(
      new Request("https://metraphuong.com/api/products/lookup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ variantIds: ["var-1"] }),
      }),
      gatedEnv,
      { waitUntil() {} } as unknown as ExecutionContext,
    );
    expect(denied.status).toBe(401);
  });

  it("collectCartLookupIds và loadProductsByLookup tách ID, chia lô <= 50 và xử lý redirect/lỗi", async () => {
    const collected = collectCartLookupIds([
      { variantId: " v-2 " },
      { variantId: "v-1" },
      { variantId: "v-2" },
      { variantId: "combo-line-1", lineType: "COMBO", comboProductId: "p-combo-1" },
      { variantId: "combo-line-2", lineType: "COMBO", productId: "p-combo-2" },
    ]);
    expect(collected).toEqual({
      variantIds: ["v-1", "v-2"],
      productIds: ["p-combo-1", "p-combo-2"],
    });

    const requests: Array<{ variantIds: string[]; productIds: string[] }> = [];
    const products = await loadProductsByLookup(
      {
        variantIds: Array.from({ length: 55 }, (_, i) => `v-${i}`),
        productIds: ["p-combo-1"],
      },
      async (_input, init) => {
        const parsed = JSON.parse(String(init?.body)) as {
          variantIds: string[];
          productIds: string[];
        };
        requests.push(parsed);
        return new Response(
          JSON.stringify({
            success: true,
            data: [
              {
                id: `prod-${requests.length}`,
                slug: `prod-${requests.length}`,
                name: `Sản phẩm ${requests.length}`,
                variants: [
                  {
                    id: parsed.variantIds[0] ?? "var-fallback",
                    name: "Mặc định",
                    sku: "SKU",
                    priceVnd: 50000,
                    availability: "AVAILABLE",
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    );
    expect(requests).toHaveLength(2);
    expect(requests[0].variantIds).toHaveLength(50);
    expect(requests[0].productIds).toHaveLength(0);
    expect(requests[1].variantIds).toHaveLength(5);
    expect(requests[1].productIds).toEqual(["p-combo-1"]);
    expect(products).toHaveLength(2);

    const redirects: string[] = [];
    await expect(
      loadProductsByLookup(
        { variantIds: ["v-1"] },
        async () => new Response(JSON.stringify({}), { status: 401 }),
        (path) => redirects.push(path),
      ),
    ).rejects.toThrow("PRODUCT_LOOKUP_FAILED");
    expect(redirects).toEqual(["/access-required"]);
  });

  it("reconcileCatalogLookupProducts gỡ bỏ sản phẩm/biến thể cũ bị ẩn hoặc xóa và giữ sản phẩm khác", () => {
    const prodA: Product = {
      id: "prod-a",
      slug: "prod-a",
      name: "A",
      brand: "B",
      shortDescription: "",
      description: "",
      image: "/a.jpg",
      category: "",
      age: "",
      tags: [],
      status: "AVAILABLE",
      variants: [
        { id: "var-a1", name: "100g", sku: "A1", priceVnd: 50000, availability: "AVAILABLE" },
        { id: "var-a2", name: "200g", sku: "A2", priceVnd: 90000, availability: "AVAILABLE" },
      ],
    };
    const prodB: Product = {
      ...prodA,
      id: "prod-b",
      slug: "prod-b",
      name: "B",
      variants: [{ id: "var-b1", name: "100g", sku: "B1", priceVnd: 60000, availability: "AVAILABLE" }],
    };
    const comboOld: Product = {
      ...prodA,
      id: "combo-old",
      slug: "combo-old",
      name: "Combo cũ",
      productType: "COMBO",
      variants: [],
    };

    // Trường hợp var-a1 và combo-old bị xóa/ẩn trên server (server không trả lại), còn var-a2 không bị gỡ và prodB không được query.
    const reconciled = reconcileCatalogLookupProducts(
      [prodA, prodB, comboOld],
      { variantIds: ["var-a1"], productIds: ["combo-old"] },
      [],
    );
    expect(reconciled.map((p) => p.id)).toEqual(["prod-a", "prod-b"]);
    expect(reconciled.find((p) => p.id === "prod-a")?.variants.map((v) => v.id)).toEqual(["var-a2"]);

    // Nếu biến thể duy nhất của prodB bị gỡ thì cả prodB cũng bị loại bỏ.
    const reconciledEmpty = reconcileCatalogLookupProducts(
      [prodB],
      { variantIds: ["var-b1"], productIds: [] },
      [],
    );
    expect(reconciledEmpty).toEqual([]);
  });

  it("cartDetails kiểm tra Product.status, tồn kho vượt ngưỡng, Combo version/thành phần/giá mới và tổng tồn kho chéo dòng", () => {
    const baseComboProduct: Product = {
      id: "combo-live",
      slug: "combo-live",
      name: "Combo Ăn Dặm",
      brand: "BabyJoy",
      shortDescription: "",
      description: "",
      image: "/combo.jpg",
      category: "",
      age: "",
      tags: [],
      status: "AVAILABLE",
      productType: "COMBO",
      basePriceVnd: 180000,
      variants: [],
      comboConfig: {
        productId: "combo-live",
        groupMode: "ALL_GROUPS",
        configVersion: 2,
        groups: [
          {
            id: "grp-1",
            comboProductId: "combo-live",
            name: "Nhóm 1",
            description: "",
            selectionType: "FIXED",
            minSelect: 1,
            maxSelect: 1,
            displayOrder: 0,
            items: [
              {
                id: "gi-1",
                groupId: "grp-1",
                variantId: "var-shared",
                fixedQuantity: 2,
                minQuantity: 2,
                maxQuantity: 2,
                priceAdjustment: 10000,
                displayOrder: 0,
                productStatus: "AVAILABLE",
                availability: "AVAILABLE",
                availableQuantity: 3,
              },
            ],
          },
        ],
      },
    };

    const standardProducts: Product[] = [
      {
        id: "prod-oos-parent",
        slug: "prod-oos-parent",
        name: "Sản phẩm tạm ngưng ở cấp Product",
        brand: "",
        shortDescription: "",
        description: "",
        image: "/p1.jpg",
        category: "",
        age: "",
        tags: [],
        status: "OUT_OF_STOCK",
        variants: [
          {
            id: "var-active-under-oos-product",
            name: "Gói 1",
            sku: "P1",
            priceVnd: 50000,
            availability: "AVAILABLE",
          },
        ],
      },
      {
        id: "prod-shared",
        slug: "prod-shared",
        name: "Bánh gạo dùng chung",
        brand: "",
        shortDescription: "",
        description: "",
        image: "/p2.jpg",
        category: "",
        age: "",
        tags: [],
        status: "AVAILABLE",
        variants: [
          {
            id: "var-shared",
            name: "Hộp 50g",
            sku: "SHARED-50",
            priceVnd: 65000,
            availability: "AVAILABLE",
            trackInventory: true,
            stockOnHand: 3,
            reservedQuantity: 0,
            availableQuantity: 3,
          },
        ],
      },
      baseComboProduct,
    ];

    // 1) Product.status !== AVAILABLE dù variant AVAILABLE -> unavailable: true
    const parentOos = cartDetails(
      [{ variantId: "var-active-under-oos-product", quantity: 1 }],
      standardProducts,
    );
    expect(parentOos[0].unavailable).toBe(true);

    // 2) Standard vượt tồn kho đơn lẻ (mua 4 > còn 3)
    const singleInsufficient = cartDetails(
      [{ variantId: "var-shared", quantity: 4 }],
      standardProducts,
    );
    expect(singleInsufficient[0].unavailable).toBe(false);
    expect(singleInsufficient[0].insufficientStock).toBe(true);
    expect(singleInsufficient[0].maxAvailableQuantity).toBe(3);

    // 3) Combo lệch configVersion -> unavailable: true
    const staleCombo = cartDetails(
      [
        {
          variantId: "combo:combo-live:v1",
          lineType: "COMBO",
          comboProductId: "combo-live",
          comboVersion: 1,
          comboSelection: { configVersion: 1, items: [] },
          quantity: 1,
          priceVnd: 150000,
        },
      ],
      standardProducts,
    );
    expect(staleCombo[0].unavailable).toBe(true);

    // 4) Combo có món thành phần bị tạm ngưng ở Product hoặc Variant -> unavailable: true
    const brokenComponentCombo = cartDetails(
      [
        {
          variantId: "combo:combo-live:v2",
          lineType: "COMBO",
          comboProductId: "combo-live",
          comboVersion: 2,
          comboSelection: { configVersion: 2, items: [] },
          quantity: 1,
        },
      ],
      [
        {
          ...baseComboProduct,
          comboConfig: {
            ...baseComboProduct.comboConfig!,
            groups: [
              {
                ...baseComboProduct.comboConfig!.groups[0],
                items: [
                  {
                    ...baseComboProduct.comboConfig!.groups[0].items[0],
                    productStatus: "OUT_OF_STOCK",
                  },
                ],
              },
            ],
          },
        },
      ],
    );
    expect(brokenComponentCombo[0].unavailable).toBe(true);

    // 5) Combo hợp lệ phản ánh giá mới (180k + 2 * 10k = 200k) và cộng dồn tồn kho chéo dòng (2 trong Combo + 2 ở dòng thường = 4 > 3)
    const combinedLines = cartDetails(
      [
        { variantId: "var-shared", quantity: 2 },
        {
          variantId: "combo:combo-live:v2",
          lineType: "COMBO",
          comboProductId: "combo-live",
          comboVersion: 2,
          comboSelection: { configVersion: 2, items: [] },
          quantity: 1,
          priceVnd: 150000, // giá snapshot cũ
        },
      ],
      standardProducts,
    );
    expect(combinedLines[0].unavailable).toBe(false);
    expect(combinedLines[0].insufficientStock).toBe(true);
    expect(combinedLines[1].unavailable).toBe(false);
    expect(combinedLines[1].insufficientStock).toBe(true);
    expect(combinedLines[1].variant.priceVnd).toBe(200000);
    expect(combinedLines[1].lineTotal).toBe(200000);
    expect(combinedLines[1].maxAvailableQuantity).toBe(1);
  });
});
