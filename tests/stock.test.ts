import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import worker from "../workers/app";
import { confirmInventoryOrder } from "../workers/inventory";
import { syncLinkedStock } from "../workers/stock";

class StatementAdapter {
  private values: unknown[] = [];

  constructor(private readonly statement: StatementSync) {}

  bind(...values: unknown[]) {
    const next = new StatementAdapter(this.statement);
    next.values = values;
    return next;
  }

  all<T>() {
    return Promise.resolve({ results: this.statement.all(...(this.values as never[])) as T[] });
  }

  first<T>() {
    return Promise.resolve((this.statement.get(...(this.values as never[])) as T | undefined) ?? null);
  }

  run() {
    const result = this.statement.run(...(this.values as never[]));
    return Promise.resolve({ meta: { changes: Number(result.changes) } });
  }
}

class D1Adapter {
  /** Chạy một lần ngay trước batch kế tiếp — giả lập một lệnh ghi khác chen vào giữa lúc đọc và lúc ghi. */
  beforeNextBatch?: () => void;

  constructor(readonly database: DatabaseSync) {}

  prepare(sql: string) {
    return new StatementAdapter(this.database.prepare(sql));
  }

  async batch(statements: StatementAdapter[]) {
    const hook = this.beforeNextBatch;
    this.beforeNextBatch = undefined;
    hook?.();
    this.database.exec("BEGIN");
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      this.database.exec("COMMIT");
      return results;
    } catch (caught) {
      this.database.exec("ROLLBACK");
      throw caught;
    }
  }
}

const KEY = "test-stock-key-0123456789";
const databases: DatabaseSync[] = [];

function createEnv(overrides: Record<string, unknown> = {}) {
  const database = new DatabaseSync(":memory:");
  readdirSync("migrations")
    .filter((name) => /^\d{4}_.+\.sql$/.test(name))
    .sort()
    .forEach((name) => database.exec(readFileSync(`migrations/${name}`, "utf8")));
  databases.push(database);
  const db = new D1Adapter(database);
  return {
    database,
    db,
    env: {
      DB: db,
      PRODUCT_IMAGES: { head: async () => null, delete: async () => undefined },
      ENVIRONMENT: "development",
      DIRECT_SELLER_SHARE_ENABLED: "false",
      MESSENGER_CHECKOUT_ENABLED: "false",
      STOREFRONT_ACCESS_GATE_ENABLED: "false",
      STOCK_API_KEY: KEY,
      ...overrides,
    } as unknown as Env,
  };
}

afterEach(() => {
  while (databases.length) databases.pop()?.close();
});

function api(env: Env, path: string, init?: RequestInit) {
  return worker.fetch(new Request(`https://metraphuong.com${path}`, init), env, {} as ExecutionContext);
}

type Json = Record<string, any>;

function setup(overrides?: Record<string, unknown>) {
  const ctx = createEnv(overrides);
  const get = async (params: Record<string, string>) =>
    (await (await api(ctx.env, `/api/stock?${new URLSearchParams(params)}`, { headers: { "x-stock-key": KEY } })).json()) as Json;
  const post = async (body: Json) =>
    (await (
      await api(ctx.env, "/api/stock", {
        method: "POST",
        headers: { "x-stock-key": KEY, "content-type": "application/json" },
        body: JSON.stringify(body),
      })
    ).json()) as Json;
  const rows = () =>
    ctx.database
      .prepare("SELECT id, barcode, name, hsd, qty, price_vnd AS price, le, unit_key AS unitKey FROM stock_lots ORDER BY sort_order")
      .all() as Array<{ id: string; barcode: string; name: string; hsd: string; qty: number; price: number; le: number; unitKey: string }>;
  return { ...ctx, get, post, rows };
}

const P = { barcode: "5060107330214", name: "Bánh Ella's dâu chuối", price: 140000 };

