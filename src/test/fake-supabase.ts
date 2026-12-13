// Мінімальна підміна query builder Supabase для тестів маршрутів:
// select/insert/update/delete, фільтри eq/in/is/not, order/limit/range/or ігноруються.
export type Row = Record<string, unknown>;
export type Tables = Record<string, Row[]>;

export interface FakeOptions {
  /** Доповнення рядка при insert (тригери БД: номери, значення за замовчуванням). */
  onInsert?: Record<string, (row: Row, tables: Tables) => Row>;
  /** Помилка для insert у таблицю (наприклад, 23505). */
  insertError?: Record<string, { code: string; message: string }>;
  /** Мінімальна підміна SQL-функцій для тестів. */
  rpc?: Record<string, (args: Record<string, unknown>) => unknown>;
}

export function createFakeSupabase(tables: Tables, options: FakeOptions = {}) {
  function from(table: string) {
    const filters: ((row: Row) => boolean)[] = [];
    let mode: "select" | "insert" | "update" | "delete" = "select";
    let payload: Row | Row[] = {};
    let head = false;
    let error: { code: string; message: string } | null = null;

    const rows = () => (tables[table] ??= []);

    const run = () => {
      if (mode === "insert") {
        const failure = options.insertError?.[table];
        if (failure) {
          error = failure;
          return { data: [] as Row[], count: 0 };
        }
        const values = Array.isArray(payload) ? (payload as Row[]) : [payload];
        const inserted = values.map((value) => {
          const base = { id: crypto.randomUUID(), created_at: new Date().toISOString(), ...value };
          return options.onInsert?.[table]?.(base, tables) ?? base;
        });
        rows().push(...inserted);
        return { data: inserted, count: inserted.length };
      }
      if (mode === "update") {
        const changed = rows().filter((row) => filters.every((f) => f(row)));
        for (const row of changed) Object.assign(row, payload);
        return { data: changed, count: changed.length };
      }
      if (mode === "delete") {
        const keep = rows().filter((row) => !filters.every((f) => f(row)));
        const removed = rows().length - keep.length;
        tables[table] = keep;
        return { data: [] as Row[], count: removed };
      }
      const found = rows().filter((row) => filters.every((f) => f(row)));
      return { data: head ? null : found, count: found.length };
    };

    const builder: Record<string, unknown> = {
      select: (_columns?: string, opts?: { head?: boolean }) => {
        head = Boolean(opts?.head);
        return builder;
      },
      insert: (value: Row | Row[]) => {
        mode = "insert";
        payload = value;
        return builder;
      },
      update: (value: Row) => {
        mode = "update";
        payload = value;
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
      in: (column: string, values: unknown[]) => {
        filters.push((row) => values.includes(row[column]));
        return builder;
      },
      lt: (column: string, value: unknown) => {
        filters.push((row) => String(row[column] ?? "") < String(value));
        return builder;
      },
      is: (column: string, value: unknown) => {
        filters.push((row) => (row[column] ?? null) === value);
        return builder;
      },
      // PostgREST or-filters are not parsed: every row passes, tests seed only relevant rows.
      or: () => builder,
      order: () => builder,
      limit: () => builder,
      range: () => builder,
      maybeSingle: async () => {
        const result = run();
        return { data: result.data?.[0] ?? null, error };
      },
      single: async () => {
        const result = run();
        return { data: result.data?.[0] ?? null, error };
      },
      // oxlint-disable-next-line unicorn/no-thenable -- builder Supabase awaitable
      then: (resolve: (value: unknown) => void) => {
        const result = run();
        resolve({ data: result.data, count: result.count, error });
      }
    };
    return builder;
  }

  return {
    from,
    rpc: async (name: string, args: Record<string, unknown> = {}) => ({
      data: options.rpc?.[name]?.(args) ?? true,
      error: null
    })
  };
}
