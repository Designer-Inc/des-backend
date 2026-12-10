import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicUser } from "../lib/types";
import type { Tables } from "../test/fake-supabase";

const session = vi.hoisted(() => ({ role: null as string | null, id: "u1" }));
const state = vi.hoisted(() => ({ tables: {} as Tables, pdfFails: false, renders: 0 }));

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

vi.mock("../lib/supabase", async () => {
  const { createFakeSupabase } = await import("../test/fake-supabase");
  return {
    adminClient: () =>
      createFakeSupabase(state.tables, {
        onInsert: {
          invoices: (row) => ({ number: `INV-2026-${String(state.tables.invoices!.length + 1).padStart(6, "0")}`, pdf_file_id: null, paid_at: null, ...row })
        }
      })
  };
});

vi.mock("../lib/invoice-pdf", async () => {
  const actual = await vi.importActual<typeof import("../lib/invoice-pdf")>("../lib/invoice-pdf");
  return {
    ...actual,
    loadInvoiceFonts: async () => {
      if (state.pdfFails) throw new Error("FONT_FETCH_500");
      return { regular: new Uint8Array([1]), bold: new Uint8Array([2]) };
    },
    renderInvoicePdf: async () => {
      state.renders += 1;
      return new TextEncoder().encode("%PDF-1.7 fake");
    }
  };
});

const { app } = await import("../app");

const env = {
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_ANON_KEY: "anon",
  SUPABASE_SERVICE_ROLE_KEY: "service",
  PUBLIC_ASSETS_BASE_URL: "https://assets.test"
};

const ORDER = "11111111-1111-4111-8111-111111111111";
const INVOICE = "22222222-2222-4222-8222-222222222222";
const KEY = "33333333-3333-4333-8333-333333333333";

function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  return app.request(
    path,
    {
      method,
      redirect: "manual",
      headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) })
    },
    env
  );
}

const issue = (body?: unknown, key = KEY) =>
  call("POST", `/orders/${ORDER}/invoice`, body, { "Idempotency-Key": key });

function seedOrder(overrides: Record<string, unknown> = {}) {
  state.tables.orders!.push({
    id: ORDER,
    user_id: "u1",
    order_number: "DZ-20261206-AAAA1111",
    status: "pending_payment",
    payment_method: "bank_transfer",
    subtotal_minor: 1000000,
    discount_minor: 50000,
    delivery_cost_minor: 9000,
    total_minor: 959000,
    currency: "UAH",
    ...overrides
  });
}

function seedCompany(userId = "u1") {
  state.tables.company_profiles!.push({
    user_id: userId,
    company_name: "Принт",
    legal_name: "ТОВ Принт",
    tax_id: "12345678",
    iban: "UA213223130000026007233566001",
    bank_name: "Банк",
    legal_address: "Київ",
    contact_name: "Андрій",
    contact_phone: "+380501112233",
    contact_email: "a@example.com",
    is_verified: false,
    updated_at: "2026-12-06T10:00:00Z"
  });
}

function seedInvoice(overrides: Record<string, unknown> = {}) {
  state.tables.invoices!.push({
    id: INVOICE,
    order_id: ORDER,
    number: "INV-2026-000001",
    status: "issued",
    total_minor: 959000,
    currency: "UAH",
    issued_at: "2026-12-06T10:00:00Z",
    due_at: "2026-12-09T10:00:00Z",
    paid_at: null,
    pdf_file_id: null,
    company_snapshot: {
      legalName: "ТОВ Принт",
      companyName: "Принт",
      taxId: "12345678",
      iban: "UA213223130000026007233566001",
      bankName: "Банк",
      legalAddress: "Київ",
      contactName: "Андрій",
      contactPhone: "+380501112233",
      contactEmail: "a@example.com"
    },
    ...overrides
  });
}

beforeEach(() => {
  session.role = "customer";
  session.id = "u1";
  state.pdfFails = false;
  state.renders = 0;
  state.tables = {
    orders: [],
    order_items: [
      {
        order_id: ORDER,
        position: 1,
        product_name: "Футболка",
        variant_name: "Чорний / M",
        quantity: 10,
        unit_price_minor: 100000,
        discount_percent: 0,
        line_total_minor: 1000000,
        is_sample: false
      }
    ],
    invoices: [],
    company_profiles: [],
    files: [],
    notifications: [],
    idempotency_keys: []
  };
});

