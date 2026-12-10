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
