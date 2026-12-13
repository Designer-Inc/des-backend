-- Time-boxed discount tiers (holiday promotions).
-- starts_at/ends_at are optional; a tier without dates is permanent. The API
-- ignores a tier outside its window, so no cron is needed to switch it.
alter table public.discount_tiers
  add column if not exists starts_at timestamptz,
  add column if not exists ends_at timestamptz;

alter table public.discount_tiers
  drop constraint if exists discount_tiers_schedule_chk;
alter table public.discount_tiers
  add constraint discount_tiers_schedule_chk
  check (starts_at is null or ends_at is null or starts_at < ends_at);

-- Holiday promotion: 10% on any quantity from Dec 15 to Jan 7 (Kyiv, UTC+2 in
-- winter). Global scope, min_quantity 1: the default global scale starts at 10,
-- so this does not collide with discount_tiers_scope_uq. The API never lets it
-- lower a bigger quantity discount.
insert into public.discount_tiers
  (product_id, min_quantity, discount_percent, is_active, starts_at, ends_at)
select null, 1, 10.00, true,
  timestamptz '2026-12-15 00:00:00+02',
  timestamptz '2027-01-07 23:59:59+02'
where not exists (
  select 1
  from public.discount_tiers dt
  where dt.product_id is null
    and dt.min_quantity = 1
)
on conflict do nothing;
