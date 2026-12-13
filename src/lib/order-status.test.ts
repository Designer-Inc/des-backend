import { describe, expect, it } from "vitest";
import { canTransition } from "./order-status";

describe("order status machine", () => {
  it("allows the happy path", () => {
    expect(canTransition("paid", "in_production")).toBe(true);
    expect(canTransition("in_production", "ready_to_ship")).toBe(true);
    expect(canTransition("ready_to_ship", "shipped")).toBe(true);
    expect(canTransition("shipped", "delivered")).toBe(true);
  });

  it("allows moderation and refund branches", () => {
    expect(canTransition("paid", "on_moderation")).toBe(true);
    expect(canTransition("on_moderation", "in_production")).toBe(true);
    expect(canTransition("on_moderation", "refunded")).toBe(true);
    expect(canTransition("in_production", "refunded")).toBe(true);
  });

  it("forbids skipping and going backwards", () => {
    expect(canTransition("pending_payment", "in_production")).toBe(false);
    expect(canTransition("shipped", "cancelled")).toBe(false);
    expect(canTransition("delivered", "refunded")).toBe(false);
    expect(canTransition("pending_payment", "paid")).toBe(false);
    expect(canTransition("cancelled", "paid")).toBe(false);
  });
});
