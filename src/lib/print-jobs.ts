import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Кожне замовлення в `in_production` мусить мати активний print job
 * (PRODUCT_SPEC 10.4). Повторний виклик безпечний: частковий unique index
 * на замовлення не дає створити другий job.
 */
export async function ensurePrintJob(
  admin: SupabaseClient,
  orderId: string
): Promise<void> {
  const { error } = await admin.from("print_jobs").insert({
    order_id: orderId,
    status: "queued"
  });
  if (error && error.code !== "23505") {
    console.error("Failed to queue print job", error);
  }
}
