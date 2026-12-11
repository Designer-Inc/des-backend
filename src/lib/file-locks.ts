import type { SupabaseClient } from "@supabase/supabase-js";
import { canvasFileIds } from "./design-canvas";

/**
 * Файли, на які посилається версія дизайну, не можна видаляти:
 * інакше друк зламається після замовлення (PRODUCT_SPEC 5.7).
 */
export async function lockCanvasFiles(
  admin: SupabaseClient,
  canvas: { objects?: Array<{ fileId?: string }> }
): Promise<void> {
  const ids = canvasFileIds(canvas);
  if (ids.length === 0) return;

  const { error } = await admin
    .from("files")
    .update({ locked_at: new Date().toISOString() })
    .in("id", ids)
    .is("locked_at", null);
  if (error) console.error("Failed to lock design files", error);
}
