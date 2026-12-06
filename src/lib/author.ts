// Кабінет автора (FR-33): статистика й винагорода.
export interface AuthorStatsRow {
  designs: number | string;
  published_designs: number | string;
  total_views: number | string;
  total_orders: number | string;
  total_copies: number | string;
  accrued_minor: number | string;
  paid_minor: number | string;
}

const n = (value: number | string | null | undefined): number => Number(value ?? 0);

export function mapAuthorStats(row: AuthorStatsRow | null | undefined) {
  return {
    designs: n(row?.designs),
    publishedDesigns: n(row?.published_designs),
    totalViews: n(row?.total_views),
    totalOrders: n(row?.total_orders),
    totalCopies: n(row?.total_copies),
    accruedMinor: n(row?.accrued_minor),
    paidMinor: n(row?.paid_minor)
  };
}

/** Валюта винагороди: у MVP усі суми в гривні (NFR-43: інші валюти додаються конфігурацією). */
export const EARNINGS_CURRENCY = "UAH";

/** Скільки останніх нарахувань віддаємо в `items`. Контракт без пагінації, підсумки рахуються по всіх. */
export const EARNINGS_ITEMS_LIMIT = 200;

export interface BonusRow {
  design_id: string;
  amount_minor: number;
  status: "accrued" | "paid" | "void";
  created_at: string;
  design: { title: string | null } | null;
}

export const BONUS_COLUMNS = "design_id,amount_minor,status,created_at,design:designs(title)";

export function mapEarnings(stats: AuthorStatsRow | null | undefined, rows: BonusRow[]) {
  const { accruedMinor, paidMinor } = mapAuthorStats(stats);
  return {
    currency: EARNINGS_CURRENCY,
    accruedMinor,
    paidMinor,
    pendingMinor: accruedMinor - paidMinor,
    items: rows.map((row) => ({
      designId: row.design_id,
      designTitle: row.design?.title ?? "",
      amountMinor: row.amount_minor,
      status: row.status,
      createdAt: row.created_at
    }))
  };
}

/** Службове імʼя для знеособленого акаунта в Supabase Auth: email має лишитися унікальним. */
export function deletedAuthEmail(userId: string): string {
  return `deleted-${userId}@deleted.invalid`;
}

/** Бан на ~100 років: Supabase Auth приймає лише тривалість, "назавжди" немає. */
export const AUTH_BAN_DURATION = "876000h";
