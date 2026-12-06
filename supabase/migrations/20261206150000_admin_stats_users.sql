-- Дашборд адміністратора (GET /admin/stats, FR-46) і лічильники користувачів
-- (GET /admin/users, FR-45). Обидві функції лише для service_role.

-- Метрики дашборду одним запитом.
--
-- Що рахується:
--  * "замовлення" = оплачені (paid_at не null), без refunded і cancelled. З того
--    самого набору береться виторг (сума total_minor, з доставкою) і середній чек,
--    тому aov = revenue / orders без розбіжностей;
--  * ordersToday: оплачені сьогодні; period (ordersMonth, revenue, aov, топи):
--    від p_from до p_to включно, за замовчуванням з 1-го числа поточного місяця
--    до сьогодні. Межі днів за Києвом (Europe/Kyiv);
--  * printJobsFailed: замовлення, чий ОСТАННІЙ job у статусі failed (старий
--    failed, за яким уже є ready, не рахується); printJobsQueued: job у черзі;
--  * lowStockVariants: активні варіанти активних товарів із залишком <= p_low_stock;
--  * topProducts / topDesigns: до 5, за кількістю різних оплачених замовлень у періоді.
create or replace function public.admin_stats(
  p_from date default null,
  p_to date default null,
  p_low_stock integer default 5
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tz constant text := 'Europe/Kyiv';
  v_today date := (now() at time zone v_tz)::date;
  v_from date := coalesce(p_from, date_trunc('month', (now() at time zone v_tz))::date);
  v_to date := coalesce(p_to, v_today);
  v_period_start timestamptz := v_from::timestamp at time zone v_tz;
  v_period_end timestamptz := (v_to + 1)::timestamp at time zone v_tz;
  v_today_start timestamptz := v_today::timestamp at time zone v_tz;
  v_today_end timestamptz := (v_today + 1)::timestamp at time zone v_tz;
  v_orders_today integer;
  v_orders_period integer;
  v_revenue bigint;
begin
  if v_from > v_to then
    raise exception 'from must not be after to' using errcode = '22023';
  end if;

  select count(*) into v_orders_today
  from public.orders
  where paid_at >= v_today_start and paid_at < v_today_end
    and status not in ('refunded', 'cancelled');

  select count(*), coalesce(sum(total_minor), 0)
    into v_orders_period, v_revenue
  from public.orders
  where paid_at >= v_period_start and paid_at < v_period_end
    and status not in ('refunded', 'cancelled');

  return jsonb_build_object(
    'ordersToday', v_orders_today,
    'ordersMonth', v_orders_period,
    'revenueMonthMinor', v_revenue,
    'aovMinor', case when v_orders_period = 0 then 0 else round(v_revenue::numeric / v_orders_period)::bigint end,
    'pendingModerationDesigns', (select count(*) from public.designs where status = 'pending_moderation'),
    'pendingModerationOrders', (select count(*) from public.orders where status = 'on_moderation'),
    'printJobsQueued', (select count(*) from public.print_jobs where status = 'queued'),
    'printJobsFailed', (
      select count(*) from (
        select distinct on (order_id) status
        from public.print_jobs
        order by order_id, created_at desc
      ) latest
      where latest.status = 'failed'
    ),
    'lowStockVariants', (
      select count(*)
      from public.product_variants v
      join public.products p on p.id = v.product_id
      where v.is_active and p.is_active and v.stock_quantity <= p_low_stock
    ),
    'topProducts', coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'orders', t.orders))
      from (
        select p.id, p.name, count(distinct oi.order_id) as orders
        from public.order_items oi
        join public.orders o on o.id = oi.order_id
        join public.products p on p.id = oi.product_id
        where o.paid_at >= v_period_start and o.paid_at < v_period_end
          and o.status not in ('refunded', 'cancelled')
        group by p.id, p.name
        order by orders desc, p.name
        limit 5
      ) t
    ), '[]'::jsonb),
    'topDesigns', coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'title', t.title, 'orders', t.orders))
      from (
        select d.id, coalesce(d.title, '') as title, count(distinct oi.order_id) as orders
        from public.order_items oi
        join public.orders o on o.id = oi.order_id
        join public.designs d on d.id = oi.design_id
        where o.paid_at >= v_period_start and o.paid_at < v_period_end
          and o.status not in ('refunded', 'cancelled')
        group by d.id, d.title
        order by orders desc, title
        limit 5
      ) t
    ), '[]'::jsonb)
  );
end;
$$;

-- Кількість замовлень і дизайнів для списку користувачів: два GROUP BY замість
-- вибірки всіх рядків замовлень у застосунок.
create or replace function public.admin_user_counts(p_user_ids uuid[])
returns table (user_id uuid, orders_count bigint, designs_count bigint)
language sql
stable
security definer
set search_path = public
as $$
  select
    u.id,
    (select count(*) from public.orders o where o.user_id = u.id),
    (select count(*) from public.designs d where d.author_id = u.id)
  from unnest(p_user_ids) as u(id);
$$;

revoke all on function public.admin_stats(date, date, integer) from public, anon, authenticated;
grant execute on function public.admin_stats(date, date, integer) to service_role;
revoke all on function public.admin_user_counts(uuid[]) from public, anon, authenticated;
grant execute on function public.admin_user_counts(uuid[]) to service_role;
