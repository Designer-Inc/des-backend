-- FR-04/5.4: public design views increment designs.view_count.
-- The owner and staff do not increment their own views; the route decides.
create or replace function public.increment_design_view_count(p_design_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update public.designs
  set view_count = view_count + 1
  where id = p_design_id
    and status = 'published'
    and deleted_at is null;
$$;

revoke all on function public.increment_design_view_count(uuid) from public;
grant execute on function public.increment_design_view_count(uuid) to service_role;
