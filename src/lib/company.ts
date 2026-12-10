import { z } from "zod";

export interface CompanyProfileRow {
  user_id: string;
  company_name: string;
  legal_name: string;
  tax_id: string;
  iban: string;
  bank_name: string;
  legal_address: string;
  contact_name: string;
  contact_phone: string;
  contact_email: string;
  is_verified: boolean;
  updated_at: string;
}

export const COMPANY_PROFILE_COLUMNS =
  "user_id,company_name,legal_name,tax_id,iban,bank_name,legal_address,contact_name,contact_phone,contact_email,is_verified,updated_at";

export function mapCompanyProfile(row: CompanyProfileRow) {
  return {
    userId: row.user_id,
    companyName: row.company_name,
    legalName: row.legal_name,
    taxId: row.tax_id,
    iban: row.iban,
    bankName: row.bank_name,
    legalAddress: row.legal_address,
    contactName: row.contact_name,
    contactPhone: row.contact_phone,
    contactEmail: row.contact_email,
    isVerified: row.is_verified,
    updatedAt: row.updated_at
  };
}

export type CompanyProfileDto = ReturnType<typeof mapCompanyProfile>;

// --- Запит на збереження реквізитів (PUT /users/me/company, FR-26) -----------------


/**
 * Поля й межі довжини з CompanyProfileInput. IBAN нормалізуємо (без пробілів,
 * великими літерами): так його вводять з виписки, а в БД він лежить одним
 * рядком, і перевірка довжини 15..34 береться вже від нормалізованого значення.
 */
export const companyInputSchema = z.object({
  companyName: z.string().trim().min(2).max(200),
  legalName: z.string().trim().min(2).max(200),
  taxId: z.string().trim().min(8).max(12),
  iban: z
    .string()
    .transform((value) => value.replace(/\s+/g, "").toUpperCase())
    .pipe(z.string().min(15).max(34)),
  bankName: z.string().trim().min(2).max(200),
  legalAddress: z.string().trim().min(5).max(300),
  contactName: z.string().trim().min(2).max(120),
  contactPhone: z.string().trim().min(10).max(20),
  contactEmail: z.string().trim().max(254).pipe(z.email())
});

export type CompanyInput = z.infer<typeof companyInputSchema>;

/** Рядок для upsert. `is_verified` не входить: його змінює лише підтвердження реквізитів, не сам користувач. */
export function companyUpsertRow(userId: string, input: CompanyInput) {
  return {
    user_id: userId,
    company_name: input.companyName,
    legal_name: input.legalName,
    tax_id: input.taxId,
    iban: input.iban,
    bank_name: input.bankName,
    legal_address: input.legalAddress,
    contact_name: input.contactName,
    contact_phone: input.contactPhone,
    contact_email: input.contactEmail,
    updated_at: new Date().toISOString()
  };
}
