-- Atomic counter used when a published design is taken as the base for a new draft (FR-18).
create or replace function public.increment_design_copies_count(p_design_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.designs
  set copies_count = copies_count + 1,
      updated_at = now()
  where id = p_design_id;
end;
$$;

revoke all on function public.increment_design_copies_count(uuid) from public, anon, authenticated;
grant execute on function public.increment_design_copies_count(uuid) to service_role;
