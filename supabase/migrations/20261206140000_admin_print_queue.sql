-- Черга друку для GET /admin/print-queue та /admin/print-queue/groups (FR-41).
--
-- Позиції замовлень у статусі `in_production`, FIFO за датою замовлення.
-- Фільтри: тканина (products.fabric_type), колір і розмір варіанта (без
-- урахування регістру) та статус ОСТАННЬОГО print_job замовлення. Окремий
-- запит supabase-js не вміє "останній вкладений рядок", тому SQL-функція.
--
-- total_count: кількість рядків без limit/offset (window count), для пагінації.
-- p_limit = null віддає все (для групування, яке рахується у застосунку).
create or replace function public.admin_print_queue(
  p_fabric text default null,
  p_color text default null,
  p_size text default null,
  p_job_status public.print_job_status default null,
  p_limit integer default 20,
  p_offset integer default 0
)
returns table (
  order_id uuid,
  order_number text,
  order_item_id uuid,
  product_name text,
  variant_name text,
  fabric_type text,
  color_name text,
  size text,
  quantity integer,
  design_title text,
  preview_file_id uuid,
  print_job_status public.print_job_status,
  ready_files integer,
  total_files integer,
  total_count bigint
)
language sql
stable
security definer
set search_path = public
as $$
  select
    o.id,
    o.order_number::text,
    oi.id,
    oi.product_name,
    oi.variant_name,
    p.fabric_type,
    v.color_name,
    v.size,
    oi.quantity,
    d.title,
    dv.preview_file_id,
    j.status,
    coalesce(f.ready, 0),
    coalesce(f.total, 0),
    count(*) over ()
  from public.order_items oi
  join public.orders o on o.id = oi.order_id and o.status = 'in_production'
  join public.products p on p.id = oi.product_id
  join public.product_variants v on v.id = oi.variant_id
  left join public.designs d on d.id = oi.design_id
  left join public.design_versions dv on dv.id = oi.design_version_id
  left join lateral (
    select pj.status
    from public.print_jobs pj
    where pj.order_id = o.id
    order by pj.created_at desc
    limit 1
  ) j on true
  left join lateral (
    select
      (count(*) filter (where pf.status = 'ready'))::integer as ready,
      count(*)::integer as total
    from public.print_files pf
    where pf.order_item_id = oi.id
  ) f on true
  where (p_fabric is null or lower(p.fabric_type) = lower(p_fabric))
    and (p_color is null or lower(v.color_name) = lower(p_color))
    and (p_size is null or lower(v.size) = lower(p_size))
    and (p_job_status is null or j.status = p_job_status)
  order by o.created_at, o.order_number, oi.position
  limit p_limit offset p_offset;
$$;

revoke all on function public.admin_print_queue(text, text, text, public.print_job_status, integer, integer)
  from public, anon, authenticated;
grant execute on function public.admin_print_queue(text, text, text, public.print_job_status, integer, integer)
  to service_role;
