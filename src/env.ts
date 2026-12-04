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
  LIQPAY_PRIVATE_KEY?: string;
  AUTH_EMAIL_MODE?: "real" | "stub";
}

export type AppEnv = {
  Bindings: Env;
  Variables: {
    user: PublicUser;
    requestId: string;
  };
};
