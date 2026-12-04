import { resolveDelivery } from "./delivery";

export interface ShipmentRow {
  id: string;
  order_id: string;
  provider: string;
  tracking_number: string;
  status: string;
  shipped_at: string | null;
  delivered_at: string | null;
  created_at: string;
}

export interface CreatedShipment {
  trackingNumber: string;
  raw: Record<string, unknown>;
}

export interface ShipmentInput {
  recipientName: string;
  recipientPhone: string;
  cityId: string;
  warehouseId: string;
  payerType: "recipient" | "sender";
  description?: string;
}

/**
 * Demo DeliveryProvider.createShipment (STUBS.md 2): the waybill number is
 * `DEMO-{orderNumber}`, so it is unique per order and easy to spot in tests.
 *
 * shortcut: Nova Poshta InternetDocument.save is not called until a test API
 * key exists; returns null when the city or delivery point is not valid.
 */
export function createDemoShipment(
  orderNumber: string,
  input: ShipmentInput
): CreatedShipment | null {
  const delivery = resolveDelivery(input.cityId, input.warehouseId);
  if (!delivery) return null;

  return {
    trackingNumber: `DEMO-${orderNumber}`,
    raw: {
      stub: true,
      recipientName: input.recipientName,
      recipientPhone: input.recipientPhone,
      cityId: input.cityId,
      warehouseId: input.warehouseId,
      warehouseName: delivery.warehouse?.name ?? null,
      deliveryMethod: delivery.method.id,
      payerType: input.payerType,
      description: input.description ?? null
    }
  };
}

export function mapShipment(row: ShipmentRow) {
  return {
    id: row.id,
    orderId: row.order_id,
    provider: row.provider,
    trackingNumber: row.tracking_number,
    status: row.status,
    shippedAt: row.shipped_at,
    deliveredAt: row.delivered_at,
    createdAt: row.created_at
  };
}
