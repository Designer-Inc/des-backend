import { AppError } from "./errors";

export type DesignAction = "approve" | "reject" | "hide" | "restore";
export type OrderAction = "approve" | "reject";
export type LoggedAction = "approved" | "rejected" | "hidden" | "restored";

export interface DesignDecisionInput {
  designStatus: string;
  /** Статус версії, до якої застосовується рішення. */
  versionStatus: string | null;
  action: DesignAction;
  reason?: string | null;
  designTitle?: string | null;
}

export interface DesignDecisionPlan {
  logAction: LoggedAction;
  designStatus: "published" | "rejected" | "hidden";
  /** Новий статус версії або `null`, якщо версія не змінюється (hide/restore). */
  versionStatus: "published" | "rejected" | null;
  reason: string | null;
  notification: { title: string; body: string };
}

function transitionError(message: string): AppError {
  return new AppError(409, "INVALID_STATUS_TRANSITION", message);
}

function requireReason(reason: string | null | undefined, message: string): string {
  const value = reason?.trim() ?? "";
  if (value.length === 0) {
    throw new AppError(422, "VALIDATION_ERROR", message, [{ field: "reason", message }]);
  }
  return value;
}

/**
 * FR-37: рішення модератора щодо дизайну.
 * - approve / reject: дизайн і версія мають чекати модерації; reject вимагає причину;
 * - hide: лише опублікований дизайн, причина обов'язкова;
 * - restore: лише прихований дизайн.
 */
export function planDesignDecision(input: DesignDecisionInput): DesignDecisionPlan {
  const name = input.designTitle?.trim() ? `«${input.designTitle.trim()}»` : "Ваш дизайн";

  switch (input.action) {
    case "approve":
      if (input.designStatus !== "pending_moderation" || input.versionStatus !== "pending_moderation") {
        throw transitionError("Схвалити можна лише дизайн, що очікує модерації");
      }
      return {
        logAction: "approved",
        designStatus: "published",
        versionStatus: "published",
        reason: null,
        notification: { title: "Дизайн опубліковано", body: `${name} схвалено й додано до каталогу` }
      };
    case "reject": {
      if (input.designStatus !== "pending_moderation" || input.versionStatus !== "pending_moderation") {
        throw transitionError("Відхилити можна лише дизайн, що очікує модерації");
      }
      const reason = requireReason(input.reason, "Вкажіть причину відхилення");
      return {
        logAction: "rejected",
        designStatus: "rejected",
        versionStatus: "rejected",
        reason,
        notification: { title: "Дизайн відхилено", body: `${name} відхилено: ${reason}` }
      };
    }
    case "hide": {
      if (input.designStatus !== "published") {
        throw transitionError("Приховати можна лише опублікований дизайн");
      }
      const reason = requireReason(input.reason, "Вкажіть причину приховування");
      return {
        logAction: "hidden",
        designStatus: "hidden",
        versionStatus: null,
        reason,
        notification: { title: "Дизайн приховано", body: `${name} приховано з каталогу: ${reason}` }
      };
    }
    case "restore":
      if (input.designStatus !== "hidden") {
        throw transitionError("Відновити можна лише прихований дизайн");
      }
      return {
        logAction: "restored",
        designStatus: "published",
        versionStatus: null,
        reason: null,
        notification: { title: "Дизайн відновлено", body: `${name} знову доступний у каталозі` }
      };
  }
}

export interface OrderDecisionPlan {
  logAction: "approved" | "rejected";
  toStatus: "in_production" | "refunded";
  reason: string | null;
}

/**
 * FR-39: схвалення переводить оплачене замовлення у виробництво,
 * відхилення скасовує його з поверненням коштів. Причина відхилення обов'язкова.
 */
export function planOrderDecision(
  status: string,
  action: OrderAction,
  reason?: string | null
): OrderDecisionPlan {
  if (status !== "on_moderation") {
    throw transitionError("Рішення можливе лише для замовлення на модерації");
  }
  if (action === "approve") {
    return { logAction: "approved", toStatus: "in_production", reason: null };
  }
  return {
    logAction: "rejected",
    toStatus: "refunded",
    reason: requireReason(reason, "Вкажіть причину відхилення")
  };
}

export type ReportAction = "dismiss" | "hide_design";

export interface ReportResolutionPlan {
  status: "resolved" | "dismissed";
  resolutionAction: "none" | "design_hidden";
  hideDesign: boolean;
}

/** FR-38: скаргу можна закрити лише поки вона відкрита або розглядається. */
export function planReportResolution(status: string, action: ReportAction): ReportResolutionPlan {
  if (!["open", "reviewing"].includes(status)) {
    throw new AppError(409, "CONFLICT", "Скаргу вже закрито");
  }
  return action === "dismiss"
    ? { status: "dismissed", resolutionAction: "none", hideDesign: false }
    : { status: "resolved", resolutionAction: "design_hidden", hideDesign: true };
}
