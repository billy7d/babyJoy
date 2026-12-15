/**
 * Kho của app quét mã (Flutter "Kho ăn dặm") — thay Google Apps Script + sheet "TonKho".
 *
 * Giữ nguyên cách gọi và kết quả của apps_script/Code.gs để app chỉ phải đổi địa chỉ gọi:
 *   GET  /api/stock?action=ping|lookup|snapshot
 *   POST /api/stock  {action: add|adjust|updateLot|deleteLot|updateProduct|openPack, ...}
 * Mọi request phải có header `x-stock-key` trùng secret STOCK_API_KEY.
 *
 * Mỗi dòng `stock_lots` = một date của một sản phẩm (như một dòng sheet). Sản phẩm nhận diện theo mã vạch
 * (UPC-A 12 số = EAN-13 có số 0 đầu), không có mã thì theo tên; lốc và lẻ là hai nhóm date / giá riêng.
 * Sản phẩm (theo loại) đã ghép với phân loại web (`stock_links`): giá đọc từ phân loại web, sửa giá trên app
 * thì đổi giá web; tồn kho phân loại web = tổng số lượng các date còn hạn (kể cả date trống).
 */
export const STOCK_MAX_PRICE = 10_000_000;
const MAX_PER_PACK = 1000;
const WRITE_ATTEMPTS = 4;
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

export class StockInputError extends Error {}
class StockVersionConflict extends Error {}

type StockRow = {
  id: string;
  barcode: string;
  name: string;
  hsd: string;
  qty: number;
  price: number;
  le: boolean;
  unitKey: string;
  sort: number;
  state: "same" | "new" | "changed" | "deleted";
};

type StockLink = {
  unitKey: string;
  variantId: string;
  stock: number;
  reserved: number;
  price: number;
  availability: string;
  renamedFrom?: string;
  newPrice?: number;
};

type Body = Record<string, unknown>;
type Expect = { barcode?: unknown; hsd?: unknown; qty?: unknown };

// ---------------------------------------------------------------- Tiện ích (giống Code.gs)

