import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicUser } from "../lib/types";

const session = vi.hoisted(() => ({ role: null as string | null, id: "u1" }));
const db = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>
}));

vi.mock("../middleware/auth", async () => {
  const actual = await vi.importActual<typeof import("../middleware/auth")>("../middleware/auth");
  return {
    ...actual,
    requireAuth: async (
      c: { set: (key: string, value: unknown) => void },
      next: () => Promise<void>
    ) => {
      if (!session.role) {
        const { AppError } = await import("../lib/errors");
        throw new AppError(401, "UNAUTHORIZED", "Missing access token");
      }
      c.set("user", { id: session.id, role: session.role } as Partial<PublicUser>);
      await next();
    }
  };
});

// Мінімальна підміна query builder Supabase: фільтри eq/is, select/insert/delete.
vi.mock("../lib/supabase", () => {
  type Row = Record<string, unknown>;
  function from(table: string) {
    const filters: ((row: Row) => boolean)[] = [];
    let mode: "select" | "insert" | "delete" = "select";
    let inserted: Row | null = null;
    let head = false;

    const rows = () => (db.tables[table] ??= []);
    const matched = () => rows().filter((row) => filters.every((f) => f(row)));

    const run = () => {
      if (mode === "insert") {
        const row = { id: crypto.randomUUID(), created_at: "2026-12-06T10:00:00Z", ...inserted };
        rows().push(row);
        return { data: [row] as Row[], count: 1 };
      }
      if (mode === "delete") {
        const keep = rows().filter((row) => !filters.every((f) => f(row)));
        db.tables[table] = keep;
        return { data: [] as Row[], count: 0 };
      }
      const found = matched();
      return { data: head ? null : found, count: found.length };
    };

    const builder: Record<string, unknown> = {
      select: (_columns?: string, options?: { head?: boolean }) => {
        head = Boolean(options?.head);
        return builder;
      },
      insert: (value: Row) => {
        mode = "insert";
        inserted = value;
        return builder;
      },
      delete: () => {
        mode = "delete";
        return builder;
      },
      eq: (column: string, value: unknown) => {
        filters.push((row) => row[column] === value);
        return builder;
      },
      is: (column: string, value: unknown) => {
        filters.push((row) => (row[column] ?? null) === value);
        return builder;
      },
      maybeSingle: async () => ({ data: run().data?.[0] ?? null, error: null }),
      single: async () => ({ data: run().data?.[0] ?? null, error: null }),
      // oxlint-disable-next-line unicorn/no-thenable -- builder Supabase awaitable
      then: (resolve: (value: unknown) => void) => {
        const result = run();
        resolve({ data: result.data, count: result.count, error: null });
      }
    };
    return builder;
  }
  return { adminClient: () => ({ from }) };
});

const { app } = await import("../app");
const { measurerFactory } = await import("./personalization");
const { toBase64 } = await import("../lib/base64");

const env = {
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_ANON_KEY: "anon",
  SUPABASE_SERVICE_ROLE_KEY: "service",
  PUBLIC_ASSETS_BASE_URL: "https://assets.test"
};

const LIST = "11111111-1111-4111-8111-111111111111";
const FILE = "22222222-2222-4222-8222-222222222222";
const DESIGN = "33333333-3333-4333-8333-333333333333";

