-- Кабінет автора (GET /users/me/stats, /users/me/earnings) і видалення
-- акаунта (DELETE /users/me, FR-09). Лише service_role.

-- Підсумки автора одним запитом.
--  * дизайни: усі не видалені (deleted_at is null), опубліковані окремо;
--  * accrued_minor: усе нараховане і не анульоване (accrued + paid);
--    paid_minor: виплачене; очікує виплати = accrued_minor - paid_minor
--    (це бонуси у статусі accrued). Анульовані (void) не враховуються.
create or replace function public.author_stats(p_user_id uuid)
returns table (
  designs bigint,
  published_designs bigint,
  total_views bigint,
  total_orders bigint,
  total_copies bigint,
  accrued_minor bigint,
  paid_minor bigint
)
language sql
stable
security definer
set search_path = public
as $$
  select
    (select count(*) from public.designs d where d.author_id = p_user_id and d.deleted_at is null),
    (select count(*) from public.designs d
       where d.author_id = p_user_id and d.deleted_at is null and d.status = 'published'),
    (select coalesce(sum(d.view_count), 0)::bigint from public.designs d
       where d.author_id = p_user_id and d.deleted_at is null),
    (select coalesce(sum(d.order_count), 0)::bigint from public.designs d
       where d.author_id = p_user_id and d.deleted_at is null),
    (select coalesce(sum(d.copies_count), 0)::bigint from public.designs d
       where d.author_id = p_user_id and d.deleted_at is null),
    (select coalesce(sum(b.amount_minor), 0)::bigint from public.author_bonuses b
       where b.author_id = p_user_id and b.status in ('accrued', 'paid')),
    (select coalesce(sum(b.amount_minor), 0)::bigint from public.author_bonuses b
       where b.author_id = p_user_id and b.status = 'paid');
$$;

-- Видалення акаунта (FR-09): профіль анонімізується одразу, а не "протягом 30
-- днів", бо планувальника, який зробив би це пізніше, немає. Замовлення,
-- платежі, дизайни й бонуси лишаються (на користувача посилаються FK restrict,
-- а бухгалтерія зберігає замовлення), тому рядок users не видаляється:
--  * status = 'deleted' і deleted_at: loadUserProfile відхиляє такий акаунт;
--  * email, імʼя, телефон, аватар знеособлюються (email лишається унікальним);
--  * реквізити компанії видаляються (рахунки мають власний snapshot).
-- Для останнього активного адміністратора тригер prevent_last_admin_removal
-- кине виняток, і вся функція відкотиться.
create or replace function public.delete_user_account(p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.users
  set status = 'deleted',
      deleted_at = now(),
      email = 'deleted-' || id::text || '@deleted.invalid',
      full_name = 'Видалений користувач',
      phone = null,
      avatar_file_id = null,
      updated_at = now()
  where id = p_user_id and status <> 'deleted';

  if not found then
    return false;
  end if;

  delete from public.company_profiles where user_id = p_user_id;
  delete from public.notifications where user_id = p_user_id;
  return true;
end;
$$;

revoke all on function public.author_stats(uuid) from public, anon, authenticated;
grant execute on function public.author_stats(uuid) to service_role;
revoke all on function public.delete_user_account(uuid) from public, anon, authenticated;
grant execute on function public.delete_user_account(uuid) to service_role;
