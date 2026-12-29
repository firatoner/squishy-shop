import { createHash, pbkdf2, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { canonicalJson, idempotencyHeader, requestIdPattern } from "./shop-idempotency.ts";
import { calculatePartnership } from "./shop-partnership.ts";
import { prepareTransferAllocation, TransferAllocationError } from "./shop-transfer-integrity.ts";

export type Rpc = <T>(group: "auth" | "write" | "read" | "cash_write" | "partnership_write" | "settings_write" | "stock_write" | "inventory_write" | "order_delete" | "idempotent_write" | "idempotency_replay", data: Record<string, unknown>) => Promise<T>;
type Environment = { rpc: Rpc; setupToken?: string; secureCookies: boolean };
type Input = Record<string, unknown>;
type User = { id: number; name: string; username: string };

export class ShopError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const SESSION_AGE = 60 * 60 * 24 * 7;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const derive = promisify(pbkdf2);
const cookieName = (env: Environment) => env.secureCookies ? "__Host-squishy_session" : "squishy_session";
const passwordHash = async (password: string, salt: string) =>
  (await derive(password, Buffer.from(salt, "hex"), 600_000, 32, "sha256")).toString("hex");

function fail(message: string): never {
  throw new ShopError(400, message);
}

function object(value: unknown): Input {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail("Geçerli bir kayıt gönderin.");
  return value as Input;
}

function strings(value: unknown, label: string, maximum: number, required = true) {
  if (value === undefined && !required) return "";
  if (typeof value !== "string") fail(`${label} geçersiz.`);
  const result = value.trim();
  if ((required && !result) || result.length > maximum) fail(`${label} geçersiz veya çok uzun.`);
  return result;
}

function integer(value: unknown, label: string, min = 0, max = 100_000_000) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    fail(`${label} için geçerli bir sayı girin.`);
  }
  return value;
}

const id = (value: unknown) => integer(value, "Kayıt numarası", 1, 2_147_483_647);
const quantity = (value: unknown) => integer(value, "Adet", 1, 100_000);
const money = (value: unknown, name: string, min = 0) => integer(value, name, min, 100_000_000);

function date(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1900-01-01") {
    fail("Geçerli bir tarih seçin.");
  }
  const stamp = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(stamp.getTime()) || stamp.toISOString().slice(0, 10) !== value) fail("Geçerli bir tarih seçin.");
  return value;
}

function list<T>(data: unknown, normalize: (line: Input) => T, min = 1): T[] {
  if (!Array.isArray(data) || data.length < min || data.length > 100) fail("Geçerli sayıda ürün satırı ekleyin.");
  return data.map((line) => normalize(object(line)));
}

function uniqueProducts<T extends { productId: number }>(lines: T[]) {
  if (new Set(lines.map((line) => line.productId)).size !== lines.length) fail("Her ürünü tek satırda ekleyin.");
  return lines;
}

function username(value: unknown) {
  const name = strings(value, "Kullanıcı adı", 40).normalize("NFKC").toLocaleLowerCase("tr-TR");
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._-]{2,39}$/u.test(name)) fail("Kullanıcı adı 3–40 harf, rakam, nokta, tire veya alt çizgi içermeli.");
  return name;
}

function password(value: unknown, setup: boolean) {
  if (typeof value !== "string" || !value.length || value.length > 128 || (setup && value.length < 12)) {
    fail(setup ? "Şifre en az 12, en fazla 128 karakter olmalı." : "Kullanıcı adı veya şifre hatalı.");
  }
  return value;
}

function parsePhoto(value: string) {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match || match[2].length % 4 !== 0) return null;
  const image = Buffer.from(match[2], "base64");
  const png = image.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
  const jpeg = image.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"));
  const webp = image.subarray(0, 4).toString() === "RIFF" && image.subarray(8, 12).toString() === "WEBP";
  if (!(match[1] === "image/png" && png || match[1] === "image/jpeg" && jpeg || match[1] === "image/webp" && webp)) return null;
  return { bytes: new Uint8Array(image), type: match[1] };
}

const partnerShare = (value: unknown) => integer(value, "Ortaklık payı", 0, 100);

function correctionReason(value: unknown) {
  const reason = strings(value, "Mali düzeltme nedeni", 500);
  if (reason.trim().length < 3) fail("Mali düzeltmenin nedenini açıkça yazın.");
  return reason.trim();
}
function returnShippingFields(input: Input) {
  if (input.returnShippingAmount === undefined) return {};
  const returnShippingAmount = money(input.returnShippingAmount, "Ek iade/iptal kargosu");
  if (!returnShippingAmount) return { returnShippingAmount };
  return {
    returnShippingAmount,
    returnShippingPayerId: id(input.returnShippingPayerId),
    returnShippingShare: input.returnShippingShare == null ? undefined : partnerShare(input.returnShippingShare),
  };
}
function expenseFields(input: Input) {
  return {
    category: strings(input.category, "Gider kategorisi", 80),
    amount: money(input.amount, "Gider tutarı", 1),
    note: strings(input.note, "Not", 500, false),
    firstPartnerShare: input.firstPartnerShare == null ? input.firstPartnerShare : partnerShare(input.firstPartnerShare),
  };
}

