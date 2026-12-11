import type { PublicUser } from "./lib/types";

export interface Env {
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  APP_ORIGIN: string;
  PUBLIC_ASSETS_BASE_URL: string;
  COOKIE_SECURE?: string;
  COOKIE_PATH?: string;
  DEMO_MODE?: string;
  APP_ENV?: string;
  PAYMENT_PROVIDER?: "stub" | "liqpay";
  LIQPAY_PUBLIC_KEY?: string;
  LIQPAY_PRIVATE_KEY?: string;
  // Реквізити отримувача для PDF-рахунка. Задаються всі п'ять або жодного.
  INVOICE_SELLER_NAME?: string;
  INVOICE_SELLER_TAX_ID?: string;
  INVOICE_SELLER_IBAN?: string;
  INVOICE_SELLER_BANK?: string;
  INVOICE_SELLER_ADDRESS?: string;
  AUTH_EMAIL_MODE?: "real" | "stub";
  EMAIL_PROVIDER?: "console" | "resend";
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
}

export type AppEnv = {
  Bindings: Env;
  Variables: {
    user: PublicUser;
    requestId: string;
  };
};
