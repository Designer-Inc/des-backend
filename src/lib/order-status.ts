export type OrderStatus =
  | "pending_payment"
  | "paid"
  | "on_moderation"
  | "in_production"
  | "ready_to_ship"
  | "shipped"
  | "delivered"
  | "cancelled"
  | "refunded";

// PRODUCT_SPEC 5.4 / 6.2. Admin may only move orders forward along this graph.
const TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  pending_payment: ["paid", "cancelled"],
  paid: ["on_moderation", "in_production", "refunded"],
  on_moderation: ["in_production", "refunded"],
  in_production: ["ready_to_ship", "refunded"],
  ready_to_ship: ["shipped"],
  shipped: ["delivered"],
  delivered: [],
  cancelled: [],
  refunded: []
};

export function canTransition(from: string, to: string): boolean {
  return (TRANSITIONS[from as OrderStatus] ?? []).includes(to as OrderStatus);
}
