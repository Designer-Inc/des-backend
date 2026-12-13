import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AppEnv } from "../env";

export const REFRESH_COOKIE = "refresh_token";
/**
 * Non-HttpOnly hint that a refresh cookie probably exists, so the frontend can
 * skip POST /auth/refresh for guests. Carries no secret; always Path=/.
 */
export const SESSION_HINT_COOKIE = "des_session";
const REFRESH_MAX_AGE = 604800;

function isSecure(c: Context<AppEnv>): boolean {
  return c.env.COOKIE_SECURE !== "false";
}

function cookiePath(c: Context<AppEnv>): string {
  return c.env.COOKIE_PATH || "/";
}

export function setRefreshCookie(c: Context<AppEnv>, token: string): void {
  setCookie(c, REFRESH_COOKIE, token, {
    httpOnly: true,
    secure: isSecure(c),
    sameSite: "Lax",
    path: cookiePath(c),
    maxAge: REFRESH_MAX_AGE
  });
  setCookie(c, SESSION_HINT_COOKIE, "1", {
    secure: isSecure(c),
    sameSite: "Lax",
    path: "/",
    maxAge: REFRESH_MAX_AGE
  });
}

export function readRefreshCookie(c: Context<AppEnv>): string | undefined {
  return getCookie(c, REFRESH_COOKIE);
}

/** Clears the refresh cookie and the session hint together. */
export function clearRefreshCookie(c: Context<AppEnv>): void {
  deleteCookie(c, REFRESH_COOKIE, {
    secure: isSecure(c),
    sameSite: "Lax",
    path: cookiePath(c)
  });
  deleteCookie(c, SESSION_HINT_COOKIE, {
    secure: isSecure(c),
    sameSite: "Lax",
    path: "/"
  });
}