/** So sánh không phân biệt hoa thường, bỏ khoảng trắng thừa. */
export function normStockText(s: unknown) {
  return String(s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

/** Mã vạch: bỏ khoảng trắng; UPC-A 12 số = EAN-13 có số 0 đầu. */
export function normBarcode(s: unknown) {
  const b = String(s ?? "").replace(/\s+/g, "");
  return /^\d{12}$/.test(b) ? `0${b}` : b;
}

/** Khoá sản phẩm: mã vạch nếu có, không thì tên. */
export function productKey(barcode: unknown, name: unknown) {
  const b = normBarcode(barcode);
  return b ? `b:${b}` : `n:${normStockText(name)}`;
}

/** Khoá theo loại: hàng lẻ và hàng lốc của cùng sản phẩm là hai nhóm date / giá riêng. */
export function stockUnitKey(barcode: unknown, name: unknown, le: boolean) {
  return productKey(barcode, name) + (le ? "|le" : "");
}

/** Ngày hôm nay theo giờ Việt Nam, 'yyyy-MM-dd'. */
export function vnToday(now: Date) {
  return new Date(now.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
}

/** Date còn bán được trên web: chưa qua ngày hết hạn, hoặc chưa ghi date. */
export function isSellableHsd(hsd: string, today: string) {
  return hsd === "" || hsd >= today;
}

function toQty(v: unknown, allowZero: boolean) {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  if (!Number.isFinite(n) || Math.floor(n) !== n || n < 0 || (n === 0 && !allowZero))
    throw new StockInputError("Số lượng không hợp lệ");
  return n;
}

function isValidPrice(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= STOCK_MAX_PRICE && Math.floor(n) === n;
}

/** "140.000" | "140,000" | "140 000 ₫" | "140000đ" → 140000; có chữ khác → NaN. */
function priceText(s: unknown) {
  const t = String(s ?? "").trim().replace(/\s*(₫|đ|vnd|vnđ)$/i, "");
  if (!/^\d{1,3}([.,\s]?\d{3})*$/.test(t)) return NaN;
  return Number(t.replace(/[.,\s]/g, ""));
}

/** Giá app gửi lên: số nguyên 0..STOCK_MAX_PRICE, hoặc chữ "140.000". Sai → báo lỗi, không ghi. */
function toPrice(v: unknown) {
  if (v == null || v === "") return 0;
  const n = typeof v === "number" ? v : priceText(v);
  if (!isValidPrice(n)) throw new StockInputError(`Giá bán không hợp lệ: ${String(v)}`);
  return n;
}

function pad2(n: number) {
  return (n < 10 ? "0" : "") + n;
}

function lastDay(y: number, m: number) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** 'yyyy-MM-dd' | 'dd/MM/yyyy' | 'dd.MM.yyyy' | 'dd-MM-yyyy' | 'MM/yyyy' (→ ngày cuối tháng) → 'yyyy-MM-dd' hoặc null. */
export function parseStockDate(input: unknown) {
  const s = String(input ?? "").trim();
  let m: RegExpMatchArray | null;
  let y: number;
  let mo: number;
  let d: number;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) {
    y = +m[1]!;
    mo = +m[2]!;
    d = +m[3]!;
  } else if ((m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/))) {
    d = +m[1]!;
    mo = +m[2]!;
    y = +m[3]!;
    if (y < 100) y += 2000;
  } else if ((m = s.match(/^(\d{1,2})[/.-](\d{4})$/))) {
    mo = +m[1]!;
    y = +m[2]!;
    d = lastDay(y, mo);
  } else return null;
  if (mo < 1 || mo > 12 || d < 1 || d > lastDay(y, mo)) return null;
  return `${y}-${pad2(mo)}-${pad2(d)}`;
}

function byHsd(a: StockRow, b: StockRow) {
  return (a.hsd || "9999").localeCompare(b.hsd || "9999");
}

function lotOf(row: StockRow) {
  return { id: row.id, hsd: row.hsd, qty: row.qty, le: row.le };
}

function newShortId(taken: Set<string>) {
  for (;;) {
    const id = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
    if (!taken.has(id)) return id;
  }
}

function safeEqual(a: string, b: string) {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/** Ghi lịch sử kho của phân loại web (cùng bảng admin / đơn online dùng). Bỏ qua nếu số tồn đã khác `before`. */
function movementStatement(env: Env, variantId: string, before: number, after: number, note: string, nowIso: string) {
  return env.DB.prepare(
    `INSERT INTO inventory_movements (
       id, variant_id, variant_name_snapshot, sku_snapshot,
       movement_type, quantity_delta, stock_before, stock_after, note, created_at
     )
     SELECT ?, v.id, v.name, v.sku, ?, ?, ?, ?, ?, ?
     FROM product_variants v WHERE v.id = ?`,
  ).bind(
    crypto.randomUUID(),
    after > before ? "RESTOCK" : "MANUAL_ADJUSTMENT",
    after - before,
    before,
    after,
    note,
    nowIso,
    variantId,
  );
}

export async function hasStockSchema(env: Env) {
  const row = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'stock_lots'",
  ).first<{ name: string }>();
  return Boolean(row);
}

// ---------------------------------------------------------------- Trạng thái kho trong một lệnh

class StockState {
  readonly rows: StockRow[];
  readonly links = new Map<string, StockLink>();
  private nextSort: number;
  private readonly taken: Set<string>;
  dirty = false;

  constructor(
    readonly version: number,
    rows: StockRow[],
    links: StockLink[],
    readonly today: string,
  ) {
    this.rows = rows;
    this.taken = new Set(rows.map((r) => r.id));
    this.nextSort = rows.reduce((m, r) => Math.max(m, r.sort), 0) + 1;
    for (const link of links) {
      this.links.set(link.unitKey, link);
    }
  }

  live() {
    return this.rows.filter((r) => r.state !== "deleted");
  }

  sellable(unitKey: string) {
    return this.live()
      .filter((r) => r.unitKey === unitKey && isSellableHsd(r.hsd, this.today))
      .reduce((sum, r) => sum + r.qty, 0);
  }

  /** Giá đang lưu của một loại: phân loại web nếu đã ghép, không thì giá khác 0 đầu tiên của các dòng. */
  storedPrice(rows: StockRow[], unitKey: string, le: boolean) {
    const link = this.links.get(unitKey);
    if (link) return link.newPrice ?? link.price;
    const hit = rows.find((r) => r.le === le && r.price);
    return hit ? hit.price : 0;
  }

  /** Giá hiển thị của một dòng (phân loại web nếu đã ghép). */
  priceOfRow(row: StockRow) {
    const link = this.links.get(row.unitKey);
    return link ? (link.newPrice ?? link.price) : row.price;
  }

  /** Tên, giá lốc và giá lẻ của sản phẩm. */
  productOf(rows: StockRow[]) {
    let name = "";
    let price = 0;
    let priceLe = 0;
    for (const r of rows) {
      if (!name && r.name) name = r.name;
      const p = this.priceOfRow(r);
      if (r.le) {
        if (!priceLe && p) priceLe = p;
      } else if (!price && p) price = p;
    }
    return { barcode: rows[0]!.barcode, name, price, priceLe };
  }

  change(row: StockRow, patch: Partial<Pick<StockRow, "name" | "hsd" | "qty" | "price" | "unitKey">>) {
    Object.assign(row, patch);
    if (row.state === "same") row.state = "changed";
    this.dirty = true;
  }

  remove(row: StockRow) {
    row.state = "deleted";
    this.dirty = true;
  }

  append(row: Omit<StockRow, "id" | "sort" | "state" | "unitKey">) {
    const id = newShortId(this.taken);
    this.taken.add(id);
    const created: StockRow = {
      ...row,
      id,
      unitKey: stockUnitKey(row.barcode, row.name, row.le),
      sort: this.nextSort++,
      state: "new",
    };
    this.rows.push(created);
    this.dirty = true;
    return created;
  }

  setPrice(unitKey: string, price: number) {
    const link = this.links.get(unitKey);
    if (link && (link.newPrice ?? link.price) !== price) {
      link.newPrice = price;
      this.dirty = true;
    }
  }

  renameUnit(from: string, to: string) {
    if (from === to) return;
    const link = this.links.get(from);
    if (!link) return;
    if (this.links.has(to))
      throw new StockInputError("Đã có sản phẩm khác mang tên này trên web — hãy chọn tên khác");
    this.links.delete(from);
    link.renamedFrom ??= from;
    link.unitKey = to;
    this.links.set(to, link);
    this.dirty = true;
  }

  findChecked(b: Body): { row: StockRow } | { response: Record<string, unknown> } {
    const id = String(b.id ?? "").trim();
    if (!id) throw new StockInputError("Thiếu id");
    if (!b.expect || typeof b.expect !== "object") throw new StockInputError("Thiếu expect");
    const row = this.live().find((r) => r.id === id);
    if (!row) return { response: { ok: true, status: "notFound" } };
    const e = b.expect as Expect;
    const same =
      String(e.barcode ?? "").trim() === row.barcode &&
      String(e.hsd ?? "") === row.hsd &&
      Number(e.qty) === row.qty;
    if (!same)
      return {
        response: { ok: true, status: "conflict", current: { id: row.id, hsd: row.hsd, qty: row.qty } },
      };
    return { row };
  }

  statements(env: Env, nowIso: string) {
    const db = env.DB;
    const out: D1PreparedStatement[] = [
      db
        .prepare(
          "INSERT INTO stock_write_guard (x) SELECT 0 WHERE (SELECT version FROM stock_meta WHERE id = 1) != ?",
        )
        .bind(this.version),
      db.prepare("UPDATE stock_meta SET version = version + 1 WHERE id = 1"),
    ];
    for (const r of this.rows) {
      if (r.state === "new")
        out.push(
          db
            .prepare(
              `INSERT INTO stock_lots (id, barcode, name, hsd, qty, price_vnd, le, unit_key, sort_order, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .bind(r.id, r.barcode, r.name, r.hsd, r.qty, r.price, r.le ? 1 : 0, r.unitKey, r.sort, nowIso, nowIso),
        );
      else if (r.state === "changed")
        out.push(
          db
            .prepare(
              "UPDATE stock_lots SET name = ?, hsd = ?, qty = ?, price_vnd = ?, unit_key = ?, updated_at = ? WHERE id = ?",
            )
            .bind(r.name, r.hsd, r.qty, r.price, r.unitKey, nowIso, r.id),
        );
      else if (r.state === "deleted") out.push(db.prepare("DELETE FROM stock_lots WHERE id = ?").bind(r.id));
    }
    for (const link of this.links.values()) {
      if (link.renamedFrom)
        out.push(
          db.prepare("UPDATE stock_links SET unit_key = ? WHERE unit_key = ?").bind(link.unitKey, link.renamedFrom),
        );
      if (link.newPrice !== undefined && link.newPrice !== link.price)
        out.push(
          db
            .prepare("UPDATE product_variants SET price_vnd = ?, updated_at = ? WHERE id = ?")
            .bind(link.newPrice, nowIso, link.variantId),
        );
      // Tồn kho web luôn = tổng date còn hạn trên app (version guard bảo đảm số date đọc được là mới nhất).
      const after = this.sellable(link.unitKey);
      const nextAvailability =
        link.availability === "HIDDEN"
          ? "HIDDEN"
          : after > 0
            ? "AVAILABLE"
            : "OUT_OF_STOCK";
      if (after === link.stock && nextAvailability === link.availability) continue;
      if (after < link.reserved)
        throw new StockInputError(
          `Không đủ hàng: đang giữ ${link.reserved} cho khách đặt online. Xác nhận hoặc huỷ đơn đó trên web trước.`,
        );
      out.push(
        db
          .prepare(
            `UPDATE product_variants
             SET stock_on_hand = ?,
                 track_inventory = 1,
                 availability = CASE
                   WHEN availability = 'HIDDEN' THEN 'HIDDEN'
                   WHEN ? > 0 THEN 'AVAILABLE'
                   ELSE 'OUT_OF_STOCK'
                 END,
                 updated_at = ?
             WHERE id = ?`,
          )
          .bind(after, after, nowIso, link.variantId),
      );
      if (after !== link.stock)
        out.push(
          movementStatement(env, link.variantId, link.stock, after, "Cập nhật từ app kho.", nowIso),
        );
    }
    return out;
  }
}

async function loadState(env: Env, now: Date) {
  // Đọc version TRƯỚC: nếu có lệnh ghi xen giữa, version cũ sẽ làm batch bị huỷ và đọc lại.
  const meta = await env.DB.prepare("SELECT version FROM stock_meta WHERE id = 1").first<{ version: number }>();
  if (!meta) throw new StockInputError("Kho chưa được cài đặt trên cơ sở dữ liệu");
  const rows = await env.DB.prepare(
    `SELECT id, barcode, name, hsd, qty, price_vnd AS price, le, unit_key AS unitKey, sort_order AS sort
     FROM stock_lots ORDER BY sort_order, created_at, id`,
  ).all<{
    id: string;
    barcode: string;
    name: string;
    hsd: string;
    qty: number;
    price: number;
    le: number;
    unitKey: string;
    sort: number;
  }>();
  const links = await env.DB.prepare(
    `SELECT k.unit_key AS unitKey, k.variant_id AS variantId, v.stock_on_hand AS stock,
       v.reserved_quantity AS reserved, v.price_vnd AS price, v.availability AS availability
     FROM stock_links k JOIN product_variants v ON v.id = k.variant_id`,
  ).all<{
    unitKey: string;
    variantId: string;
    stock: number;
    reserved: number;
    price: number;
    availability: string;
  }>();
  return new StockState(
    Number(meta.version),
    rows.results.map((r) => ({
      id: r.id,
      barcode: r.barcode,
      name: r.name,
      hsd: r.hsd,
      qty: Number(r.qty),
      price: Number(r.price),
      le: Number(r.le) === 1,
      unitKey: r.unitKey,
      sort: Number(r.sort),
      state: "same" as const,
    })),
    links.results.map((l) => ({
      unitKey: l.unitKey,
      variantId: l.variantId,
      stock: Number(l.stock),
      reserved: Number(l.reserved),
      price: Number(l.price),
      availability: l.availability,
    })),
    vnToday(now),
  );
}

function isVersionConflict(caught: unknown) {
  return caught instanceof Error && caught.message.includes("stock_version_conflict");
}

function isInventoryConflict(caught: unknown) {
  return caught instanceof Error && caught.message.includes("INVENTORY_CONFLICT");
}

async function runRead<T>(env: Env, fn: (state: StockState) => T) {
  return fn(await loadState(env, new Date()));
}

async function runWrite(env: Env, fn: (state: StockState) => Record<string, unknown>) {
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
    const now = new Date();
    const state = await loadState(env, now);
    const result = fn(state);
    if (!state.dirty) return result;
    const statements = state.statements(env, now.toISOString());
    try {
      await env.DB.batch(statements);
      return result;
    } catch (caught) {
      if (isVersionConflict(caught)) continue;
      if (isInventoryConflict(caught))
        throw new StockInputError("Không đủ hàng: một phần đang giữ cho khách đặt online. Hãy tải lại rồi thử lại.");
      throw caught;
    }
  }
  throw new StockInputError("Kho đang bận, hãy thử lại");
}

// ---------------------------------------------------------------- Đọc

function lookup(state: StockState, rawBarcode: unknown) {
  const barcode = normBarcode(rawBarcode);
  if (!barcode) throw new StockInputError("Thiếu mã vạch");
  const rows = state.live().filter((r) => normBarcode(r.barcode) === barcode);
  if (!rows.length) return { ok: true, found: false };
  return { ok: true, found: true, product: state.productOf(rows), lots: rows.slice().sort(byHsd).map(lotOf) };
}

function snapshot(state: StockState) {
  return {
    ok: true,
    serverTime: new Date().toISOString(),
    rows: state.live().map((r) => [r.id, r.barcode, r.name, r.hsd, r.qty, state.priceOfRow(r), r.le ? 1 : 0]),
  };
}

// ---------------------------------------------------------------- Ghi

/**
 * {barcode?, name, price, le?, lots: [{hsd, qty}], confirmMerge}
 * Date đã có (cùng loại) → chưa xác nhận thì 'duplicate' (không ghi), xác nhận thì cộng dồn.
 * Tên khác → cập nhật mọi dòng của sản phẩm; giá khác → mọi date cùng loại. Giá trống / 0 → giữ giá đang lưu.
 */
function add(state: StockState, b: Body) {
  const barcode = String(b.barcode ?? "").trim();
  const name = String(b.name ?? "").trim();
  if (!name) throw new StockInputError("Thiếu tên sản phẩm");
  const newPrice = toPrice(b.price);
  const lots = (Array.isArray(b.lots) ? b.lots : []).map((l: { hsd?: unknown; qty?: unknown }) => {
    const hsd = parseStockDate(l?.hsd);
    if (!hsd) throw new StockInputError(`Date không hợp lệ: ${String(l?.hsd ?? "")}`);
    return { hsd, qty: toQty(l?.qty, false) };
  });
  if (!lots.length) throw new StockInputError("Chưa có date nào");

  const le = Boolean(b.le);
  const key = productKey(barcode, name);
  const unit = stockUnitKey(barcode, name, le);
  const all = state.live().filter((r) => productKey(r.barcode, r.name) === key);
  const same = all.filter((r) => r.le === le);
  const price = newPrice || state.storedPrice(all, unit, le);

  for (const r of all) if (r.name !== name) state.change(r, { name });
  for (const r of same) if (r.price !== price) state.change(r, { price });
  if (newPrice) state.setPrice(unit, price);

  const results: Record<string, unknown>[] = [];
  for (const l of lots) {
    const dup = same.find((r) => r.hsd === l.hsd);
    if (dup) {
      if (!b.confirmMerge) {
        results.push({ hsd: l.hsd, status: "duplicate", currentQty: dup.qty, id: dup.id });
        continue;
      }
      state.change(dup, { qty: dup.qty + l.qty });
      results.push({ hsd: l.hsd, status: "merged", newQty: dup.qty, id: dup.id });
      continue;
    }
    const row = state.append({ barcode, name, hsd: l.hsd, qty: l.qty, price, le });
    same.push(row);
    results.push({ hsd: l.hsd, status: "created", id: row.id, newQty: l.qty });
  }
  return { ok: true, results };
}

function adjust(state: StockState, b: Body) {
  const f = state.findChecked(b);
  if ("response" in f) return f.response;
  const delta = Number(b.delta);
  if (!Number.isFinite(delta) || Math.floor(delta) !== delta) throw new StockInputError("delta không hợp lệ");
  const newQty = f.row.qty + delta;
  if (newQty < 0) throw new StockInputError("Số lượng không được âm");
  state.change(f.row, { qty: newQty });
  return { ok: true, status: "updated", newQty };
}

function updateLot(state: StockState, b: Body) {
  const f = state.findChecked(b);
  if ("response" in f) return f.response;
  const row = f.row;
  const hsd = b.hsd != null && b.hsd !== "" ? parseStockDate(b.hsd) : row.hsd;
  if (!hsd) throw new StockInputError("Date không hợp lệ");
  const qty = b.qty != null && b.qty !== "" ? toQty(b.qty, true) : row.qty;

  if (hsd !== row.hsd) {
    const other = state.live().find((r) => r.id !== row.id && r.hsd === hsd && r.unitKey === row.unitKey);
    if (other) {
      if (!b.confirmMerge)
        return { ok: true, status: "duplicate", currentQty: other.qty, id: other.id, hsd: other.hsd };
      const newQty = other.qty + qty;
      state.change(other, { qty: newQty });
      state.remove(row);
      return { ok: true, status: "merged", newQty, id: other.id };
    }
  }
  state.change(row, { hsd, qty });
  return { ok: true, status: "updated", newQty: qty };
}

function deleteLot(state: StockState, b: Body) {
  const f = state.findChecked(b);
  if ("response" in f) return f.response;
  state.remove(f.row);
  return { ok: true, status: "deleted" };
}

/** {barcode? | oldName, name, price?, priceLe?} — sửa tên mọi dòng (cả lốc và lẻ), giá theo loại; bỏ trống = không đổi. */
function updateProduct(state: StockState, b: Body) {
  const barcode = normBarcode(b.barcode);
  const name = String(b.name ?? "").trim();
  if (!name) throw new StockInputError("Thiếu tên sản phẩm");
  const prices: { lot?: number; le?: number } = {};
  if (b.price != null) prices.lot = toPrice(b.price);
  if (b.priceLe != null) prices.le = toPrice(b.priceLe);
  const rows = state
    .live()
    .filter((r) =>
      barcode ? normBarcode(r.barcode) === barcode : !r.barcode && normStockText(r.name) === normStockText(b.oldName),
    );
  if (!rows.length) return { ok: true, status: "notFound" };
  const oldKeys = new Map<boolean, string>(rows.map((r) => [r.le, r.unitKey]));
  for (const r of rows) {
    const price = prices[r.le ? "le" : "lot"];
    state.change(r, {
      name,
      unitKey: stockUnitKey(r.barcode, name, r.le),
      ...(price != null ? { price } : {}),
    });
  }
  for (const [le, from] of oldKeys) {
    const to = stockUnitKey(rows[0]!.barcode, name, le);
    state.renameUnit(from, to);
    const price = prices[le ? "le" : "lot"];
    if (price != null) state.setPrice(to, price);
  }
  return { ok: true, status: "updated", rowsChanged: rows.length };
}

/** {id (dòng lốc), expect, perPack, count? = 1, priceLe?} — trừ lốc, cộng count × perPack vào dòng lẻ cùng date. */
function openPack(state: StockState, b: Body) {
  const f = state.findChecked(b);
  if ("response" in f) return f.response;
  const row = f.row;
  if (row.le) throw new StockInputError("Dòng này đã là hàng lẻ");
  const count = toQty(b.count == null || b.count === "" ? 1 : b.count, false);
  if (count > row.qty) throw new StockInputError(`Không đủ lốc để mở (đang có ${row.qty})`);
  const perPack = Number(b.perPack);
  if (!Number.isFinite(perPack) || Math.floor(perPack) !== perPack || perPack < 1 || perPack > MAX_PER_PACK)
    throw new StockInputError("Số hộp mỗi lốc không hợp lệ");
  const newPriceLe = toPrice(b.priceLe);

  const leKey = stockUnitKey(row.barcode, row.name, true);
  const leRows = state.live().filter((r) => r.unitKey === leKey);
  const priceLe = newPriceLe || state.storedPrice(leRows, leKey, true);
  if (newPriceLe) {
    for (const r of leRows) if (r.price !== priceLe) state.change(r, { price: priceLe });
    state.setPrice(leKey, priceLe);
  }

  const lotQty = row.qty - count;
  state.change(row, { qty: lotQty });
  const added = count * perPack;
  const target = leRows.find((r) => r.hsd === row.hsd);
  if (target) {
    state.change(target, { qty: target.qty + added });
    return { ok: true, status: "opened", newQty: lotQty, leId: target.id, leQty: target.qty, created: false };
  }
  const created = state.append({
    barcode: row.barcode,
    name: row.name,
    hsd: row.hsd,
    qty: added,
    price: priceLe,
    le: true,
  });
  return { ok: true, status: "opened", newQty: lotQty, leId: created.id, leQty: added, created: true };
}

const WRITE_ACTIONS: Record<string, (state: StockState, b: Body) => Record<string, unknown>> = {
  add,
  adjust,
  updateLot,
  deleteLot,
  updateProduct,
  openPack,
};

// ---------------------------------------------------------------- HTTP

function stockJson(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export function isStockApiPath(path: string) {
  return path === "/api/stock";
}

export async function handleStockApi(request: Request, env: Env) {
  const key = env.STOCK_API_KEY?.trim();
  if (!key) return stockJson({ ok: false, error: "Kho chưa được cấu hình trên máy chủ" }, 503);
  if (!safeEqual(request.headers.get("x-stock-key")?.trim() ?? "", key))
    return stockJson({ ok: false, error: "Sai key" }, 401);
  try {
    if (request.method === "GET") {
      const params = new URL(request.url).searchParams;
      const action = params.get("action");
      if (action === "ping") return stockJson({ ok: true });
      if (action === "lookup") return stockJson(await runRead(env, (s) => lookup(s, params.get("barcode"))));
      if (action === "snapshot") return stockJson(await runRead(env, snapshot));
      throw new StockInputError(`action không hợp lệ: ${action}`);
    }
    if (request.method === "POST") {
      let body: Body;
      try {
        body = (await request.json()) as Body;
      } catch {
        throw new StockInputError("Dữ liệu gửi lên không hợp lệ");
      }
      const fn = WRITE_ACTIONS[String(body?.action ?? "")];
      if (!fn) throw new StockInputError(`action không hợp lệ: ${String(body?.action)}`);
      return stockJson(await runWrite(env, (s) => fn(s, body)));
    }
    return stockJson({ ok: false, error: "Phương thức không hỗ trợ" }, 405);
  } catch (caught) {
    if (caught instanceof StockInputError) return stockJson({ ok: false, error: caught.message });
    console.error(
      JSON.stringify({ event: "stock_api_failed", errorType: caught instanceof Error ? caught.name : "UNKNOWN" }),
    );
    return stockJson({ ok: false, error: "Lỗi máy chủ kho, hãy thử lại" }, 500);
  }
}

// ---------------------------------------------------------------- Đơn online và đồng bộ

/**
 * Câu lệnh trừ kho app khi người bán xác nhận đơn: trừ date còn hạn gần hết hạn trước (thiếu thì trừ date đã hết hạn).
 * Chỉ trừ nếu đơn thật sự chuyển sang CONFIRMED trong cùng batch (`seller_confirmed_at` = confirmedAt).
 */
export async function buildStockConsumeStatements(
  env: Env,
  cartRequestId: string,
  confirmedAt: string,
): Promise<D1PreparedStatement[]> {
  if (!(await hasStockSchema(env))) return [];
  const meta = await env.DB.prepare("SELECT version FROM stock_meta WHERE id = 1").first<{ version: number }>();
  const reservations = await env.DB.prepare(
    `SELECT r.quantity AS quantity, k.unit_key AS unitKey
     FROM inventory_reservations r JOIN stock_links k ON k.variant_id = r.variant_id
     WHERE r.cart_request_id = ? AND r.status = 'ACTIVE'`,
  )
    .bind(cartRequestId)
    .all<{ quantity: number; unitKey: string }>();
  if (!meta || !reservations.results.length) return [];
  const need = new Map<string, number>();
  for (const r of reservations.results) need.set(r.unitKey, (need.get(r.unitKey) ?? 0) + Number(r.quantity));
  const keys = [...need.keys()];
  const lots = await env.DB.prepare(
    `SELECT id, hsd, qty, unit_key AS unitKey FROM stock_lots
     WHERE qty > 0 AND unit_key IN (${keys.map(() => "?").join(",")})
     ORDER BY CASE WHEN hsd = '' THEN 1 ELSE 0 END, hsd, sort_order, id`,
  )
    .bind(...keys)
    .all<{ id: string; hsd: string; qty: number; unitKey: string }>();
  const today = vnToday(new Date(confirmedAt));
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      "INSERT INTO stock_write_guard (x) SELECT 0 WHERE (SELECT version FROM stock_meta WHERE id = 1) != ?",
    ).bind(Number(meta.version)),
    env.DB.prepare("UPDATE stock_meta SET version = version + 1 WHERE id = 1"),
  ];
  for (const [unitKey, quantity] of need) {
    const own = lots.results.filter((l) => l.unitKey === unitKey);
    const ordered = [
      ...own.filter((l) => isSellableHsd(l.hsd, today)),
      ...own.filter((l) => !isSellableHsd(l.hsd, today)),
    ];
    let remaining = quantity;
    for (const lot of ordered) {
      if (remaining <= 0) break;
      const take = Math.min(Number(lot.qty), remaining);
      remaining -= take;
      statements.push(
        env.DB.prepare(
          `UPDATE stock_lots SET qty = qty - ?, updated_at = ?
           WHERE id = ? AND EXISTS (
             SELECT 1 FROM cart_requests
             WHERE id = ? AND checkout_state = 'CONFIRMED' AND seller_confirmed_at = ?
           )`,
        ).bind(take, confirmedAt, lot.id, cartRequestId, confirmedAt),
      );
    }
    if (remaining > 0)
      console.error(JSON.stringify({ event: "stock_consume_short", missing: remaining }));
  }
  return statements;
}

export function isStockVersionConflict(caught: unknown) {
  return isVersionConflict(caught);
}

/**
 * Chạy mỗi phút (cron): đặt tồn kho phân loại web đã ghép = tổng date còn hạn — date vừa hết hạn sẽ không bán online nữa,
 * và tự sửa nếu có lệch. Không hạ xuống dưới số đang giữ cho khách.
 */
export async function syncLinkedStock(env: Env, now = new Date()) {
  if (!(await hasStockSchema(env))) return { updated: 0 };
  const today = vnToday(now);
  const rows = await env.DB.prepare(
    `SELECT k.variant_id AS variantId, v.stock_on_hand AS stock, v.reserved_quantity AS reserved,
       v.track_inventory AS track, v.availability AS availability,
       (SELECT COALESCE(SUM(l.qty), 0) FROM stock_lots l
        WHERE l.unit_key = k.unit_key AND (l.hsd = '' OR l.hsd >= ?)) AS sellable
     FROM stock_links k JOIN product_variants v ON v.id = k.variant_id`,
  )
    .bind(today)
    .all<{
      variantId: string;
      stock: number;
      reserved: number;
      track: number;
      availability: string;
      sellable: number;
    }>();
  const nowIso = now.toISOString();
  const statements: D1PreparedStatement[] = [];
  for (const r of rows.results) {
    const stock = Number(r.stock);
    const sellable = Number(r.sellable);
    const expectedAvailability =
      r.availability === "HIDDEN"
        ? "HIDDEN"
        : sellable > 0
          ? "AVAILABLE"
          : "OUT_OF_STOCK";
    if (
      (stock === sellable &&
        Number(r.track) === 1 &&
        r.availability === expectedAvailability) ||
      sellable < Number(r.reserved)
    )
      continue;
    if (stock !== sellable)
      statements.push(
        env.DB.prepare(
          `INSERT INTO inventory_movements (
             id, variant_id, variant_name_snapshot, sku_snapshot,
             movement_type, quantity_delta, stock_before, stock_after, note, created_at
           )
           SELECT ?, v.id, v.name, v.sku, ?, ?, ?, ?, ?, ?
           FROM product_variants v WHERE v.id = ? AND v.stock_on_hand = ?`,
        ).bind(
          crypto.randomUUID(),
          sellable > stock ? "RESTOCK" : "MANUAL_ADJUSTMENT",
          sellable - stock,
          stock,
          sellable,
          "Đồng bộ kho app (date hết hạn hoặc lệch số).",
          nowIso,
          r.variantId,
          stock,
        ),
      );
    statements.push(
      env.DB.prepare(
        `UPDATE product_variants
         SET stock_on_hand = ?,
             track_inventory = 1,
             availability = CASE
               WHEN availability = 'HIDDEN' THEN 'HIDDEN'
               WHEN ? > 0 THEN 'AVAILABLE'
               ELSE 'OUT_OF_STOCK'
             END,
             updated_at = ?
         WHERE id = ? AND stock_on_hand = ?`,
      ).bind(sellable, sellable, nowIso, r.variantId, stock),
    );
  }
  if (statements.length) await env.DB.batch(statements);
  return { updated: statements.length };
}

/** ID các phân loại web có tồn kho do app kho quản lý (admin không sửa tay số tồn). */
export async function loadStockLinkedVariantIds(env: Env, variantIds: string[]) {
  if (!variantIds.length || !(await hasStockSchema(env))) return new Set<string>();
  const rows = await env.DB.prepare(
    `SELECT variant_id AS variantId FROM stock_links WHERE variant_id IN (${variantIds.map(() => "?").join(",")})`,
  )
    .bind(...variantIds)
    .all<{ variantId: string }>();
  return new Set(rows.results.map((r) => r.variantId));
}
