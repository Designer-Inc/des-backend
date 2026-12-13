import { z } from "zod";

export const bonusStatuses = ["accrued", "paid", "void"] as const;

export const bonusListQuery = z.object({
  status: z.enum(bonusStatuses).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20)
});

export interface BonusRow {
  id: string;
  order_item_id: string;
  author_id: string;
  design_id: string;
  amount_minor: number | string;
  percent: number | string;
  status: string;
  created_at: string;
  paid_at: string | null;
}

export interface BonusAuthor {
  id: string;
  full_name: string;
  email: string;
}

export interface BonusDesign {
  id: string;
  title: string | null;
}

export interface BonusOrderItem {
  id: string;
  order_id: string;
}

export interface BonusOrder {
  id: string;
  order_number: string;
}

export interface BonusContext {
  authors: Map<string, BonusAuthor>;
  designs: Map<string, BonusDesign>;
  orderItems: Map<string, BonusOrderItem>;
  orders: Map<string, BonusOrder>;
}

export function mapBonus(row: BonusRow, context: BonusContext) {
  const author = context.authors.get(row.author_id);
  const design = context.designs.get(row.design_id);
  const item = context.orderItems.get(row.order_item_id);
  const order = item ? context.orders.get(item.order_id) : undefined;

  return {
    id: row.id,
    orderItemId: row.order_item_id,
    amountMinor: Number(row.amount_minor),
    percent: Number(row.percent),
    status: row.status,
    createdAt: row.created_at,
    paidAt: row.paid_at,
    author: {
      id: row.author_id,
      fullName: author?.full_name ?? "",
      email: author?.email ?? ""
    },
    design: {
      id: row.design_id,
      title: design?.title ?? ""
    },
    order: order ? { id: order.id, orderNumber: order.order_number } : null
  };
}