function call(method: string, path: string, body?: unknown) {
  return app.request(
    path,
    {
      method,
      ...(body === undefined
        ? {}
        : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    },
    env
  );
}

function listFile(text: string, overrides: Record<string, unknown> = {}) {
  return {
    id: FILE,
    owner_id: "u1",
    kind: "personalization_list",
    status: "ready",
    original_name: "names.csv",
    metadata: { dataBase64: toBase64(new TextEncoder().encode(text)) },
    ...overrides
  };
}

function names(count: number): string {
  return ["Ім'я", ...Array.from({ length: count }, (_, i) => `Учасник ${i + 1}`)].join("\n");
}

beforeEach(() => {
  session.role = "customer";
  session.id = "u1";
  db.tables = { files: [], personalization_lists: [], order_items: [], designs: [] };
  measurerFactory.create = () => async (text) => [...text].length * 0.5;
});

describe("auth and validation", () => {
  it.each([
    ["POST", "/personalization/lists", { fileId: FILE }],
    ["GET", `/personalization/lists/${LIST}`],
    ["DELETE", `/personalization/lists/${LIST}`],
    ["POST", `/personalization/lists/${LIST}/validate`, { designId: DESIGN, textElementId: "t" }],
    ["GET", `/uploads/${FILE}`]
  ] as [string, string, unknown?][])("rejects anonymous %s %s", async (method, path, body) => {
    session.role = null;
    expect((await call(method, path, body)).status).toBe(401);
  });

  it("validates request bodies", async () => {
    expect((await call("POST", "/personalization/lists", { fileId: "nope" })).status).toBe(422);
    expect(
      (await call("POST", `/personalization/lists/${LIST}/validate`, { designId: DESIGN })).status
    ).toBe(422);
  });

  it("treats a malformed list id as not found", async () => {
    expect((await call("GET", "/personalization/lists/not-a-uuid")).status).toBe(404);
  });
});

describe("uploads of personalization lists", () => {
  const ticket = (mimeType: string) =>
    call("POST", "/uploads", { kind: "personalization_list", filename: "n", mimeType, sizeBytes: 100 });

  it("rejects images as list uploads before creating a ticket", async () => {
    expect((await ticket("image/png")).status).toBe(415);
    expect(db.tables.files).toHaveLength(0);
  });

  it("accepts csv and xlsx mime types", async () => {
    for (const mime of [
      "text/csv",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    ]) {
      expect((await ticket(mime)).status).toBe(201);
    }
    expect(db.tables.files).toHaveLength(2);
  });

  it("shows an upload to its owner only", async () => {
    db.tables.files!.push(listFile("x", { status: "pending" }));
    expect((await call("GET", `/uploads/${FILE}`)).status).toBe(200);
    session.id = "u2";
    expect((await call("GET", `/uploads/${FILE}`)).status).toBe(404);
  });
});

describe("POST /personalization/lists", () => {
  it("parses a CSV into a parsed list", async () => {
    db.tables.files!.push(listFile("Ім'я\nАндрій\nОлена\nІван"));
    const response = await call("POST", "/personalization/lists", { fileId: FILE });
    expect(response.status).toBe(201);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      fileName: "names.csv",
      names: ["Андрій", "Олена", "Іван"],
      rowCount: 3,
      status: "parsed",
      errors: []
    });
    expect(db.tables.personalization_lists).toHaveLength(1);
    expect(db.tables.personalization_lists![0]).toMatchObject({ user_id: "u1", file_id: FILE });
  });

  it("stores a list with blank rows as invalid and reports row numbers", async () => {
    db.tables.files!.push(listFile("Андрій\n\nОлена"));
    const response = await call("POST", "/personalization/lists", { fileId: FILE });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      status: "invalid",
      names: ["Андрій", "Олена"],
      errors: [{ row: 2, message: "Порожній рядок" }]
    });
  });

  it("accepts exactly 500 names and rejects 501 with 413", async () => {
    db.tables.files!.push(listFile(names(500)));
    expect((await call("POST", "/personalization/lists", { fileId: FILE })).status).toBe(201);

    db.tables.files = [listFile(names(501))];
    const response = await call("POST", "/personalization/lists", { fileId: FILE });
    expect(response.status).toBe(413);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "PAYLOAD_TOO_LARGE"
    );
  });

  it("returns 422 when the file has no names", async () => {
    db.tables.files!.push(listFile("Ім'я\n"));
    const response = await call("POST", "/personalization/lists", { fileId: FILE });
    expect(response.status).toBe(422);
  });

  it("returns 422 for unreadable binary content", async () => {
    db.tables.files!.push({
      ...listFile(""),
      metadata: { dataBase64: toBase64(new Uint8Array([0, 1, 2, 3])) }
    });
    expect((await call("POST", "/personalization/lists", { fileId: FILE })).status).toBe(422);
  });

  it("hides other people's files and rejects files of the wrong kind", async () => {
    db.tables.files!.push(listFile("Андрій", { owner_id: "someone-else" }));
    expect((await call("POST", "/personalization/lists", { fileId: FILE })).status).toBe(404);

    db.tables.files = [listFile("Андрій", { kind: "artwork" })];
    expect((await call("POST", "/personalization/lists", { fileId: FILE })).status).toBe(422);

    db.tables.files = [listFile("Андрій", { status: "pending" })];
    expect((await call("POST", "/personalization/lists", { fileId: FILE })).status).toBe(422);
  });
});

function seedList(userId = "u1") {
  db.tables.files!.push(listFile("x"));
  db.tables.personalization_lists!.push({
    id: LIST,
    user_id: userId,
    file_id: FILE,
    names: ["Андрій", "Костянтин-Олександр"],
    row_count: 2,
    status: "parsed",
    errors: [],
    created_at: "2026-12-06T10:00:00Z"
  });
}