describe("auth and validation", () => {
  it.each([
    ["POST", `/orders/${ORDER}/invoice`],
    ["GET", `/orders/${ORDER}/invoice`],
    ["GET", `/invoices/${INVOICE}/pdf`]
  ])("rejects anonymous %s %s", async (method, path) => {
    session.role = null;
    expect((await call(method, path)).status).toBe(401);
  });

  it("requires an Idempotency-Key and a valid body", async () => {
    seedOrder();
    expect((await call("POST", `/orders/${ORDER}/invoice`, {})).status).toBe(422);
    expect((await issue({ dueInDays: 0 })).status).toBe(422);
    expect((await issue({ dueInDays: 31 })).status).toBe(422);
    expect((await issue({ dueInDays: 2.5 })).status).toBe(422);
    expect((await issue("{oops")).status).toBe(400);
  });

  it("treats malformed ids as not found", async () => {
    expect((await call("GET", "/orders/nope/invoice")).status).toBe(404);
    expect((await call("GET", "/invoices/nope/pdf")).status).toBe(404);
  });
});

describe("POST /orders/:orderId/invoice", () => {
  it("issues an invoice with the default 3-day term and a PDF", async () => {
    seedOrder();
    seedCompany();
    const response = await issue();
    expect(response.status).toBe(201);
    const body = (await response.json()) as Record<string, string | number | null>;
    expect(body).toMatchObject({
      orderId: ORDER,
      status: "issued",
      totalMinor: 959000,
      currency: "UAH"
    });
    expect(String(body.number)).toMatch(/^INV-2026-/);
    const days =
      (new Date(String(body.dueAt)).getTime() - new Date(String(body.issuedAt)).getTime()) /
      86_400_000;
    expect(days).toBe(3);
    expect(String(body.pdfUrl)).toMatch(/^\/api\/files\//);

    expect(state.tables.files).toHaveLength(1);
    expect(state.tables.files![0]).toMatchObject({
      kind: "invoice",
      mime_type: "application/pdf",
      owner_id: "u1"
    });
    expect(state.tables.invoices![0]!.company_snapshot).toMatchObject({ legalName: "ТОВ Принт" });
    expect(state.tables.notifications).toHaveLength(1);
  });

  it("honours dueInDays", async () => {
    seedOrder();
    seedCompany();
    const body = (await (await issue({ dueInDays: 10 })).json()) as { issuedAt: string; dueAt: string };
    expect((new Date(body.dueAt).getTime() - new Date(body.issuedAt).getTime()) / 86_400_000).toBe(10);
  });

  it("replays the stored response for the same key and rejects a changed body", async () => {
    seedOrder();
    seedCompany();
    const first = (await (await issue()).json()) as { id: string };
    const replay = await issue();
    expect(replay.status).toBe(201);
    expect(((await replay.json()) as { id: string }).id).toBe(first.id);
    expect(state.tables.invoices).toHaveLength(1);
    expect((await issue({ dueInDays: 7 })).status).toBe(409);
  });

  it("rejects a second invoice for the same order under another key", async () => {
    seedOrder();
    seedCompany();
    await issue();
    const response = await issue(undefined, "44444444-4444-4444-8444-444444444444");
    expect(response.status).toBe(409);
  });

  it("returns COMPANY_PROFILE_INCOMPLETE without company details", async () => {
    seedOrder();
    const response = await issue();
    expect(response.status).toBe(422);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "COMPANY_PROFILE_INCOMPLETE"
    );
    expect(state.tables.invoices).toHaveLength(0);
  });

  it("only issues for the owner's bank-transfer order awaiting payment", async () => {
    seedCompany();
    seedOrder({ user_id: "someone-else" });
    expect((await issue()).status).toBe(404);

    state.tables.orders = [];
    seedOrder({ payment_method: "card" });
    expect((await issue(undefined, "55555555-5555-4555-8555-555555555555")).status).toBe(422);

    state.tables.orders = [];
    seedOrder({ status: "cancelled" });
    expect((await issue(undefined, "66666666-6666-4666-8666-666666666666")).status).toBe(409);
  });

  it("does not let staff issue invoices for customers", async () => {
    seedOrder({ user_id: "someone-else" });
    session.role = "admin";
    expect((await issue()).status).toBe(404);
  });

  it("keeps the invoice when the PDF cannot be built", async () => {
    seedOrder();
    seedCompany();
    state.pdfFails = true;
    const response = await issue();
    expect(response.status).toBe(201);
    expect(((await response.json()) as { pdfUrl: unknown }).pdfUrl).toBeNull();
    expect(state.tables.invoices).toHaveLength(1);
    expect(state.tables.files).toHaveLength(0);
  });
});