function purchasePayment(input: Input) {
  const day = date(input.date);
  if (input.payments === undefined) return { date: day, payerId: id(input.payerId) };
  const payments = list(input.payments, line => ({ payerId: id(line.payerId), amount: money(line.amount, "Ödenen tutar", 1) }));
  if (payments.length > 2 || new Set(payments.map(payment => payment.payerId)).size !== payments.length) fail("Her ortak için bir ödeme tutarı girin.");
  return { date: day, payments };
}

function mutation(action: string, input: Input) {
  switch (action) {
    case "product": {
      const productId = input.id === undefined ? undefined : id(input.id);
      let photo = input.photo;
      if (typeof photo === "string" && productId && photo.startsWith(`/api/photo?id=${productId}&v=`)) photo = undefined;
      if (photo !== undefined && photo !== null &&
          (typeof photo !== "string" || photo.length > 600_000 || !parsePhoto(photo))) {
        fail("Fotoğraf 450 KB altında bir JPEG, PNG veya WebP olmalı.");
      }
      const prices = input.dolapListPrice === undefined && input.gardropsListPrice === undefined
        ? { listPrice: money(input.listPrice, "Liste fiyatı") }
        : {
            dolapListPrice: money(input.dolapListPrice, "Dolap liste fiyatı"),
            gardropsListPrice: money(input.gardropsListPrice, "Gardrops liste fiyatı"),
          };
      return { id: productId, name: strings(input.name, "Ürün adı", 120), photo, ...prices,
        firstPartnerShare: input.firstPartnerShare === undefined ? undefined : partnerShare(input.firstPartnerShare),
        lowThreshold: integer(input.lowThreshold, "Düşük stok eşiği", 0, 100_000) };
    }
    case "purchase":
    case "purchase-by-owner":
    case "purchase-edit-by-owner":
    case "purchase-edit": {
      const editing = action === "purchase-edit" || action === "purchase-edit-by-owner";
      const lines = list(input.lines, line => ({
        productId: id(line.productId), quantity: quantity(line.quantity), unitCost: money(line.unitCost, "Birim maliyet"),
        lotId: editing && line.lotId !== undefined ? id(line.lotId) : undefined,
        ownerId: line.ownerId == null ? line.ownerId : id(line.ownerId),
        firstPartnerShare: line.firstPartnerShare === undefined ? undefined : partnerShare(line.firstPartnerShare),
      }));
      const total = money(input.total, "Koli toplamı", 1);
      if (lines.reduce((sum, line) => sum + line.quantity * line.unitCost, 0) !== total) fail("Ürün maliyetleri koli toplamıyla eşleşmeli.");
      const delivery = date(input.date);
      const orderedOn = input.orderedOn === undefined ? undefined : input.orderedOn === null ? null : date(input.orderedOn);
      if (orderedOn && orderedOn > delivery) fail("Teslim tarihi sipariş tarihinden önce olamaz.");
      const openingPayerId = input.openingPayerId == null ? undefined : id(input.openingPayerId);
      const purchase = { name: strings(input.name, "Koli adı", 120), date: delivery, total, lines, openingPayerId, orderedOn,
        supplier: input.supplier == null ? input.supplier : strings(input.supplier, "Tedarikçi", 120, false) || null,
        rejectedUnits: input.rejectedUnits == null ? input.rejectedUnits : integer(input.rejectedUnits, "Kusurlu adet", 0, 100_000) };
      if (editing) {
        const lotIds = lines.flatMap(line => line.lotId === undefined ? [] : [line.lotId]);
        if (new Set(lotIds).size !== lotIds.length) fail("Her alım satırını bir kez gönderin.");
        return { ...purchase, id: id(input.id), revision: integer(input.revision, "Kayıt sürümü", 0, 2_147_483_647) };
      }
      const payment = input.payment == null ? undefined : object(input.payment);
      if (openingPayerId && payment) fail("Açılış stoğu için kasa ödemesi oluşturulamaz.");
      const normalized = payment && purchasePayment(payment);
      if (normalized?.payments && normalized.payments.reduce((sum, part) => sum + part.amount, 0) !== total) fail("Ortakların ödemeleri alım toplamıyla eşleşmeli.");
      return { ...purchase, payment: normalized };
    }
    case "purchase-payment":
    case "purchase-payment-edit":
      return { id: id(input.id), revision:integer(input.revision,"Kayıt sürümü",0,2_147_483_647), ...purchasePayment(input),
        ...(action === "purchase-payment-edit" ? { correctionReason: correctionReason(input.correctionReason),
          expectedPayments: list(input.expectedPayments, payment => ({payerId:id(payment.payerId), amount:money(payment.amount,"Eski ödeme",1), date:date(payment.date)}),0).sort((a,b)=>a.payerId-b.payerId) } : {}) };
    case "stock-loss": {
      if (input.reason !== "damaged" && input.reason !== "lost") fail("Hasarlı veya kayıp seçin.");
      return { productId: id(input.productId), quantity: quantity(input.quantity), reason: input.reason,
        date: date(input.date), note: strings(input.note, "Not", 500, false) };
    }
    case "stock-loss-delete":
      return { id: id(input.id), date: date(input.date) };
    case "packaging-material":
      return { id: input.id === undefined ? undefined : id(input.id),
        revision: input.id === undefined ? undefined : integer(input.revision, "Kayıt sürümü", 0, 2_147_483_647),
        name: strings(input.name, "Malzeme adı", 120), lowThreshold: integer(input.lowThreshold, "Düşük stok eşiği", 0, 100_000),
        perOrder: integer(input.perOrder, "Sipariş başına kullanım", 0, 100_000) };
    case "packaging-purchase":
      return { materialId: id(input.materialId), quantity: quantity(input.quantity), totalCost: money(input.totalCost, "Alım maliyeti", 1),
        payerId: id(input.payerId), date: date(input.date), note: strings(input.note, "Not", 500, false) };
    case "packaging-move":
      if (input.direction !== "in" && input.direction !== "out") fail("Stok giriş veya çıkışını seçin.");
      return { id: id(input.id), direction: input.direction, quantity: quantity(input.quantity), date: date(input.date), note: strings(input.note, "Not", 500, false) };
    case "order":
    case "order-personal":
    case "order-by-seller":
    case "order-by-seller-owner-profit":
    case "order-edit": {
      const platform = input.platform;
      if (platform !== "Dolap" && platform !== "Gardrops") fail("Dolap veya Gardrops seçin.");
      const saleTotal = input.saleTotal === undefined ? undefined : money(input.saleTotal, "Toplam satış tutarı");
      const lines = uniqueProducts(list(input.lines, line => ({
        productId: id(line.productId), quantity: quantity(line.quantity),
        lotId: line.lotId === undefined ? undefined : id(line.lotId),
        agreedPrice: saleTotal === undefined ? money(line.agreedPrice, "Anlaşılan fiyat") : undefined,
      })));
      const gross = saleTotal ?? lines.reduce((sum, line) => sum + line.quantity * (line.agreedPrice ?? 0), 0);
      const netAfterShipping = input.netAfterShipping === undefined ? undefined
        : integer(input.netAfterShipping, "Kargo ve kesinti sonrası net tutar", -100_000_000, 100_000_000);
      if (netAfterShipping !== undefined && netAfterShipping > gross) fail("Net tutar satış toplamını aşamaz.");
      const shipping = netAfterShipping === undefined || input.shippingPayerId != null ? money(input.shipping, "Kargo") : 0;
      if (netAfterShipping !== undefined && netAfterShipping + shipping > gross) fail("Net tutar ve cepten ödenen kargo satış toplamını aşamaz.");
      const packagingSelection = input.packagingSelection === undefined ? undefined : list(input.packagingSelection, item => ({
        materialId: id(item.materialId), quantity: quantity(item.quantity),
      }), 0);
      if (packagingSelection && new Set(packagingSelection.map(item => item.materialId)).size !== packagingSelection.length) fail("Her paketleme malzemesini bir kez seçin.");
      const packing = money(input.packing ?? (packagingSelection !== undefined ? 0 : undefined), "Paketleme");
      const payer = (value: unknown, amount: number) => !amount ? null : value == null ? value : id(value);
      return { platform, date: date(input.date), sellerId: action === "order-by-seller" || action === "order-by-seller-owner-profit" ? id(input.sellerId) : undefined,
        shippingPayerId: payer(input.shippingPayerId, shipping),
        packagingSelection, packingPayerId: packagingSelection !== undefined ? null : payer(input.packingPayerId, packing), reference: strings(input.reference, "Sipariş numarası", 120, false), lines, saleTotal, netAfterShipping,
        id: action === "order-edit" ? id(input.id) : undefined,
        revision: action === "order-edit" ? integer(input.revision, "Kayıt sürümü", 0, 2_147_483_647) : undefined,
        correctionReason: action === "order-edit" && input.correctionReason !== undefined ? correctionReason(input.correctionReason) : undefined,
        platformFee: netAfterShipping === undefined ? money(input.platformFee, "Platform kesintisi") : 0,
        shipping, packing };
    }
    case "order-status": {
      const status = input.status;
      if (status !== "pending" && status !== "packed" && status !== "cancelled" && status !== "returned") fail("Sipariş durumu geçersiz.");
      if (input.sellable !== undefined && typeof input.sellable !== "boolean") fail("İade stok seçimi geçersiz.");
      const returns = input.returns === undefined ? undefined :
        uniqueProducts(list(input.returns, (line) => ({ productId: id(line.productId), quantity: quantity(line.quantity) }), 0));
      return { id: id(input.id), revision:integer(input.revision,"Kayıt sürümü",0,2_147_483_647), status, date: date(input.date), sellable: input.sellable, returns, ...((status === "cancelled" || status === "returned") ? returnShippingFields(input) : {}) };
    }
    case "order-refund": {
      const lines = uniqueProducts(list(input.lines, line => {
        const units = quantity(line.quantity);
        return { productId: id(line.productId), quantity: units,
          restocked: integer(line.restocked, "Stoğa dönen adet", 0, units), amount: money(line.amount, "İade tutarı") };
      }));
      return { id: id(input.id), revision: integer(input.revision, "Kayıt sürümü", 0, 2_147_483_647), date: date(input.date), lines, ...returnShippingFields(input) };
    }
    case "order-return-shipping": {
      const shipping = returnShippingFields(input);
      if (!shipping.returnShippingAmount) fail("Ek kargo bedeli girin.");
      return { id: id(input.id), revision: integer(input.revision, "Kayıt sürümü", 0, 2_147_483_647), date: date(input.date), ...shipping };
    }
    case "minimum-profit":
      return { amount: money(input.amount, "Asgari kâr") };
    case "order-delete":
      return { id: id(input.id), revision: integer(input.revision, "Kayıt sürümü", 0, 2_147_483_647), correctionReason: correctionReason(input.correctionReason) };
    case "receipt":
      return { id: id(input.id), revision:integer(input.revision,"Kayıt sürümü",0,2_147_483_647), date: date(input.date), amount: money(input.amount, "Gelen tutar", 1), recipientId: id(input.recipientId) };
    case "order-share":
      return { id: id(input.id), productId: id(input.productId), lotId: input.lotId === undefined ? undefined : id(input.lotId),
        firstPartnerShare: partnerShare(input.firstPartnerShare) };
    case "partner-transfer": {
      const senderId = id(input.senderId);
      const recipientId = id(input.recipientId);
      if (senderId === recipientId) fail("Transfer için iki farklı ortak seçin.");
      const amount = money(input.amount, "Transfer tutarı", 1);
      const allocations = input.allocations === undefined ? undefined : list(input.allocations, line => ({
        orderId: id(line.orderId), amount: money(line.amount, "Satışa ayrılan tutar", 1),
      }), 0);
      if (allocations && (new Set(allocations.map(line => line.orderId)).size !== allocations.length ||
        allocations.reduce((sum, line) => sum + line.amount, 0) > amount)) fail("Tekrarlanan satış veya transferi aşan eşleştirme var.");
      return { senderId, recipientId, date: date(input.date), amount, allocations, note: strings(input.note, "Not", 500, false) };
    }
    case "partner-transfer-allocate": {
      const normalize = (value: unknown) => list(value, line => ({orderId:id(line.orderId), amount:money(line.amount,"Satışa ayrılan tutar",1)}), 0);
      const allocations = normalize(input.allocations);
      const expectedAllocations = normalize(input.expectedAllocations);
      if ([allocations,expectedAllocations].some(links=>new Set(links.map(l=>l.orderId)).size!==links.length)) fail("Tekrarlanan satış.");
      return { id: id(input.id), allocations, expectedAllocations };
    }
    case "partner-transfer-delete": {
      const snapshot = object(input.expectedTransfer);
      if (typeof snapshot.note !== "string" || snapshot.note.length > 500) fail("Eski transfer notu geçersiz.");
      const expectedAllocations = list(input.expectedAllocations, line => ({ orderId: id(line.orderId), amount: money(line.amount, "Eşleştirme", 1) }), 0)
        .sort((a, b) => a.orderId - b.orderId);
      return { id: id(input.id), correctionReason: correctionReason(input.correctionReason),
        expectedTransfer: { senderId: id(snapshot.senderId), recipientId: id(snapshot.recipientId), date: date(snapshot.date),
          amount: money(snapshot.amount, "Transfer tutarı", 1), note: snapshot.note },
        expectedAllocations };
    }
    case "undo":
      return { auditId: id(input.auditId) };
    case "catalog-settings":
      if (typeof input.enabled !== "boolean") fail("Katalog durumu geçersiz.");
      return { enabled: input.enabled };
    case "wholesale-price":
    case "wholesale-price-delete":
      return { productId: id(input.productId), supplier: strings(input.supplier, "Tedarikçi", 120),
        minimumQuantity: quantity(input.minimumQuantity),
        unitCost: action === "wholesale-price" ? money(input.unitCost, "Birim fiyat", 1) : undefined };
    case "settings":
      return { defaultPacking: money(input.defaultPacking, "Varsayılan paketleme") };
    case "expense":
      return { ...expenseFields(input), date: date(input.date), payerId: id(input.payerId) };
    case "cash-edit":
    case "cash-delete": {
      const kind = input.kind;
      if (kind !== "purchase" && kind !== "receipt" && kind !== "expense") fail("Kasa işlemi türü geçersiz.");
      const expected = object(input.expectedCash);
      const expectedCash = { amount: integer(expected.amount, "Eski kayıt tutarı", -100_000_000, 100_000_000), date: date(expected.date), memberId: id(expected.memberId) };
      if (kind === "receipt" ? expectedCash.amount <= 0 : expectedCash.amount >= 0) fail("Eski kasa kaydı geçersiz.");
      const entry = { id: id(input.id), kind, expectedCash, correctionReason: correctionReason(input.correctionReason),
        revision: kind !== "expense" ? integer(input.revision, "Kayıt sürümü", 0, 2_147_483_647) : undefined,
        expectedPayments: kind === "purchase" ? list(input.expectedPayments, payment => ({payerId:id(payment.payerId), amount:money(payment.amount,"Eski ödeme",1), date:date(payment.date)}),0)
          .sort((a,b)=>a.payerId-b.payerId) : undefined };
      if (action === "cash-delete") return entry;
      const details = { ...entry, date: date(input.date), memberId: id(input.memberId) };
      if (kind === "expense") return { ...details, ...expenseFields(input) };
      if (kind === "receipt") return { ...details, amount: money(input.amount, "Gelen tutar", 1) };
      return details;
    }
    default:
      throw new ShopError(404, "İşlem bulunamadı.");
  }
}

