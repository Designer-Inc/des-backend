import { fileUrl } from "./file-url";

export interface InvoiceRow {
  id: string;
  order_id: string;
  number: string;
  status: string;
  total_minor: number;
  currency: string;
  issued_at: string;
  due_at: string;
  paid_at: string | null;
  pdf_file_id: string | null;
  company_snapshot?: unknown;
}

export const INVOICE_COLUMNS =
  "id,order_id,number,status,total_minor,currency,issued_at,due_at,paid_at,pdf_file_id,company_snapshot";

export function mapInvoice(row: InvoiceRow) {
  return {
    id: row.id,
    orderId: row.order_id,
    number: row.number,
    status: row.status,
    totalMinor: row.total_minor,
    currency: row.currency,
    issuedAt: row.issued_at,
    dueAt: row.due_at,
    paidAt: row.paid_at,
    pdfUrl: row.pdf_file_id ? fileUrl(row.pdf_file_id) : null
  };
}

/** Термін оплати за замовчуванням: 3 дні (PRODUCT_SPEC, розд. «Рахунок-фактура»). */
export const DEFAULT_DUE_IN_DAYS = 3;
export const MAX_DUE_IN_DAYS = 30;

export function dueAt(issuedAt: Date, dueInDays: number): Date {
  return new Date(issuedAt.getTime() + dueInDays * 24 * 60 * 60 * 1000);
}

/** «1 234,50 ₴»: пробіл-нерозривний між розрядами, кома, два знаки (NFR-33). */
export function formatMoney(minor: number, currency = "UAH"): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(Math.round(minor));
  const whole = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  const cents = String(abs % 100).padStart(2, "0");
  const symbol = currency === "UAH" ? "₴" : currency;
  return `${sign}${whole},${cents} ${symbol}`;
}

/** Дата в Europe/Kyiv у форматі ДД.ММ.РРРР (NFR-33). */
export function formatDate(value: Date | string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Kyiv",
    day: "2-digit",
    month: "2-digit",
    year: "numeric"
  }).formatToParts(new Date(value));
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("day")}.${pick("month")}.${pick("year")}`;
}

/** Реквізити отримувача (продавця): беруться зі змінних середовища, у коді їх немає. */
export interface SellerRequisites {
  name: string;
  taxId: string;
  iban: string;
  bankName: string;
  address: string;
}

export interface SellerEnv {
  INVOICE_SELLER_NAME?: string;
  INVOICE_SELLER_TAX_ID?: string;
  INVOICE_SELLER_IBAN?: string;
  INVOICE_SELLER_BANK?: string;
  INVOICE_SELLER_ADDRESS?: string;
}

/** Повертає реквізити тільки якщо задані всі п'ять полів: напівпорожній блок гірший за відсутній. */
export function sellerFromEnv(env: SellerEnv): SellerRequisites | null {
  const name = env.INVOICE_SELLER_NAME?.trim();
  const taxId = env.INVOICE_SELLER_TAX_ID?.trim();
  const iban = env.INVOICE_SELLER_IBAN?.replace(/\s+/g, "").toUpperCase();
  const bankName = env.INVOICE_SELLER_BANK?.trim();
  const address = env.INVOICE_SELLER_ADDRESS?.trim();
  if (!name || !taxId || !iban || !bankName || !address) return null;
  return { name, taxId, iban, bankName, address };
}

/** IBAN групами по чотири символи для читабельності. */
export function groupIban(iban: string): string {
  return iban.replace(/(.{4})/g, "$1 ").trim();
}