describe("GET /orders/:orderId/invoice", () => {
  it("returns the owner's invoice, also to staff, and 404 to strangers", async () => {
    seedOrder();
    seedInvoice();
    expect((await call("GET", `/orders/${ORDER}/invoice`)).status).toBe(200);
    session.role = "admin";
    session.id = "admin1";
    const staff = await call("GET", `/orders/${ORDER}/invoice`);
    expect(staff.status).toBe(200);
    expect(JSON.stringify(await staff.json())).not.toContain("company_snapshot");
    session.role = "customer";
    session.id = "u2";
    expect((await call("GET", `/orders/${ORDER}/invoice`)).status).toBe(404);
  });

  it("returns 404 when no invoice exists", async () => {
    seedOrder();
    expect((await call("GET", `/orders/${ORDER}/invoice`)).status).toBe(404);
  });
});

describe("GET /invoices/:invoiceId/pdf", () => {
  it("redirects to the stored file", async () => {
    seedOrder();
    seedInvoice({ pdf_file_id: "file-1" });
    const response = await call("GET", `/invoices/${INVOICE}/pdf`);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/api/files/file-1");
    expect(state.renders).toBe(0);
  });

  it("builds a missing PDF lazily and links it", async () => {
    seedOrder();
    seedInvoice();
    const response = await call("GET", `/invoices/${INVOICE}/pdf`);
    expect(response.status).toBe(302);
    expect(state.renders).toBe(1);
    const fileId = state.tables.files![0]!.id;
    expect(state.tables.invoices![0]!.pdf_file_id).toBe(fileId);
    expect(response.headers.get("location")).toBe(`/api/files/${String(fileId)}`);
  });

  it("answers 500 when the PDF still cannot be built", async () => {
    seedOrder();
    seedInvoice();
    state.pdfFails = true;
    expect((await call("GET", `/invoices/${INVOICE}/pdf`)).status).toBe(500);
  });

  it("hides other people's invoices", async () => {
    seedOrder({ user_id: "someone-else" });
    seedInvoice({ pdf_file_id: "file-1" });
    expect((await call("GET", `/invoices/${INVOICE}/pdf`)).status).toBe(404);
    session.role = "admin";
    expect((await call("GET", `/invoices/${INVOICE}/pdf`)).status).toBe(302);
  });

  it("refuses a corrupted snapshot instead of printing blanks", async () => {
    seedOrder();
    seedInvoice({ company_snapshot: { legalName: "" } });
    expect((await call("GET", `/invoices/${INVOICE}/pdf`)).status).toBe(500);
    expect(state.renders).toBe(0);
  });
});

describe("POST /orders with bank transfer", () => {
  const order = {
    items: [{ productId: ORDER, variantId: ORDER, quantity: 1 }],
    customer: { name: "Андрій", email: "a@example.com", phone: "+380501112233" },
    delivery: {
      cityId: "c",
      cityName: "Київ",
      warehouseId: "w",
      warehouseName: "Відділення 1",
      recipientName: "Андрій",
      recipientPhone: "+380501112233"
    },
    paymentMethod: "bank_transfer",
    disclaimerAccepted: true,
    disclaimerVersion: "v1"
  };

  it("fails fast with COMPANY_PROFILE_INCOMPLETE before reserving stock", async () => {
    const response = await call("POST", "/orders", order, { "Idempotency-Key": KEY });
    expect(response.status).toBe(422);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "COMPANY_PROFILE_INCOMPLETE"
    );
    expect(state.tables.orders).toHaveLength(0);
  });
});