function json(data: unknown, status = 200, cookie?: string) {
  const headers = new Headers({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  if (cookie) headers.set("Set-Cookie", cookie);
  return Response.json(data, { status, headers });
}

function cookie(env: Environment, token: string, age: number) {
  return `${cookieName(env)}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${env.secureCookies ? "; Secure" : ""}`;
}

function getTokenHash(request: Request, env: Environment) {
  const part = request.headers.get("cookie")?.split(";").map((entry) => entry.trim())
    .find((entry) => entry.startsWith(`${cookieName(env)}=`));
  const value = part?.slice(cookieName(env).length + 1) ?? "";
  return /^[\w-]{43}$/.test(value) ? hash(value) : "";
}

function rejectCrossOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (request.headers.get("sec-fetch-site") === "cross-site") throw new ShopError(403, "İstek kaynağı geçersiz.");
  if (origin !== null && origin !== new URL(request.url).origin) throw new ShopError(403, "İstek kaynağı geçersiz.");
}

async function body(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") fail("Geçerli bir JSON istek gönderin.");
  if (Number(request.headers.get("content-length")) > 640_000) throw new ShopError(413, "Gönderilen veri çok büyük.");
  const text = await request.text();
  if (text.length > 640_000) throw new ShopError(413, "Gönderilen veri çok büyük.");
  try { return object(JSON.parse(text)); } catch { return fail("Gönderilen kayıt okunamadı."); }
}

const expiry = () => Math.floor(Date.now() / 1_000) + SESSION_AGE;

type AuthRpc = <T>(p_action: string, p_data: Input) => Promise<T>;
type Credentials = User & { salt: string; passwordHash: string };

async function limitAuthentication(rpc: AuthRpc, request: Request, name: string, operation: "login" | "password-change" = "login") {
  const address = request.headers.get("x-vercel-forwarded-for")?.split(",")[0].trim() || "local";
  const keys = [
    { key: hash(`auth-v2:${operation}:ip:${address}`), maximum: 60 },
    { key: hash(`auth-v2:${operation}:pair:${name}:${address}`), maximum: 10 },
    { key: hash(`auth-v2:${operation}:account:${name}`), maximum: 40 },
  ];
  for (const { key, maximum } of keys) {
    const limit = await rpc<{ allowed: boolean }>("limit", { key, maximum, rolling: true, window: Math.floor(Date.now() / 900_000) });
    if (!limit.allowed) throw new ShopError(429, "Çok fazla deneme. 15 dakika sonra yeniden deneyin.");
  }
  return keys.slice(1).map(entry => entry.key);
}

async function changePassword(input: Input, request: Request, env: Environment, user: User, oldTokenHash: string) {
  const rpc: AuthRpc = (p_action, p_data) => env.rpc("auth", { p_action, p_data });
  const current = password(input.currentPassword, false);
  const next = password(input.newPassword, true);
  if (current === next) fail("Yeni şifre mevcut şifreden farklı olmalı.");
  const keys = await limitAuthentication(rpc, request, user.username, "password-change");
  const account = await rpc<Credentials | null>("credentials", { username: user.username });
  const calculated = await passwordHash(current, account?.salt ?? "0".repeat(32));
  if (!account || account.id !== user.id || !timingSafeEqual(Buffer.from(calculated, "hex"), Buffer.from(account.passwordHash, "hex"))) {
    throw new ShopError(400, "Mevcut şifre hatalı.");
  }
  const salt = randomBytes(16).toString("hex");
  const token = randomBytes(32).toString("base64url");
  const updated = await rpc<{ changed: boolean }>("password-change", {
    oldTokenHash, expectedPasswordHash: account.passwordHash, salt, passwordHash: await passwordHash(next, salt),
    tokenHash: hash(token), expiresAt: expiry(),
  });
  if (!updated.changed) throw new ShopError(409, "Oturum değişti. Yeniden giriş yapıp deneyin.");
  for (const key of keys) await rpc("clear-limit", { key }).catch(() => {});
  return json({ ok: true }, 200, cookie(env, token, SESSION_AGE));
}
async function authenticate(action: string, input: Input, request: Request, env: Environment) {
  const rpc = <T>(p_action: string, p_data: Input) => env.rpc<T>("auth", { p_action, p_data });
  const token = randomBytes(32).toString("base64url");
  const tokenHash = hash(token);
  let user: User;
  if (action === "setup") {
    if (!env.setupToken || env.setupToken.length < 24 || typeof input.token !== "string" ||
        !timingSafeEqual(Buffer.from(hash(input.token), "hex"), Buffer.from(hash(env.setupToken), "hex"))) {
      throw new ShopError(403, "Kurulum anahtarı geçersiz.");
    }
    if (!Array.isArray(input.users) || input.users.length !== 2) fail("İki ayrı hesap oluşturun.");
    const accounts = input.users.map((entry) => {
      const account = object(entry);
      return { name: strings(account.name, "Ad", 80), username: username(account.username), password: password(account.password, true) };
    });
    if (accounts[0].username === accounts[1].username) fail("İki farklı kullanıcı adı seçin.");
    const users = await Promise.all(accounts.map(async (account) => {
      const salt = randomBytes(16).toString("hex");
      return { name: account.name, username: account.username, salt, passwordHash: await passwordHash(account.password, salt) };
    }));
    user = await rpc<User>("setup", { users, tokenHash, expiresAt: expiry() });
  } else {
    const name = username(input.username);
    const secret = password(input.password, false);
    const keys = await limitAuthentication(rpc, request, name);
    const account = await rpc<Credentials | null>("credentials", { username: name });
    const calculated = await passwordHash(secret, account?.salt ?? "0".repeat(32));
    if (!account || !timingSafeEqual(Buffer.from(calculated, "hex"), Buffer.from(account.passwordHash, "hex"))) {
      throw new ShopError(401, "Kullanıcı adı veya şifre hatalı.");
    }
    user = await rpc<User>("login", { id: account.id, expectedPasswordHash: account.passwordHash, tokenHash, expiresAt: expiry() });
    for (const key of keys) await rpc("clear-limit", { key }).catch(() => {});
  }
  return json({ ok: true, user }, 200, cookie(env, token, SESSION_AGE));
}

type ExportState = {
  users: User[];
  orders: Array<{ id: number; date: string; reference: string; platform: string; status: string; actorId: number;
    gross: number; discount: number; platformFee: number; shipping: number; packing: number; cost: number;
    netAfterShipping?: number | null; shippingPayerId?: number | null; returnShippingCosts?: { amount: number }[];
    expectedReceipt: number; profit: number; receiptDate: string | null; receiptAmount: number | null; recipientId: number | null;
    lines: Array<{ productName: string; quantity: number; listPrice: number; agreedPrice: number; unitCost: number; cost: number }> }>;
  cash?: Array<{ kind: string; date: string; amount: number; memberId: number; actorId: number; description: string }>;
  stock: Array<{ date: string; kind: string; productName: string; quantity: number; unitCost: number; reference: string; actorId: number }>;
  expenses: Array<{ date: string; category: string; amount: number; payerId: number; actorId: number; note: string }>;
};

type Cell = string | number | null;
const moneyCsv = (value: number | null) => value === null ? null : (value / 100).toFixed(2).replace(".", ",");
const dateCsv = (value: string | null) => value === null ? null : value.split("-").reverse().join(".");
const csvStatus: Record<string, string> = { pending: "Paketlenecek", packed: "Paketlendi", cancelled: "İptal", returned: "İade", sale: "Satış", purchase: "Alış", adjustment: "Stok düzeltmesi", loss: "Hasar/kayıp" };

function csvCell(value: Cell) {
  let cell = String(value ?? "");
  const normalized = cell.normalize("NFKC");
  if ((/^[\t\r\n]/.test(normalized) || /^[\s\u200B\uFEFF]*[=+\-@]/u.test(normalized)) && !/^-\d+(?:,\d{2})?$/.test(cell)) cell = "'" + cell;
  return '"' + cell.replaceAll('"', '""') + '"';
}

async function exportCsv(url: URL, env: Environment) {
  const kind = url.searchParams.get("kind");
  if (kind !== "sales" && kind !== "stock" && kind !== "expenses") fail("Geçerli bir rapor seçin.");
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if (from !== null) date(from);
  if (to !== null) date(to);
  if (from && to && from > to) fail("Bitiş tarihi başlangıçtan önce olamaz.");
  const includes = (day: string) => (!from || day >= from) && (!to || day <= to);
  const state = await env.rpc<ExportState>("read", { p_action: "state", p_data: {} });
  const names = new Map(state.users.map((user) => [user.id, user.name]));
  const name = (value: number | null) => value === null ? "" : names.get(value) ?? "";
  let rows: Cell[][];
  if (kind === "sales") {
    rows = [
      ["Satış tarihi", "Platform", "Sipariş", "Durum", "Kaydeden", "Ürün", "Adet", "Birim liste fiyatı (TL)",
        "Birim satış fiyatı (TL)", "Satır maliyeti (TL)", "Sipariş brüt (TL)", "Sipariş indirim (TL)",
        "Kesinti (TL)", "Kargo (TL)", "Paketleme (TL)", "Toplam maliyet (TL)", "Beklenen ödeme (TL)", "Kâr (TL)",
        "Tahsilat tarihi", "Gelen ödeme (TL)", "Alan", "Kargo ve kesinti sonrası net (TL)", "Ek iade/iptal kargosu (TL)"],
      ...state.orders.filter((order) => includes(order.date)).flatMap((order) =>
        order.lines.map((line, index) => [
          dateCsv(order.date), order.platform, order.reference || String(order.id), csvStatus[order.status], name(order.actorId),
          line.productName, line.quantity, moneyCsv(line.listPrice), moneyCsv(line.agreedPrice), moneyCsv(line.cost),
          ...(index === 0 ? [moneyCsv(order.gross), moneyCsv(order.discount),
            moneyCsv(order.netAfterShipping == null ? order.platformFee : null), moneyCsv(order.netAfterShipping == null || order.shippingPayerId != null ? order.shipping : null),
            moneyCsv(order.packing), moneyCsv(order.cost), moneyCsv(order.netAfterShipping == null || order.shippingPayerId != null ? order.expectedReceipt : null), moneyCsv(order.profit),
            dateCsv(order.receiptDate), moneyCsv(order.receiptAmount), name(order.recipientId), moneyCsv(order.netAfterShipping ?? null), moneyCsv((order.returnShippingCosts ?? []).reduce((sum, cost) => sum + cost.amount, 0))] : Array<Cell>(13).fill(null)),
        ]),
      ),
    ];
  } else if (kind === "stock") {
    rows = [
      ["Tarih", "Hareket", "Ürün", "Adet", "Birim maliyet (TL)", "Referans", "Kaydeden"],
      ...state.stock.filter((event) => includes(event.date)).map((event) => [
        dateCsv(event.date), csvStatus[event.kind], event.productName, event.quantity, moneyCsv(event.unitCost), event.reference, name(event.actorId),
      ]),
    ];
  } else {
    rows = [
      ["Tarih", "Kategori", "Tutar (TL)", "Ödeyen", "Kaydeden", "Not"],
      ...state.expenses.filter((expense) => includes(expense.date)).map((expense) => [
        dateCsv(expense.date), expense.category, moneyCsv(expense.amount), name(expense.payerId), name(expense.actorId), expense.note,
      ]),
      ...(state.cash ?? []).filter(entry => (entry.kind === "sale-cost" || entry.kind === "refund") && includes(entry.date)).map(entry => [
        dateCsv(entry.date), entry.kind === "refund" ? "Satış iadesi" : "Satış masrafı", moneyCsv(-entry.amount), name(entry.memberId), name(entry.actorId), entry.description,
      ]),
    ];
  }
  const filename = { sales: "satislar", stock: "stok-hareketleri", expenses: "giderler" }[kind];
  return new Response("\uFEFF" + rows.map((row) => row.map(csvCell).join(";")).join("\r\n"), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}.csv"`,
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}

export async function handleShopRequest(request: Request, action: string, env: Environment): Promise<Response> {
  try {
    const method = request.method;
    if (method === "POST") rejectCrossOrigin(request);
    if (method === "POST" && (action === "setup" || action === "login")) {
      return await authenticate(action, await body(request), request, env);
    }

    const url = new URL(request.url);
    const read = <T>(p_action: string, p_data: Input) => env.rpc<T>("read", { p_action, p_data });
    if (method === "GET" && (action === "catalog" || action === "catalog-photo")) {
      const key = url.searchParams.get("key") ?? "";
      if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(key)) throw new ShopError(404, "Katalog bulunamadı.");
      if (action === "catalog") {
        const catalog = await read("catalog", { key });
        if (!catalog) throw new ShopError(404, "Katalog bulunamadı.");
        return json(catalog);
      }
      const value = await read<string | null>("catalog-photo", { key, id: id(Number(url.searchParams.get("id"))) });
      const photo = value ? parsePhoto(value) : null;
      if (!photo) throw new ShopError(404, "Fotoğraf bulunamadı.");
      return new Response(photo.bytes, {
        headers: { "Content-Type": photo.type, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
      });
    }
    const tokenHash = getTokenHash(request, env);
    const auth = <T>(p_action: string, p_data: Input) => env.rpc<T>("auth", { p_action, p_data });
    if (method === "GET" && action === "session") {
      return json(await auth("session", { tokenHash }));
    }
    if (!tokenHash) throw new ShopError(401, "Oturum açmanız gerekiyor.");
    if (method === "POST" && action === "logout") {
      await auth("logout", { tokenHash });
      return json({ ok: true }, 200, cookie(env, "", 0));
    }

    const session = await auth<{ user: User | null }>("session", { tokenHash });
    if (!session.user) throw new ShopError(401, "Oturum açmanız gerekiyor.");
    if (method === "POST" && action === "password-change") {
      return await changePassword(await body(request), request, env, session.user, tokenHash);
    }
    if (method === "POST" && action === "logout-all") {
      await body(request);
      await auth("logout-all", { tokenHash });
      return json({ ok: true }, 200, cookie(env, "", 0));
    }

    if (method === "GET") {
      if (action === "state") return json(await read("state", {}));
      if (action === "export") return await exportCsv(url, env);
      if (action === "photo") {
        const productId = id(Number(url.searchParams.get("id")));
        const value = await read<string | null>("photo", { id: productId });
        const photo = value ? parsePhoto(value) : null;
        if (!photo) throw new ShopError(404, "Fotoğraf bulunamadı.");
        return new Response(photo.bytes, {
          headers: { "Content-Type": photo.type, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
        });
      }
    }
    if (method === "POST") {
      const rawInput = await body(request);
      const requestId = request.headers.get(idempotencyHeader);
      if (requestId===null) throw new ShopError(409,"Yeni güvenli kayıt sürümü yayınlandı. Sayfayı yenileyip (F5) tekrar deneyin.");
      if (!requestIdPattern.test(requestId)) fail("İşlem anahtarı geçersiz.");
      const intent = {requestId,payloadHash:hash(canonicalJson(rawInput))};
      const replay = async () => env.rpc<{found:boolean;result?:unknown}>("idempotency_replay",{p_actor:session.user!.id,p_action:action,p_data:intent});
      // Resolve an already committed request before any revision or financial
      // snapshot validation (particularly partner-transfer allocation).
      const existing = await replay();
      if (existing.found) return json(existing.result);
      let p_data: Input = mutation(action, rawInput);
      if (action === "partner-transfer-allocate" || (action === "partner-transfer" && Array.isArray(p_data.allocations) && p_data.allocations.length)) {
        const state = await read<Parameters<typeof calculatePartnership>[0]>("state", {});
        try { p_data = {...p_data,...prepareTransferAllocation(state,p_data as Parameters<typeof prepareTransferAllocation>[1])}; }
        catch (error) {
          // A duplicate concurrent request may have committed after the first
          // replay lookup but before rebuilding a transfer proof.
          const completed = await replay();
          if (completed.found) return json(completed.result);
          if (error instanceof TransferAllocationError) throw new ShopError(409,error.message);
          throw error;
        }
      }
      const group = action === "cash-edit" || action === "cash-delete" ? "cash_write"
        : action === "order-share" || action === "partner-transfer" || action === "partner-transfer-delete" || action === "partner-transfer-allocate" ? "partnership_write"
        : action === "settings" ? "settings_write"
        : action === "purchase-edit" ? "stock_write"
        : ["purchase-payment", "purchase-payment-edit", "stock-loss", "stock-loss-delete", "packaging-material", "packaging-move", "packaging-purchase"].includes(action) ? "inventory_write"
        : action === "order-delete" ? "order_delete"
        : "write";
      return json(await env.rpc("idempotent_write",{p_actor:session.user.id,p_action:action,p_data:{...intent,group,payload:p_data}}));
    }
    throw new ShopError(404, "İşlem bulunamadı.");
  } catch (error) {
    if (error instanceof ShopError) return json({ error: error.message }, error.status);
    console.error("Squishy Shop request failed", error instanceof Error ? error.name : "UnknownError");
    return json({ error: "İşlem şu anda tamamlanamadı. Lütfen tekrar deneyin." }, 500);
  }
}