describe("API kho app — cùng cách gọi với Apps Script", () => {
  it("thiếu / sai key bị từ chối; chưa cấu hình secret thì báo 503", async () => {
    const { env } = createEnv();
    expect((await api(env, "/api/stock?action=ping")).status).toBe(401);
    expect((await api(env, "/api/stock?action=ping", { headers: { "x-stock-key": "x" } })).status).toBe(401);
    const ok = await api(env, "/api/stock?action=ping", { headers: { "x-stock-key": KEY } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(await ok.json()).toEqual({ ok: true });
    const { env: missing } = createEnv({ STOCK_API_KEY: "" });
    expect((await api(missing, "/api/stock?action=ping", { headers: { "x-stock-key": "" } })).status).toBe(503);
  });

  it("ghi 1 sản phẩm với nhiều date → mỗi date một dòng, ID 8 ký tự", async () => {
    const { post, rows } = setup();
    const out = await post({ action: "add", ...P, lots: [{ hsd: "2027-03-15", qty: 3 }, { hsd: "30/06/2027", qty: 5 }] });
    expect(out.results.map((r: Json) => r.status)).toEqual(["created", "created"]);
    const r = rows();
    expect(r.map((x) => [x.barcode, x.name, x.hsd, x.qty, x.price, x.le])).toEqual([
      [P.barcode, P.name, "2027-03-15", 3, 140000, 0],
      [P.barcode, P.name, "2027-06-30", 5, 140000, 0],
    ]);
    expect(r[0]!.id).toMatch(/^[0-9a-f]{8}$/);
    expect(r[0]!.unitKey).toBe(`b:${P.barcode}`);
  });

  it("cùng mã + cùng date → duplicate (không ghi), xác nhận → cộng dồn", async () => {
    const { post, rows } = setup();
    await post({ action: "add", ...P, lots: [{ hsd: "2027-03-15", qty: 3 }] });
    const d = await post({ action: "add", ...P, lots: [{ hsd: "2027-03-15", qty: 2 }, { hsd: "2027-08-01", qty: 1 }] });
    expect(d.results[0]).toMatchObject({ status: "duplicate", currentQty: 3 });
    expect(d.results[1].status).toBe("created");
    expect(rows()).toHaveLength(2);
    const m = await post({ action: "add", ...P, lots: [{ hsd: "2027-03-15", qty: 2 }], confirmMerge: true });
    expect(m.results[0]).toMatchObject({ status: "merged", newQty: 5 });
    expect(rows()).toHaveLength(2);
  });

  it("giá theo sản phẩm; ghi không nhập giá → giữ giá đang có", async () => {
    const { post, rows } = setup();
    await post({ action: "add", ...P, lots: [{ hsd: "2027-03-15", qty: 3 }] });
    await post({ action: "add", ...P, price: 150000, lots: [{ hsd: "2027-06-30", qty: 1 }] });
    expect(rows().map((r) => r.price)).toEqual([150000, 150000]);
    await post({ action: "add", ...P, price: 0, lots: [{ hsd: "2027-07-30", qty: 1 }] });
    await post({ action: "add", ...P, price: "", lots: [{ hsd: "2027-09-30", qty: 1 }] });
    expect(rows().map((r) => r.price)).toEqual([150000, 150000, 150000, 150000]);
  });

  it("hàng không mã vạch: khoá theo tên (không phân biệt hoa thường, khoảng trắng)", async () => {
    const { post, rows } = setup();
    await post({ action: "add", barcode: "", name: "Bánh  gạo chuối", price: 50000, lots: [{ hsd: "2027-01-31", qty: 2 }] });
    const d = await post({ action: "add", barcode: "", name: " bánh gạo CHUỐI ", price: 50000, lots: [{ hsd: "2027-01-31", qty: 1 }] });
    expect(d.results[0].status).toBe("duplicate");
    expect(rows()).toHaveLength(1);
    expect(rows()[0]!.unitKey).toBe("n:bánh gạo chuối");
  });

  it("lookup theo mã: đủ mọi date, gần hết hạn trước; UPC 12 số = EAN-13 số 0 đầu", async () => {
    const { get, post } = setup();
    await post({ action: "add", barcode: "0012345678905", name: "X", price: 1, lots: [{ hsd: "2027-09-30", qty: 1 }, { hsd: "2027-03-15", qty: 4 }] });
    const out = await get({ action: "lookup", barcode: "012345678905" });
    expect(out.found).toBe(true);
    expect(out.lots.map((l: Json) => l.hsd)).toEqual(["2027-03-15", "2027-09-30"]);
    expect(out.product).toEqual({ barcode: "0012345678905", name: "X", price: 1, priceLe: 0 });
    expect((await get({ action: "lookup", barcode: "999" })).found).toBe(false);
    expect((await get({ action: "lookup", barcode: "" })).ok).toBe(false);
  });

  it("adjust: đúng expect → cập nhật; sai → conflict; id lạ → notFound; âm → lỗi", async () => {
    const { post, rows } = setup();
    const id = (await post({ action: "add", ...P, lots: [{ hsd: "2027-03-15", qty: 3 }] })).results[0].id;
    const expectRow = { barcode: P.barcode, hsd: "2027-03-15", qty: 3 };
    expect((await post({ action: "adjust", id, expect: expectRow, delta: -2 })).newQty).toBe(1);
    expect(rows()[0]!.qty).toBe(1);
    expect((await post({ action: "adjust", id, expect: expectRow, delta: -1 })).status).toBe("conflict");
    expect((await post({ action: "adjust", id: "zzzzzzzz", expect: expectRow, delta: 1 })).status).toBe("notFound");
    expect((await post({ action: "adjust", id, expect: { ...expectRow, qty: 1 }, delta: -5 })).ok).toBe(false);
    expect(rows()[0]!.qty).toBe(1);
  });

  it("updateLot đổi sang date đang có → duplicate; xác nhận → gộp, xoá dòng đang sửa", async () => {
    const { post, rows } = setup();
    const r = (await post({ action: "add", ...P, lots: [{ hsd: "2027-03-15", qty: 3 }, { hsd: "2027-06-15", qty: 7 }] })).results;
    const expectRow = { barcode: P.barcode, hsd: "2027-03-15", qty: 3 };
    expect((await post({ action: "updateLot", id: r[0].id, expect: expectRow, hsd: "2027-06-15" })).status).toBe("duplicate");
    const m = await post({ action: "updateLot", id: r[0].id, expect: expectRow, hsd: "2027-06-15", confirmMerge: true });
    expect(m).toMatchObject({ status: "merged", newQty: 10, id: r[1].id });
    expect(rows().map((x) => [x.hsd, x.qty])).toEqual([["2027-06-15", 10]]);
    const u = await post({ action: "updateLot", id: r[1].id, expect: { ...expectRow, hsd: "2027-06-15", qty: 10 }, hsd: "2027-12-31", qty: 0 });
    expect(u).toMatchObject({ status: "updated", newQty: 0 });
    expect(rows().map((x) => [x.hsd, x.qty])).toEqual([["2027-12-31", 0]]);
  });

  it("deleteLot xoá đúng dòng", async () => {
    const { post, rows } = setup();
    const r = (await post({ action: "add", ...P, lots: [{ hsd: "2027-03-15", qty: 3 }, { hsd: "2027-06-15", qty: 7 }] })).results;
    expect((await post({ action: "deleteLot", id: r[0].id, expect: { barcode: P.barcode, hsd: "2027-03-15", qty: 3 } })).status).toBe("deleted");
    expect(rows().map((x) => x.qty)).toEqual([7]);
  });

  it("updateProduct đổi tên + giá cho mọi date; hàng không mã theo tên cũ", async () => {
    const { post, rows } = setup();
    await post({ action: "add", ...P, lots: [{ hsd: "2027-03-15", qty: 3 }, { hsd: "2027-06-15", qty: 7 }] });
    expect((await post({ action: "updateProduct", barcode: P.barcode, name: "Mới", price: 99000 })).rowsChanged).toBe(2);
    expect(rows().every((r) => r.name === "Mới" && r.price === 99000)).toBe(true);
    await post({ action: "add", barcode: "", name: "Bánh gạo", price: 1, lots: [{ hsd: "2027-01-31", qty: 2 }] });
    expect((await post({ action: "updateProduct", barcode: "", oldName: "bánh gạo", name: "Bánh gạo vị táo", price: 2 })).rowsChanged).toBe(1);
    expect(rows()[2]).toMatchObject({ name: "Bánh gạo vị táo", price: 2, unitKey: "n:bánh gạo vị táo" });
    expect((await post({ action: "updateProduct", barcode: "999", name: "X" })).status).toBe("notFound");
  });

  it("snapshot: [id, mã, tên, date, số lượng, giá, lẻ]", async () => {
    const { get, post } = setup();
    const id = (await post({ action: "add", barcode: "111", name: "A", price: 10, lots: [{ hsd: "31/01/2027", qty: 1 }] })).results[0].id;
    const out = await get({ action: "snapshot" });
    expect(out.rows).toEqual([[id, "111", "A", "2027-01-31", 1, 10, 0]]);
    expect(typeof out.serverTime).toBe("string");
  });

  it("giá app gửi: số / chữ đều hiểu; sai hoặc quá lớn → lỗi, không ghi", async () => {
    for (const price of [140000, "140000", "140.000", "140,000 ₫", "140 000đ"]) {
      const { post, rows } = setup();
      expect((await post({ action: "add", ...P, price, lots: [{ hsd: "2027-03-15", qty: 1 }] })).ok, String(price)).toBe(true);
      expect(rows()[0]!.price, String(price)).toBe(140000);
    }
    for (const price of ["9a0649ba", "26012e58", 10000001, -5, 1400.5, "14.00"]) {
      const { post, rows } = setup();
      expect((await post({ action: "add", ...P, price, lots: [{ hsd: "2027-03-15", qty: 1 }] })).ok, String(price)).toBe(false);
      expect(rows(), String(price)).toHaveLength(0);
    }
    const { post, rows } = setup();
    await post({ action: "add", ...P, lots: [{ hsd: "2027-03-15", qty: 1 }] });
    expect((await post({ action: "updateProduct", barcode: P.barcode, name: P.name, price: 99999999 })).ok).toBe(false);
    expect(rows()[0]!.price).toBe(140000);
  });

  it("hàng lẻ: dòng riêng, cùng date với lốc không trùng, giá lẻ riêng", async () => {
    const { get, post, rows } = setup();
    await post({ action: "add", ...P, lots: [{ hsd: "2027-03-15", qty: 2 }] });
    const r = await post({ action: "add", ...P, le: true, price: 40000, lots: [{ hsd: "2027-03-15", qty: 3 }] });
    expect(r.results[0].status).toBe("created");
    expect(rows().map((x) => [x.qty, x.price, x.le, x.unitKey])).toEqual([
      [2, 140000, 0, `b:${P.barcode}`],
      [3, 40000, 1, `b:${P.barcode}|le`],
    ]);
    const l = await get({ action: "lookup", barcode: P.barcode });
    expect([l.product.price, l.product.priceLe]).toEqual([140000, 40000]);
    expect(l.lots.map((x: Json) => [x.qty, x.le])).toEqual([[2, false], [3, true]]);
    expect((await get({ action: "snapshot" })).rows.map((x: unknown[]) => [x[4], x[5], x[6]])).toEqual([[2, 140000, 0], [3, 40000, 1]]);
  });

  it("hàng lẻ trùng date lẻ → hỏi cộng dồn; giá lẻ đổi không đụng giá lốc; bỏ trống giá lẻ → giữ", async () => {
    const { post, rows } = setup();
    await post({ action: "add", ...P, lots: [{ hsd: "2027-03-15", qty: 2 }] });
    await post({ action: "add", ...P, le: true, price: 40000, lots: [{ hsd: "2027-03-15", qty: 3 }] });
    const d = await post({ action: "add", ...P, le: true, price: 45000, lots: [{ hsd: "2027-03-15", qty: 1 }] });
    expect(d.results[0]).toMatchObject({ status: "duplicate", currentQty: 3 });
    expect(rows().map((x) => x.price)).toEqual([140000, 45000]);
    await post({ action: "add", ...P, le: true, price: 0, lots: [{ hsd: "2027-06-30", qty: 4 }] });
    await post({ action: "add", ...P, price: 0, lots: [{ hsd: "2027-07-31", qty: 1 }] });
    expect(rows().map((x) => x.price)).toEqual([140000, 45000, 45000, 140000]);
  });

  it("chỉ bán lẻ: tra cứu ra giá lẻ, giá lốc 0; đổi tên áp dụng cả lốc và lẻ", async () => {
    const { get, post, rows } = setup();
    await post({ action: "add", ...P, le: true, price: 40000, lots: [{ hsd: "2027-03-15", qty: 3 }] });
    const l = await get({ action: "lookup", barcode: P.barcode });
    expect([l.product.price, l.product.priceLe]).toEqual([0, 40000]);
    await post({ action: "add", ...P, name: "Tên mới", lots: [{ hsd: "2027-03-15", qty: 1 }] });
    expect(rows().every((x) => x.name === "Tên mới")).toBe(true);
  });

  it("updateProduct: price = giá lốc, priceLe = giá lẻ, bỏ trống thì giữ", async () => {
    const { post, rows } = setup();
    await post({ action: "add", ...P, lots: [{ hsd: "2027-03-15", qty: 2 }] });
    await post({ action: "add", ...P, le: true, price: 40000, lots: [{ hsd: "2027-03-15", qty: 3 }] });
    expect((await post({ action: "updateProduct", barcode: P.barcode, name: "X", priceLe: 42000 })).rowsChanged).toBe(2);
    expect(rows().map((x) => [x.name, x.price])).toEqual([["X", 140000], ["X", 42000]]);
    await post({ action: "updateProduct", barcode: P.barcode, name: "X", price: 150000 });
    expect(rows().map((x) => x.price)).toEqual([150000, 42000]);
  });

  it("updateLot hàng lẻ sang date đang có ở lốc → không trùng (khác loại)", async () => {
    const { post } = setup();
    await post({ action: "add", ...P, lots: [{ hsd: "2027-06-15", qty: 2 }] });
    const id = (await post({ action: "add", ...P, le: true, lots: [{ hsd: "2027-03-15", qty: 3 }] })).results[0].id;
    const r = await post({ action: "updateLot", id, expect: { barcode: P.barcode, hsd: "2027-03-15", qty: 3 }, hsd: "2027-06-15" });
    expect(r.status).toBe("updated");
  });

  it("mở lốc: trừ lốc, cộng lẻ cùng date (tạo dòng lẻ mới, giá lẻ nhập lúc mở)", async () => {
    const { get, post, rows } = setup();
    const id = (await post({ action: "add", ...P, lots: [{ hsd: "2027-03-15", qty: 3 }] })).results[0].id;
    const r = await post({ action: "openPack", id, expect: { barcode: P.barcode, hsd: "2027-03-15", qty: 3 }, perPack: 4, priceLe: "40.000" });
    expect([r.status, r.newQty, r.leQty, r.created]).toEqual(["opened", 2, 4, true]);
    expect(rows().map((x) => [x.hsd, x.qty, x.price, x.le])).toEqual([["2027-03-15", 2, 140000, 0], ["2027-03-15", 4, 40000, 1]]);
    expect((await get({ action: "lookup", barcode: P.barcode })).lots.find((l: Json) => l.le).id).toBe(r.leId);
  });

  it("mở lốc lần nữa / nhiều lốc: cộng vào dòng lẻ cùng date, giữ giá lẻ", async () => {
    const { post, rows } = setup();
    const id = (await post({ action: "add", ...P, lots: [{ hsd: "2027-03-15", qty: 5 }] })).results[0].id;
    await post({ action: "add", ...P, le: true, price: 40000, lots: [{ hsd: "2027-03-15", qty: 1 }] });
    const r1 = await post({ action: "openPack", id, expect: { barcode: P.barcode, hsd: "2027-03-15", qty: 5 }, perPack: 4 });
    expect([r1.newQty, r1.leQty, r1.created]).toEqual([4, 5, false]);
    const r2 = await post({ action: "openPack", id, expect: { barcode: P.barcode, hsd: "2027-03-15", qty: 4 }, perPack: 6, count: 2 });
    expect([r2.newQty, r2.leQty]).toEqual([2, 17]);
    expect(rows().map((x) => [x.qty, x.price])).toEqual([[2, 140000], [17, 40000]]);
  });

  it("mở lốc: thiếu lốc / số hộp sai / dòng lẻ / dữ liệu đã đổi → không ghi gì", async () => {
    const { post, rows } = setup();
    const id = (await post({ action: "add", ...P, lots: [{ hsd: "2027-03-15", qty: 1 }] })).results[0].id;
    const leId = (await post({ action: "add", ...P, le: true, lots: [{ hsd: "2027-03-15", qty: 1 }] })).results[0].id;
    const expectRow = { barcode: P.barcode, hsd: "2027-03-15", qty: 1 };
    const before = JSON.stringify(rows());
    expect((await post({ action: "openPack", id, expect: expectRow, perPack: 4, count: 2 })).ok).toBe(false);
    for (const perPack of [0, -1, 2.5, "abc", 1001, undefined])
      expect((await post({ action: "openPack", id, expect: expectRow, perPack })).ok).toBe(false);
    expect((await post({ action: "openPack", id: leId, expect: expectRow, perPack: 4 })).ok).toBe(false);
    expect((await post({ action: "openPack", id, expect: { ...expectRow, qty: 5 }, perPack: 4 })).status).toBe("conflict");
    expect(JSON.stringify(rows())).toBe(before);
  });

  it("dữ liệu sai → lỗi rõ ràng", async () => {
    const { post } = setup();
    expect((await post({ action: "add", ...P, name: "", lots: [{ hsd: "2027-01-01", qty: 1 }] })).ok).toBe(false);
    expect((await post({ action: "add", ...P, lots: [] })).ok).toBe(false);
    expect((await post({ action: "add", ...P, lots: [{ hsd: "31/02/2027", qty: 1 }] })).ok).toBe(false);
    expect((await post({ action: "add", ...P, lots: [{ hsd: "2027-01-01", qty: 0 }] })).ok).toBe(false);
    expect((await post({ action: "nope" })).ok).toBe(false);
  });

  it("lệnh ghi khác chen vào giữa lúc đọc và lúc ghi → đọc lại, không ghi đè mất dữ liệu", async () => {
    const { post, rows, db, database } = setup();
    const id = (await post({ action: "add", ...P, lots: [{ hsd: "2027-03-15", qty: 3 }] })).results[0].id;
    db.beforeNextBatch = () => {
      database.prepare("UPDATE stock_lots SET qty = 10 WHERE id = ?").run(id);
      database.prepare("UPDATE stock_meta SET version = version + 1").run();
    };
    const r = await post({ action: "adjust", id, expect: { barcode: P.barcode, hsd: "2027-03-15", qty: 3 }, delta: -1 });
    expect(r).toMatchObject({ ok: true, status: "conflict", current: { qty: 10 } });
    expect(rows()[0]!.qty).toBe(10);
    db.beforeNextBatch = () => {
      database.prepare("UPDATE stock_meta SET version = version + 1").run();
    };
    const merged = await post({ action: "add", ...P, lots: [{ hsd: "2027-03-15", qty: 2 }], confirmMerge: true });
    expect(merged.results[0]).toMatchObject({ status: "merged", newQty: 12 });
    expect(rows().map((x) => x.qty)).toEqual([12]);
  });
});

// ---------------------------------------------------------------- Ghép với phân loại web

function seedVariant(
  database: DatabaseSync,
  { id = "v1", stock = 0, reserved = 0, price = 150000, track = 1 } = {},
) {
  const now = new Date().toISOString();
  database
    .prepare(
      `INSERT INTO products (id, name, slug, status, featured, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, 'AVAILABLE', 0, 1, ?, ?)`,
    )
    .run(`p-${id}`, `Sản phẩm ${id}`, `san-pham-${id}`, now, now);
  database
    .prepare(
      `INSERT INTO product_variants (id, product_id, name, sku, price_vnd, availability, track_inventory,
         stock_on_hand, reserved_quantity, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'AVAILABLE', ?, ?, ?, 0, ?, ?)`,
    )
    .run(id, `p-${id}`, `Phân loại ${id}`, `SKU-${id}`, price, track, stock, reserved, now, now);
}

function linkUnit(database: DatabaseSync, unitKey: string, variantId: string) {
  database
    .prepare("INSERT INTO stock_links (unit_key, variant_id, created_at) VALUES (?, ?, ?)")
    .run(unitKey, variantId, new Date().toISOString());
}

function variant(database: DatabaseSync, id = "v1") {
  return database
    .prepare("SELECT stock_on_hand AS stock, reserved_quantity AS reserved, price_vnd AS price, track_inventory AS track, availability FROM product_variants WHERE id = ?")
    .get(id) as { stock: number; reserved: number; price: number; track: number; availability: string };
}

function dayOffset(days: number) {
  const d = new Date(Date.now() + 7 * 3600_000 + days * 86400_000);
  return d.toISOString().slice(0, 10);
}

describe("App kho ↔ phân loại web đã ghép", () => {
  it("tồn kho web = tổng date còn hạn; giá đọc và ghi theo phân loại web; có lịch sử kho", async () => {
    const { database, get, post } = setup();
    seedVariant(database, { stock: 0, price: 150000, track: 0 });
    linkUnit(database, `b:${P.barcode}`, "v1");
    await post({ action: "add", ...P, price: 0, lots: [{ hsd: dayOffset(30), qty: 3 }, { hsd: dayOffset(-2), qty: 4 }] });
    expect(variant(database)).toMatchObject({ stock: 3, price: 150000, track: 1 });
    const l = await get({ action: "lookup", barcode: P.barcode });
    expect(l.product.price).toBe(150000);
    expect((await get({ action: "snapshot" })).rows.map((r: unknown[]) => r[5])).toEqual([150000, 150000]);

    await post({ action: "updateProduct", barcode: P.barcode, name: P.name, price: 160000 });
    expect(variant(database).price).toBe(160000);
    database.prepare("UPDATE product_variants SET price_vnd = 155000 WHERE id = 'v1'").run();
    expect((await get({ action: "lookup", barcode: P.barcode })).product.price).toBe(155000);

    const movements = database
      .prepare("SELECT movement_type AS type, quantity_delta AS delta, stock_before AS before, stock_after AS after, variant_name_snapshot AS name FROM inventory_movements WHERE variant_id = 'v1'")
      .all();
    expect(movements).toEqual([{ type: "RESTOCK", delta: 3, before: 0, after: 3, name: "Phân loại v1" }]);
  });

  it("hàng lẻ không ghép thì không ảnh hưởng tồn kho web của hàng lốc", async () => {
    const { database, post } = setup();
    seedVariant(database, { stock: 0 });
    linkUnit(database, `b:${P.barcode}`, "v1");
    await post({ action: "add", ...P, lots: [{ hsd: dayOffset(30), qty: 2 }] });
    await post({ action: "add", ...P, le: true, price: 40000, lots: [{ hsd: dayOffset(30), qty: 9 }] });
    expect(variant(database).stock).toBe(2);
  });

  it("không cho trừ xuống dưới số đang giữ cho khách online", async () => {
    const { database, post, rows } = setup();
    seedVariant(database, { stock: 0 });
    linkUnit(database, `b:${P.barcode}`, "v1");
    const id = (await post({ action: "add", ...P, lots: [{ hsd: dayOffset(30), qty: 3 }] })).results[0].id;
    database.prepare("UPDATE product_variants SET reserved_quantity = 2 WHERE id = 'v1'").run();
    const r = await post({ action: "adjust", id, expect: { barcode: P.barcode, hsd: dayOffset(30), qty: 3 }, delta: -2 });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("đang giữ 2");
    expect(rows()[0]!.qty).toBe(3);
    expect((await post({ action: "adjust", id, expect: { barcode: P.barcode, hsd: dayOffset(30), qty: 3 }, delta: -1 })).newQty).toBe(2);
  });

  it("đổi tên sản phẩm không mã → giữ liên kết với phân loại web", async () => {
    const { database, post } = setup();
    seedVariant(database, { stock: 0 });
    await post({ action: "add", barcode: "", name: "Bánh gạo", price: 1, lots: [{ hsd: dayOffset(10), qty: 2 }] });
    linkUnit(database, "n:bánh gạo", "v1");
    await post({ action: "updateProduct", barcode: "", oldName: "Bánh gạo", name: "Bánh gạo táo" });
    expect(database.prepare("SELECT unit_key AS k FROM stock_links").get()).toEqual({ k: "n:bánh gạo táo" });
    await post({ action: "add", barcode: "", name: "bánh gạo táo", lots: [{ hsd: dayOffset(20), qty: 5 }] });
    expect(variant(database).stock).toBe(7);
  });

  it("người bán xác nhận đơn online → trừ date còn hạn gần hết hạn trước", async () => {
    const { database, post, rows, env } = setup();
    seedVariant(database, { stock: 0 });
    linkUnit(database, `b:${P.barcode}`, "v1");
    await post({
      action: "add",
      ...P,
      lots: [{ hsd: dayOffset(90), qty: 5 }, { hsd: dayOffset(-1), qty: 4 }, { hsd: dayOffset(10), qty: 2 }],
    });
    expect(variant(database).stock).toBe(7);
    const now = new Date();
    database
      .prepare(
        `INSERT INTO cart_requests (id, public_code, submission_token, item_line_count, total_quantity, subtotal_vnd,
           contact_channel, checkout_state, reservation_started_at, reservation_expires_at, reservation_duration_minutes,
           created_at, updated_at)
         VALUES ('cart-1', 'GH-TEST-1', 'token-1', 1, 3, 450000, 'SHARE', 'WAITING_SELLER_CONFIRM', ?, ?, 15, ?, ?)`,
      )
      .run(now.toISOString(), new Date(now.getTime() + 15 * 60_000).toISOString(), now.toISOString(), now.toISOString());
    database
      .prepare(
        `INSERT INTO inventory_reservations (id, cart_request_id, variant_id, variant_name_snapshot, quantity, source_type, status, expires_at, created_at)
         VALUES ('res-1', 'cart-1', 'v1', 'Phân loại v1', 3, 'CART_ITEM', 'ACTIVE', ?, ?)`,
      )
      .run(new Date(now.getTime() + 15 * 60_000).toISOString(), now.toISOString());
    expect(variant(database)).toMatchObject({ stock: 7, reserved: 3 });

    const response = await confirmInventoryOrder("cart-1", env);
    expect(response.status).toBe(200);
    expect(variant(database)).toMatchObject({ stock: 4, reserved: 0 });
    expect(rows().map((r) => [r.hsd, r.qty])).toEqual([
      [dayOffset(90), 4],
      [dayOffset(-1), 4],
      [dayOffset(10), 0],
    ]);
  });

  it("cron: date vừa hết hạn → tồn kho web giảm, không xuống dưới số đang giữ", async () => {
    const { database, post, env } = setup();
    seedVariant(database, { stock: 0 });
    linkUnit(database, `b:${P.barcode}`, "v1");
    await post({ action: "add", ...P, lots: [{ hsd: dayOffset(0), qty: 3 }, { hsd: dayOffset(5), qty: 2 }] });
    expect(variant(database).stock).toBe(5);
    await syncLinkedStock(env);
    expect(variant(database).stock).toBe(5);
    await syncLinkedStock(env, new Date(Date.now() + 86400_000));
    expect(variant(database).stock).toBe(2);
    const last = database
      .prepare("SELECT quantity_delta AS delta, note FROM inventory_movements WHERE variant_id = 'v1' ORDER BY rowid DESC LIMIT 1")
      .get() as { delta: number; note: string };
    expect(last.delta).toBe(-3);
    expect(last.note).toContain("Đồng bộ kho app");

    database.prepare("UPDATE product_variants SET reserved_quantity = 2 WHERE id = 'v1'").run();
    await syncLinkedStock(env, new Date(Date.now() + 10 * 86400_000));
    expect(variant(database).stock).toBe(2);
  });

  it("admin: phân loại đã ghép hiện cờ chỉ đọc và không sửa tay được tồn kho", async () => {
    const { env, database, post } = setup();
    const created = (await (
      await api(env, "/api/admin/products", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Bánh Ella",
          slug: "banh-ella",
          status: "AVAILABLE",
          variants: [{ name: "Dâu chuối", sku: "ELLA-1", priceVnd: 140000, availability: "AVAILABLE", trackInventory: true, stockOnHand: 0 }],
        }),
      })
    ).json()) as { id: string; product: { variants: Array<{ id: string }> } };
    const variantId = created.product.variants[0]!.id;
    linkUnit(database, `b:${P.barcode}`, variantId);
    await post({ action: "add", ...P, lots: [{ hsd: dayOffset(30), qty: 6 }] });
    expect(variant(database, variantId).stock).toBe(6);

    const read = (await (await api(env, `/api/admin/products/${created.id}`)).json()) as {
      data: { variants: Array<{ stockManagedByApp?: boolean; stockOnHand: number }> };
    };
    expect(read.data.variants[0]).toMatchObject({ stockManagedByApp: true, stockOnHand: 6 });

    const updated = await api(env, `/api/admin/products/${created.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Bánh Ella",
        slug: "banh-ella",
        status: "AVAILABLE",
        variants: [{ id: variantId, name: "Dâu chuối", sku: "ELLA-1", priceVnd: 145000, availability: "AVAILABLE", trackInventory: false, stockOnHand: 99 }],
      }),
    });
    expect(updated.status).toBe(200);
    expect(variant(database, variantId)).toMatchObject({ stock: 6, track: 1, price: 145000 });
  });

  it("xoá phân loại trên web → bỏ liên kết, dữ liệu kho app vẫn giữ", async () => {
    const { database, post, rows } = setup();
    seedVariant(database, { stock: 0 });
    linkUnit(database, `b:${P.barcode}`, "v1");
    await post({ action: "add", ...P, lots: [{ hsd: dayOffset(30), qty: 6 }] });
    database.prepare("DELETE FROM products WHERE id = 'p-v1'").run();
    expect(database.prepare("SELECT COUNT(*) AS n FROM stock_links").get()).toEqual({ n: 0 });
    expect(rows()).toHaveLength(1);
    expect((await post({ action: "add", ...P, lots: [{ hsd: dayOffset(40), qty: 1 }] })).ok).toBe(true);
  });

  it("tồn kho về 0 tự chuyển OUT_OF_STOCK, nhập lại tự chuyển AVAILABLE, và giữ nguyên HIDDEN", async () => {
    const { env, database, post, rows } = setup();
    seedVariant(database, { id: "v-sync", stock: 0, track: 1 });
    linkUnit(database, `b:${P.barcode}`, "v-sync");
    await post({ action: "add", ...P, lots: [{ hsd: dayOffset(30), qty: 2 }] });
    expect(variant(database, "v-sync")).toMatchObject({ stock: 2, availability: "AVAILABLE" });

    const lot = rows()[0]!;
    await post({ action: "adjust", id: lot.id, delta: -2, expect: { barcode: lot.barcode, hsd: lot.hsd, qty: 2 } });
    expect(variant(database, "v-sync")).toMatchObject({ stock: 0, availability: "OUT_OF_STOCK" });

    await post({ action: "adjust", id: lot.id, delta: 3, expect: { barcode: lot.barcode, hsd: lot.hsd, qty: 0 } });
    expect(variant(database, "v-sync")).toMatchObject({ stock: 3, availability: "AVAILABLE" });

    database.prepare("UPDATE product_variants SET availability = 'HIDDEN' WHERE id = 'v-sync'").run();
    await post({ action: "adjust", id: lot.id, delta: -3, expect: { barcode: lot.barcode, hsd: lot.hsd, qty: 3 } });
    expect(variant(database, "v-sync")).toMatchObject({ stock: 0, availability: "HIDDEN" });

    // Giả lập dòng lệch cũ: stock_on_hand = 0 nhưng availability vẫn AVAILABLE → cron tự sửa về OUT_OF_STOCK.
    database.prepare("UPDATE product_variants SET availability = 'AVAILABLE', stock_on_hand = 0 WHERE id = 'v-sync'").run();
    const res = await syncLinkedStock(env, new Date());
    expect(res.updated).toBeGreaterThan(0);
    expect(variant(database, "v-sync").availability).toBe("OUT_OF_STOCK");
  });
});
