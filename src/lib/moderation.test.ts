import { describe, expect, it } from "vitest";
import { AppError } from "./errors";
import { canvasDpiInfo } from "./dpi";
import {
  planDesignDecision,
  planOrderDecision,
  planReportResolution
} from "./moderation";

function catchError(fn: () => unknown): AppError {
  try {
    fn();
  } catch (error) {
    return error as AppError;
  }
  throw new Error("expected AppError");
}

const pending = { designStatus: "pending_moderation", versionStatus: "pending_moderation" };

describe("planDesignDecision", () => {
  it("approves a pending design and publishes its version", () => {
    const plan = planDesignDecision({ ...pending, action: "approve", designTitle: "Кіт" });
    expect(plan.designStatus).toBe("published");
    expect(plan.versionStatus).toBe("published");
    expect(plan.logAction).toBe("approved");
    expect(plan.notification.body).toContain("«Кіт»");
  });

  it("rejects with a mandatory reason and passes the reason on", () => {
    const plan = planDesignDecision({ ...pending, action: "reject", reason: "  Чужий логотип " });
    expect(plan.designStatus).toBe("rejected");
    expect(plan.versionStatus).toBe("rejected");
    expect(plan.reason).toBe("Чужий логотип");
    expect(plan.notification.body).toContain("Чужий логотип");
  });

  it.each([undefined, null, "", "   "])("returns 422 for a reject reason %j", (reason) => {
    const error = catchError(() => planDesignDecision({ ...pending, action: "reject", reason }));
    expect(error.status).toBe(422);
    expect(error.details?.[0]?.field).toBe("reason");
  });

  it.each(["published", "rejected", "hidden", "draft"])(
    "refuses to approve a design in status %s",
    (designStatus) => {
      const error = catchError(() =>
        planDesignDecision({ designStatus, versionStatus: "pending_moderation", action: "approve" })
      );
      expect(error.status).toBe(409);
      expect(error.code).toBe("INVALID_STATUS_TRANSITION");
    }
  );

  it("refuses to approve when the version is no longer pending", () => {
    const error = catchError(() =>
      planDesignDecision({
        designStatus: "pending_moderation",
        versionStatus: "rejected",
        action: "approve"
      })
    );
    expect(error.status).toBe(409);
  });

  it("hides only a published design and requires a reason", () => {
    const plan = planDesignDecision({
      designStatus: "published",
      versionStatus: "published",
      action: "hide",
      reason: "Скарга підтверджена"
    });
    expect(plan.designStatus).toBe("hidden");
    expect(plan.versionStatus).toBeNull();
    expect(plan.logAction).toBe("hidden");

    expect(
      catchError(() =>
        planDesignDecision({ designStatus: "published", versionStatus: "published", action: "hide" })
      ).status
    ).toBe(422);
    expect(
      catchError(() =>
        planDesignDecision({ ...pending, action: "hide", reason: "x" })
      ).status
    ).toBe(409);
  });

  it("restores only a hidden design", () => {
    const plan = planDesignDecision({
      designStatus: "hidden",
      versionStatus: "published",
      action: "restore"
    });
    expect(plan.designStatus).toBe("published");
    expect(plan.logAction).toBe("restored");
    expect(
      catchError(() =>
        planDesignDecision({ designStatus: "published", versionStatus: "published", action: "restore" })
      ).status
    ).toBe(409);
  });
});

describe("planOrderDecision", () => {
  it("sends an approved order to production", () => {
    expect(planOrderDecision("on_moderation", "approve")).toEqual({
      logAction: "approved",
      toStatus: "in_production",
      reason: null
    });
  });

  it("refunds a rejected order and needs a reason", () => {
    expect(planOrderDecision("on_moderation", "reject", " Макет не підходить ")).toEqual({
      logAction: "rejected",
      toStatus: "refunded",
      reason: "Макет не підходить"
    });
    expect(catchError(() => planOrderDecision("on_moderation", "reject")).status).toBe(422);
  });

  it.each(["paid", "in_production", "refunded", "cancelled", "pending_payment"])(
    "returns 409 for status %s",
    (status) => {
      expect(catchError(() => planOrderDecision(status, "approve")).code).toBe(
        "INVALID_STATUS_TRANSITION"
      );
    }
  );
});

describe("planReportResolution", () => {
  it("dismisses without touching the design", () => {
    expect(planReportResolution("open", "dismiss")).toEqual({
      status: "dismissed",
      resolutionAction: "none",
      hideDesign: false
    });
  });

  it("resolves by hiding the design", () => {
    expect(planReportResolution("reviewing", "hide_design")).toEqual({
      status: "resolved",
      resolutionAction: "design_hidden",
      hideDesign: true
    });
  });

  it.each(["resolved", "dismissed"])("returns 409 for an already %s report", (status) => {
    expect(catchError(() => planReportResolution(status, "dismiss")).status).toBe(409);
  });
});

describe("canvasDpiInfo", () => {
  const files = new Map([
    ["a", { widthPx: 3000, heightPx: 2000 }],
    ["b", { widthPx: 600, heightPx: 600 }]
  ]);

  it("returns the DPI of every image and the lowest one", () => {
    // 1 px на мм: зображення a друкується шириною 200 мм, b - 100 мм
    const info = canvasDpiInfo(
      [
        { type: "image", fileId: "a", width: 200, scaleX: 1 },
        { type: "image", fileId: "b", width: 100, scaleX: 1 },
        { type: "textbox" }
      ],
      1,
      files
    );
    expect(info.images).toEqual([
      { fileId: "a", widthPx: 3000, heightPx: 2000, dpi: 381 },
      { fileId: "b", widthPx: 600, heightPx: 600, dpi: 152 }
    ]);
    expect(info.minDpi).toBe(152);
  });

  it("uses the scale when computing the printed width", () => {
    const info = canvasDpiInfo([{ type: "image", fileId: "a", width: 100, scaleX: 2 }], 1, files);
    expect(info.images[0]?.dpi).toBe(381);
  });

  it("is empty without images or without known files", () => {
    expect(canvasDpiInfo([{ type: "textbox" }], 1, files)).toEqual({ minDpi: 0, images: [] });
    expect(canvasDpiInfo([{ type: "image", fileId: "zzz", width: 10 }], 1, files).images).toEqual([]);
  });
});
