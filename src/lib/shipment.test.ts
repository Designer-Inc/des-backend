import { describe, expect, it } from "vitest";
import { createDemoShipment, mapShipment } from "./shipment";

const input = {
  recipientName: "Олена Коваль",
  recipientPhone: "+380501112233",
  cityId: "city-kyiv",
  warehouseId: "city-kyiv-branch-1",
  payerType: "recipient" as const
};

describe("demo shipment", () => {
  it("issues a DEMO waybill for a known warehouse", () => {
    const shipment = createDemoShipment("ORD-20261204-000042", input);
    expect(shipment?.trackingNumber).toBe("DEMO-ORD-20261204-000042");
    expect(shipment?.raw).toMatchObject({ stub: true, warehouseName: "Відділення №1" });
  });

  it("rejects a warehouse from another city", () => {
    expect(
      createDemoShipment("ORD-20261204-000042", { ...input, cityId: "city-lviv" })
    ).toBeNull();
  });

  it("maps the row to the contract shape", () => {
    expect(
      mapShipment({
        id: "s1",
        order_id: "o1",
        provider: "nova_poshta",
        tracking_number: "DEMO-1",
        status: "created",
        shipped_at: "2026-12-04T10:00:00Z",
        delivered_at: null,
        created_at: "2026-12-04T10:00:00Z"
      })
    ).toEqual({
      id: "s1",
      orderId: "o1",
      provider: "nova_poshta",
      trackingNumber: "DEMO-1",
      status: "created",
      shippedAt: "2026-12-04T10:00:00Z",
      deliveredAt: null,
      createdAt: "2026-12-04T10:00:00Z"
    });
  });
});

describe("demo waybill for typed addresses", () => {
  it("issues a waybill for courier delivery to a typed city", () => {
    const shipment = createDemoShipment("D-2", {
      ...input,
      cityId: "custom:Бровари",
      warehouseId: "courier"
    });

    expect(shipment?.trackingNumber).toBe("DEMO-D-2");
    expect(shipment?.raw).toMatchObject({ deliveryMethod: "courier", warehouseName: null });
  });
});

describe("demo waybill for seed orders", () => {
  it("accepts the wh-N branch id used by the des-docs seed", () => {
    const shipment = createDemoShipment("D-0001", { ...input, warehouseId: "wh-1" });

    expect(shipment?.trackingNumber).toBe("DEMO-D-0001");
    expect(shipment?.raw).toMatchObject({ deliveryMethod: "branch" });
  });

  it("still rejects an unknown id", () => {
    expect(createDemoShipment("D-0001", { ...input, warehouseId: "wh-0" })).toBeNull();
  });
});
