import type { SupabaseClient } from "@supabase/supabase-js";
import { canvasFileIds } from "./design-canvas";

/**
 * `design_files` має відповідати поточному canvas: інакше fork опублікованого
 * дизайну успадкує файли, яких у макеті вже немає, і не пройде перевірку.
 */
export async function syncCanvasFiles(
  admin: SupabaseClient,
  designId: string,
  canvas: { objects?: Array<{ fileId?: string }> }
): Promise<void> {
  const ids = canvasFileIds(canvas);
  const { data: currentRows, error: readError } = await admin
    .from("design_files")
    .select("file_id")
    .eq("design_id", designId)
    .eq("role", "artwork");
  if (readError) {
    console.error("Failed to read design files", readError);
    return;
  }
  const current = new Set(
    ((currentRows ?? []) as Array<{ file_id: string }>).map((row) => row.file_id)
  );

  // Insert first: a failed insert must not leave the design without its files.
  const missing = ids.filter((fileId) => !current.has(fileId));
  if (missing.length > 0) {
    const { error } = await admin.from("design_files").insert(
      missing.map((fileId) => ({ design_id: designId, file_id: fileId, role: "artwork" }))
    );
    if (error && error.code !== "23505") {
      console.error("Failed to sync design files", error);
      return;
    }
  }

  const stale = [...current].filter((fileId) => !ids.includes(fileId));
  if (stale.length > 0) {
    const { error } = await admin
      .from("design_files")
      .delete()
      .eq("design_id", designId)
      .eq("role", "artwork")
      .in("file_id", stale);
    if (error) console.error("Failed to remove stale design files", error);
  }
}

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