describe("GET and DELETE /personalization/lists/:listId", () => {
  it("returns the owner's list", async () => {
    seedList();
    const response = await call("GET", `/personalization/lists/${LIST}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: LIST, fileName: "names.csv", rowCount: 2 });
  });

  it("returns 404 to strangers and 200 to staff", async () => {
    seedList("someone-else");
    expect((await call("GET", `/personalization/lists/${LIST}`)).status).toBe(404);
    session.role = "moderator";
    expect((await call("GET", `/personalization/lists/${LIST}`)).status).toBe(200);
  });

  it("deletes an unused list", async () => {
    seedList();
    expect((await call("DELETE", `/personalization/lists/${LIST}`)).status).toBe(204);
    expect(db.tables.personalization_lists).toHaveLength(0);
  });

  it("refuses to delete a list used in an order", async () => {
    seedList();
    db.tables.order_items!.push({ id: "oi1", personalization_list_id: LIST });
    const response = await call("DELETE", `/personalization/lists/${LIST}`);
    expect(response.status).toBe(409);
    expect(db.tables.personalization_lists).toHaveLength(1);
  });

  it("does not let staff delete another user's list", async () => {
    seedList("someone-else");
    session.role = "admin";
    expect((await call("DELETE", `/personalization/lists/${LIST}`)).status).toBe(404);
  });
});

describe("POST /personalization/lists/:listId/validate", () => {
  function seedDesign(overrides: Record<string, unknown> = {}, fontSize = 40) {
    db.tables.designs!.push({
      id: DESIGN,
      author_id: "u1",
      status: "draft",
      deleted_at: null,
      canvas: {
        pxPerMm: 3.7795,
        objects: [
          { type: "textbox", id: "txt", fontFamily: "inter", fontSize, fontWeight: 700, width: 400 },
          { type: "image", id: "img" }
        ]
      },
      ...overrides
    });
  }

  it("returns fits and the longest name", async () => {
    seedList();
    seedDesign();
    const response = await call("POST", `/personalization/lists/${LIST}/validate`, {
      designId: DESIGN,
      textElementId: "txt"
    });
    expect(response.status).toBe(200);
    // 19 символів * 0.5 * 40 = 380 px < 400 px
    expect(await response.json()).toMatchObject({
      fits: true,
      longestName: "Костянтин-Олександр",
      overflowNames: []
    });
  });

  it("recommends a smaller font when the longest name overflows", async () => {
    seedList();
    seedDesign({}, 80);
    const response = await call("POST", `/personalization/lists/${LIST}/validate`, {
      designId: DESIGN,
      textElementId: "txt"
    });
    const body = (await response.json()) as {
      fits: boolean;
      recommendedFontSizePt: number;
      overflowNames: string[];
      message: string;
    };
    expect(body.fits).toBe(false);
    expect(body.overflowNames).toEqual(["Костянтин-Олександр"]);
    expect(body.recommendedFontSizePt).toBeGreaterThanOrEqual(8);
    // 80 px при 3.7795 px/мм це ≈60 pt, а рекомендація має бути меншою.
    expect(body.recommendedFontSizePt).toBeLessThan(60);
    expect(body.message).toContain("Зменште");
  });

  it("returns 422 for a missing or non-text element and 404 for unknown designs", async () => {
    seedList();
    seedDesign();
    for (const textElementId of ["missing", "img"]) {
      const response = await call("POST", `/personalization/lists/${LIST}/validate`, {
        designId: DESIGN,
        textElementId
      });
      expect(response.status).toBe(422);
    }
    const unknown = await call("POST", `/personalization/lists/${LIST}/validate`, {
      designId: "44444444-4444-4444-8444-444444444444",
      textElementId: "txt"
    });
    expect(unknown.status).toBe(404);
  });

  it("hides someone else's unpublished design but allows published ones", async () => {
    seedList();
    seedDesign({ author_id: "someone-else", status: "draft" });
    const body = { designId: DESIGN, textElementId: "txt" };
    expect((await call("POST", `/personalization/lists/${LIST}/validate`, body)).status).toBe(404);

    db.tables.designs![0]!.status = "published";
    expect((await call("POST", `/personalization/lists/${LIST}/validate`, body)).status).toBe(200);
  });

  it("answers 422 when the element has a font the server does not know", async () => {
    seedList();
    seedDesign();
    measurerFactory.create = () => async () => {
      throw new Error("FONT_NOT_FOUND");
    };
    const response = await call("POST", `/personalization/lists/${LIST}/validate`, {
      designId: DESIGN,
      textElementId: "txt"
    });
    expect(response.status).toBe(422);
  });
});
