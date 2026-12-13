-- These functions mutate stock and design counters and are called only by the
-- Worker with the service role. Without an explicit revoke, PostgREST exposes
-- them to anon/authenticated through `public`, and security definer bypasses RLS.
revoke all on function public.reserve_variant_stock(uuid, integer)
  from public, anon, authenticated;
revoke all on function public.release_variant_stock(uuid, integer)
  from public, anon, authenticated;
revoke all on function public.increment_design_order_count(uuid)
  from public, anon, authenticated;
revoke all on function public.decrement_design_order_count(uuid)
  from public, anon, authenticated;

grant execute on function public.reserve_variant_stock(uuid, integer) to service_role;
grant execute on function public.release_variant_stock(uuid, integer) to service_role;
grant execute on function public.increment_design_order_count(uuid) to service_role;
grant execute on function public.decrement_design_order_count(uuid) to service_role;
