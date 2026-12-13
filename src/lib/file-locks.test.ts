import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createFakeSupabase } from "../test/fake-supabase";
import { syncCanvasFiles } from "./file-locks";

describe("syncCanvasFiles", () => {
  it("replaces artwork rows with the files in the current canvas", async () => {
    const tables = {
      design_files: [
        { design_id: "d1", file_id: "old", role: "artwork" },
        { design_id: "d1", file_id: "print", role: "preview" }
      ]
    };
    await syncCanvasFiles(
      createFakeSupabase(tables) as unknown as SupabaseClient,
      "d1",
      { objects: [{ fileId: "f2" }, { fileId: "f2" }] }
    );

    expect(tables.design_files).toEqual([
      { design_id: "d1", file_id: "print", role: "preview" },
      expect.objectContaining({ design_id: "d1", file_id: "f2", role: "artwork" })
    ]);
  });

  it("clears artwork when the canvas has no files", async () => {
    const tables = {
      design_files: [{ design_id: "d1", file_id: "old", role: "artwork" }]
    };
    await syncCanvasFiles(
      createFakeSupabase(tables) as unknown as SupabaseClient,
      "d1",
      { objects: [] }
    );

    expect(tables.design_files).toEqual([]);
  });
});
