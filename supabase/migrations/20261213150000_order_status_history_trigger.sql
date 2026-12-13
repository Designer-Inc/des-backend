-- The trigger runs for every status update, and the API also inserts a richer
-- history row (changed_by + note). Service-role writes have no auth.uid(), so
-- skip the trigger there and keep the application row as the single source.
create or replace function public.log_order_status_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status is distinct from old.status and auth.uid() is not null then
    insert into public.order_status_history (order_id, from_status, to_status, changed_by)
    values (new.id, old.status, new.status, auth.uid());
  end if;
  return new;
end;
$$;
