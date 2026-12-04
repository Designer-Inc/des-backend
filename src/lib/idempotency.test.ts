import { beforeEach, describe, expect, it, vi } from "vitest";
import { runIdempotent } from "./idempotency";

const store = vi.hoisted(() => new Map<string, Record<string, unknown>>());

vi.mock("./supabase", () => {
  const from = () => {
    const filters: Record<string, string> = {};
    const query = {
      select: () => query,
      eq: (key: string, value: string) => {
        filters[key] = value;
        return query;
      },
      maybeSingle: () => {
        const row = store.get(filters.key ?? "");
        return Promise.resolve({ data: row ?? null, error: null });
      },
      insert: (row: Record<string, unknown>) => {
        store.set(String(row.key), row);
        return Promise.resolve({ error: null });
      },
      update: (patch: Record<string, unknown>) => ({
        eq: (key: string, value: string) => {
          const row = store.get(value);
          if (row) store.set(value, { ...row, ...patch });
          return Promise.resolve({ error: null });
        }
      }),
      delete: () => ({
        eq: (key: string, value: string) => {
          store.delete(value);
          return Promise.resolve({ error: null });
        }
      })
    };
    return query;
  };

  return { adminClient: () => ({ from }), anonClient: () => ({}) };
});

function context(key: string | undefined) {
  return {
    env: {},
    get: () => ({ id: "user-1" }),
    req: { header: () => key },
    json: (value: unknown, status: number) =>
      new Response(JSON.stringify(value), { status })
  } as unknown as Parameters<typeof runIdempotent>[0];
}

const key = "11111111-1111-4111-8111-111111111111";
const request = { items: [{ quantity: 1 }] };

describe("idempotency", () => {
  beforeEach(() => store.clear());

  it("requires a UUID key", async () => {
    await expect(
      runIdempotent(context(undefined), "POST /orders", request, async () => ({
        status: 201,
        body: {}
      }))
    ).rejects.toMatchObject({ status: 422, code: "VALIDATION_ERROR" });

    await expect(
      runIdempotent(context("not-a-uuid"), "POST /orders", request, async () => ({
        status: 201,
        body: {}
      }))
    ).rejects.toMatchObject({ status: 422, code: "VALIDATION_ERROR" });
  });

  it("replays the stored response for the same body", async () => {
    let calls = 0;
    const handler = async () => {
      calls += 1;
      return { status: 201 as const, body: { order: { id: "o-1" } } };
    };

    const first = await runIdempotent(context(key), "POST /orders", request, handler);
    const second = await runIdempotent(context(key), "POST /orders", request, handler);

    expect(calls).toBe(1);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(await second.json()).toEqual({ order: { id: "o-1" } });
  });

  it("rejects the same key with a different body", async () => {
    await runIdempotent(context(key), "POST /orders", request, async () => ({
      status: 201,
      body: { order: { id: "o-1" } }
    }));

    await expect(
      runIdempotent(context(key), "POST /orders", { items: [] }, async () => ({
        status: 201,
        body: {}
      }))
    ).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
  });
});
