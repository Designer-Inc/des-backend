-- Counter rollback after a refund (PRODUCT_SPEC 5.4): never below zero.
create or replace function public.decrement_design_order_count(p_design_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.designs
  set order_count = greatest(order_count - 1, 0),
      updated_at = now()
  where id = p_design_id;
end;
$$;
