import type { SupabaseClient } from "@supabase/supabase-js";
import { discountMinor } from "./pricing";

/**
 * Кореневий автор у ланцюжку `forked_from_id` (PRODUCT_SPEC 5.3).
 * Ланцюжок обмежений 50 кроками, щоб цикл у даних не повісив запит.
 */
export async function rootAuthorId(
  admin: SupabaseClient,
  designId: string
): Promise<string | null> {
  let current: string | null = designId;
  let author: string | null = null;

  for (let step = 0; step < 50 && current; step += 1) {
    const { data, error } = await admin
      .from("designs")
      .select("author_id,forked_from_id")
      .eq("id", current)
      .maybeSingle();
    if (error) {
      console.error("Failed to resolve design root", error);
      return author;
    }
    if (!data) return author;

    const row = data as unknown as {
      author_id: string;
      forked_from_id: string | null;
    };
    author = row.author_id;
    current = row.forked_from_id;
  }

  return author;
}

/** Винагорода 0, якщо покупець і є кореневим автором (PRODUCT_SPEC 5.3). */
export function bonusForLine(
  rootAuthorId: string | null,
  buyerId: string,
  lineTotalMinor: number,
  percent: number
): number {
  if (!rootAuthorId || rootAuthorId === buyerId) return 0;
  return discountMinor(lineTotalMinor, percent);
}
