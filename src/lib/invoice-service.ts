import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "../env";
import { toBase64 } from "./base64";
import { AppError } from "./errors";
import { COMPANY_PROFILE_COLUMNS, type CompanyProfileRow } from "./company";
import {
  INVOICE_COLUMNS,
  dueAt,
  sellerFromEnv,
  type InvoiceRow,
  type SellerEnv
} from "./invoice";
import {
  loadInvoiceFonts,
  renderInvoicePdf,
  type InvoiceLine,
  type InvoicePayer,
  type InvoicePdfData
} from "./invoice-pdf";

export interface InvoiceOrder {
  id: string;
  user_id: string;
  order_number: string;
  status: string;
  payment_method: string;
  subtotal_minor: number;
  discount_minor: number;
  delivery_cost_minor: number;
  total_minor: number;
  currency: string;
}

export const INVOICE_ORDER_COLUMNS =
  "id,user_id,order_number,status,payment_method,subtotal_minor,discount_minor,delivery_cost_minor,total_minor,currency";

interface ItemRow {
  position: number;
  product_name: string;
  variant_name: string;
  quantity: number;
  unit_price_minor: number;
  discount_percent: number | string;
  line_total_minor: number;
  is_sample: boolean;
}

/** Знімок реквізитів платника, який зберігається в `invoices.company_snapshot` (FR-26). */
export function snapshotFromProfile(row: CompanyProfileRow): InvoicePayer {
  return {
    legalName: row.legal_name,
    companyName: row.company_name,
    taxId: row.tax_id,
    iban: row.iban,
    bankName: row.bank_name,
    legalAddress: row.legal_address,
    contactName: row.contact_name,
    contactPhone: row.contact_phone,
    contactEmail: row.contact_email
  };
}

const PAYER_KEYS: (keyof InvoicePayer)[] = [
  "legalName",
  "companyName",
  "taxId",
  "iban",
  "bankName",
  "legalAddress",
  "contactName",
  "contactPhone",
  "contactEmail"
];

/** Знімок із БД теж перевіряємо: JSON міг зіпсуватися або бути записаний вручну. */
export function readSnapshot(value: unknown): InvoicePayer | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  for (const key of PAYER_KEYS) {
    if (typeof record[key] !== "string" || record[key] === "") return null;
  }
  return record as unknown as InvoicePayer;
}

export function invoiceLines(items: readonly ItemRow[]): InvoiceLine[] {
  return [...items]
    .sort((left, right) => left.position - right.position)
    .map((item) => ({
      position: item.position,
      name: `${item.product_name}, ${item.variant_name}${item.is_sample ? " (пробний зразок)" : ""}`,
      quantity: item.quantity,
      unitPriceMinor: item.unit_price_minor,
      discountPercent: Number(item.discount_percent),
      lineTotalMinor: item.line_total_minor
    }));
}

export function invoicePdfData(
  invoice: InvoiceRow,
  order: InvoiceOrder,
  items: readonly ItemRow[],
  payer: InvoicePayer,
  env: SellerEnv
): InvoicePdfData {
  return {
    number: invoice.number,
    orderNumber: order.order_number,
    issuedAt: invoice.issued_at,
    dueAt: invoice.due_at,
    currency: invoice.currency,
    seller: sellerFromEnv(env),
    payer,
    lines: invoiceLines(items),
    subtotalMinor: order.subtotal_minor,
    discountMinor: order.discount_minor,
    deliveryMinor: order.delivery_cost_minor,
    totalMinor: invoice.total_minor
  };
}

export async function loadCompanyProfile(
  admin: SupabaseClient,
  userId: string
): Promise<CompanyProfileRow | null> {
  const { data, error } = await admin
    .from("company_profiles")
    .select(COMPANY_PROFILE_COLUMNS)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) {
    console.error("Failed to load company profile", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to load company profile");
  }
  return (data as unknown as CompanyProfileRow | null) ?? null;
}

export function requireCompanyProfile(profile: CompanyProfileRow | null): CompanyProfileRow {
  if (!profile || readSnapshot(snapshotFromProfile(profile)) === null) {
    throw new AppError(
      422,
      "COMPANY_PROFILE_INCOMPLETE",
      "Для рахунку заповніть реквізити компанії"
    );
  }
  return profile;
}

/** Створює рядок рахунку (номер видає тригер БД). PDF окремо: його збій не скасовує рахунок. */
export async function insertInvoice(
  admin: SupabaseClient,
  order: InvoiceOrder,
  profile: CompanyProfileRow,
  dueInDays: number,
  now = new Date()
): Promise<InvoiceRow> {
  const { data, error } = await admin
    .from("invoices")
    .insert({
      order_id: order.id,
      status: "issued",
      total_minor: order.total_minor,
      currency: order.currency.trim(),
      issued_at: now.toISOString(),
      due_at: dueAt(now, dueInDays).toISOString(),
      company_snapshot: snapshotFromProfile(profile)
    })
    .select(INVOICE_COLUMNS)
    .single();

  if (error || !data) {
    if (error?.code === "23505") {
      throw new AppError(409, "CONFLICT", "Рахунок для цього замовлення вже виставлено");
    }
    console.error("Failed to create invoice", error);
    throw new AppError(500, "INTERNAL_ERROR", "Failed to create invoice");
  }
  return data as unknown as InvoiceRow;
}

/**
 * Будує PDF, зберігає його у `files` і прописує `invoices.pdf_file_id`.
 * Повертає id файлу або null, якщо PDF зібрати не вдалося (шрифти недоступні тощо):
 * тоді `GET /invoices/{id}/pdf` спробує ще раз.
 */
export async function ensureInvoicePdf(
  admin: SupabaseClient,
  env: Env,
  invoice: InvoiceRow,
  order: InvoiceOrder,
  render: typeof renderInvoicePdf = renderInvoicePdf
): Promise<string | null> {
  if (invoice.pdf_file_id) return invoice.pdf_file_id;

  try {
    const payer = readSnapshot(invoice.company_snapshot);
    if (!payer) throw new Error("INVOICE_SNAPSHOT_INVALID");

    const { data: items, error: itemsError } = await admin
      .from("order_items")
      .select(
        "position,product_name,variant_name,quantity,unit_price_minor,discount_percent,line_total_minor,is_sample"
      )
      .eq("order_id", order.id);
    if (itemsError) throw new Error(itemsError.message);

    const fonts = await loadInvoiceFonts(env.PUBLIC_ASSETS_BASE_URL ?? "");
    const bytes = await render(
      invoicePdfData(
        invoice,
        order,
        (items ?? []) as unknown as ItemRow[],
        payer,
        env
      ),
      fonts
    );

    const fileId = crypto.randomUUID();
    // shortcut: як і в uploads, байти лежать у files.metadata, доки немає Supabase Storage.
    const { error: fileError } = await admin.from("files").insert({
      id: fileId,
      owner_id: order.user_id,
      kind: "invoice",
      status: "ready",
      visibility: "private",
      bucket: "db",
      storage_path: fileId,
      original_name: `${invoice.number}.pdf`,
      mime_type: "application/pdf",
      size_bytes: bytes.length,
      metadata: { dataBase64: toBase64(bytes) },
      ready_at: new Date().toISOString()
    });
    if (fileError) throw new Error(fileError.message);

    const { error: linkError } = await admin
      .from("invoices")
      .update({ pdf_file_id: fileId })
      .eq("id", invoice.id);
    if (linkError) throw new Error(linkError.message);

    return fileId;
  } catch (cause) {
    console.error("Failed to build invoice PDF", { invoiceId: invoice.id, cause });
    return null;
  }
}
