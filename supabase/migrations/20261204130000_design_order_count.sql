-- Atomic counter used after a successful payment (PRODUCT_SPEC 5.4).
create or replace function public.increment_design_order_count(p_design_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.designs
  set order_count = order_count + 1,
      updated_at = now()
  where id = p_design_id;
end;
$$;
