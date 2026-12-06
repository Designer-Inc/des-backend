// Чиста логіка керування користувачами (FR-45): фільтри списку, правила
// зміни ролі/статусу й мапінг у AdminUser.
import { z } from "zod";
import { AppError } from "./errors";
import { fileUrl } from "./file-url";
import { permissionsForRole } from "./permissions";
import type { CompanyProfileDto } from "./company";
import type { UserRole, UserStatus } from "./types";

export const USER_COLUMNS = "id,email,full_name,phone,role,status,locale,avatar_file_id,created_at";

export interface AdminUserRow {
  id: string;
  email: string;
  full_name: string;
  phone: string | null;
  role: UserRole;
  status: UserStatus;
  locale: "uk" | "en";
  avatar_file_id: string | null;
  created_at: string;
}

export function mapAdminUser(
  row: AdminUserRow,
  company: CompanyProfileDto | null,
  counts: { orders: number; designs: number }
) {
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    phone: row.phone,
    role: row.role,
    status: row.status,
    locale: row.locale,
    avatarUrl: row.avatar_file_id ? fileUrl(row.avatar_file_id) : null,
    permissions: permissionsForRole(row.role),
    companyProfile: company,
    ordersCount: counts.orders,
    designsCount: counts.designs,
    createdAt: row.created_at
  };
}

const ROLES = ["customer", "moderator", "admin", "super_admin"] as const;
const STATUSES = ["active", "blocked", "deleted"] as const;

export const userListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).optional(),
  role: z.enum(ROLES).optional(),
  status: z.enum(STATUSES).optional()
});

/**
 * Фраза для пошуку користувача за email або імʼям. `searchTerms` з каталогу
 * вирізає крапку й двокрапку, а в email вони потрібні, тому тут окрема
 * очистка: прибираємо лише символи, що ламають PostgREST-фільтр (`, ( ) " \\`)
 * чи є шаблонами LIKE (`%`, `*`). `_` (шаблон «будь-який символ») заміняємо
 * на `%`, щоб пошук "john_doe" знаходив "john_doe" і не ламав запит.
 */
export function userSearchPhrase(query: string): string | null {
  const phrase = query
    .replace(/[\\,()"*%]/g, " ")
    .replace(/_/g, "%")
    .replace(/\s+/g, " ")
    .trim();
  return phrase.length > 0 ? phrase : null;
}

export const updateUserSchema = z
  .object({
    role: z.enum(ROLES).optional(),
    status: z.enum(["active", "blocked"]).optional(),
    reason: z.string().trim().max(500).optional()
  })
  .refine((value) => value.role !== undefined || value.status !== undefined, {
    message: "Provide role or status"
  });

export type UpdateUserInput = z.infer<typeof updateUserSchema>;

export interface UserChange {
  action: "user.role_change" | "user.block" | "user.unblock";
  before: { role?: UserRole; status?: UserStatus };
  after: { role?: UserRole; status?: UserStatus; reason?: string };
}

export interface UserUpdatePlan {
  /** Колонки для UPDATE; порожньо, якщо нічого не змінюється. */
  patch: { role?: UserRole; status?: "active" | "blocked" };
  changes: UserChange[];
}

/**
 * Правила FR-45 для PATCH /admin/users/{id}:
 *  - себе заблокувати не можна;
 *  - видалений акаунт не змінюється;
 *  - останнього активного адміна не можна ані заблокувати, ані понизити: це
 *    гарантує тригер БД prevent_last_admin_removal (застосунок лише перекладає
 *    його помилку на 409);
 *  - значення, що вже збігаються з поточними, ігноруються (повторний запит
 *    не пише зайвих рядків в аудит).
 */
export function planUserUpdate(
  actorId: string,
  target: { id: string; role: UserRole; status: UserStatus },
  input: UpdateUserInput
): UserUpdatePlan {
  if (target.status === "deleted") {
    throw new AppError(409, "CONFLICT", "Deleted account cannot be changed");
  }
  if (input.status === "blocked" && actorId === target.id) {
    throw new AppError(409, "CONFLICT", "You cannot block yourself");
  }

  const plan: UserUpdatePlan = { patch: {}, changes: [] };
  const reason = input.reason ? { reason: input.reason } : {};

  if (input.role !== undefined && input.role !== target.role) {
    plan.patch.role = input.role;
    plan.changes.push({
      action: "user.role_change",
      before: { role: target.role },
      after: { role: input.role, ...reason }
    });
  }
  if (input.status !== undefined && input.status !== target.status) {
    plan.patch.status = input.status;
    plan.changes.push({
      action: input.status === "blocked" ? "user.block" : "user.unblock",
      before: { status: target.status },
      after: { status: input.status, ...reason }
    });
  }
  return plan;
}

/** Помилка тригера prevent_last_admin_removal -> 409. */
export function isLastAdminError(error: { message?: string } | null | undefined): boolean {
  return /last active administrator/i.test(error?.message ?? "");
}
