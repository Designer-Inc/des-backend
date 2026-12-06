-- Атомарне збереження агрегату товару для POST/PUT /admin/products (FR-40).
--
-- Товар, варіанти, зони друку, фото й знижки пишуться однією транзакцією:
-- PostgREST не вміє багатокрокових транзакцій, а часткова заміна агрегату
-- (наприклад, нові варіанти без нових зон друку) зламала б каталог.
--
-- Вхід p_payload (JSON, ключі snake_case) уже перевірений застосунком (zod і
-- lib/catalog-admin.ts), тут лише те, що можна перевірити тільки в БД:
-- належність вкладених id товару, наявність файлів, використання зон друку.
--
-- Коди помилок (їх перетворює routes/admin-catalog.ts):
--   P0002  товар не знайдено                    -> 404
--   22023  вкладений id не належить товару,     -> 422
--          файл не підходить для фото/мокапу
--   23503  зона друку використовується         -> 409
--          дизайнами (FK restrict)
--   23505  slug/sku/(колір, розмір) вже є       -> 409 (кидає сама БД)
create or replace function public.admin_save_product(
  p_product_id uuid,
  p_payload jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := p_product_id;
  v_item jsonb;
  v_item_id uuid;
  v_ids uuid[];
  v_file_ids uuid[];
begin
  -- 1. Сам товар.
  if v_id is null then
    insert into public.products (
      category_id, name, slug, description, base_price_minor, currency,
      production_method, fabric_type, is_active, is_customizable
    ) values (
      (p_payload->>'category_id')::uuid,
      p_payload->>'name',
      p_payload->>'slug',
      p_payload->>'description',
      (p_payload->>'base_price_minor')::integer,
      p_payload->>'currency',
      (p_payload->>'production_method')::public.product_production_method,
      p_payload->>'fabric_type',
      (p_payload->>'is_active')::boolean,
      (p_payload->>'is_customizable')::boolean
    )
    returning id into v_id;
  else
    -- Блокуємо рядок товару: два одночасні PUT не змішають вкладені сутності.
    perform 1 from public.products where id = v_id for update;
    if not found then
      raise exception 'product % not found', v_id using errcode = 'P0002';
    end if;

    update public.products
    set category_id = (p_payload->>'category_id')::uuid,
        name = p_payload->>'name',
        slug = p_payload->>'slug',
        description = p_payload->>'description',
        base_price_minor = (p_payload->>'base_price_minor')::integer,
        currency = p_payload->>'currency',
        production_method = (p_payload->>'production_method')::public.product_production_method,
        fabric_type = p_payload->>'fabric_type',
        is_active = (p_payload->>'is_active')::boolean,
        is_customizable = (p_payload->>'is_customizable')::boolean,
        updated_at = now()
    where id = v_id;
  end if;

  -- 2. Файли (фото й мокапи): існують, готові, мають вид product_image.
  select coalesce(array_agg(distinct f), '{}')
    into v_file_ids
  from (
    select (i->>'file_id')::uuid as f
    from jsonb_array_elements(coalesce(p_payload->'images', '[]'::jsonb)) i
    union
    select (v->>'mockup_file_id')::uuid
    from jsonb_array_elements(p_payload->'variants') v
    where v->>'mockup_file_id' is not null
  ) s;

  if cardinality(v_file_ids) > 0 and (
    select count(*) from public.files
    where id = any(v_file_ids)
      and kind = 'product_image'
      and status = 'ready'
      and deleted_at is null
  ) <> cardinality(v_file_ids) then
    raise exception 'image file is missing, not ready or not a product_image'
      using errcode = '22023';
  end if;

  -- 3. Варіанти. Спочатку прибираємо відсутні в запиті: з замовленнями лише
  --    деактивуємо (історія замовлень посилається на них), решту видаляємо.
  select coalesce(array_agg((v->>'id')::uuid) filter (where v->>'id' is not null), '{}')
    into v_ids
  from jsonb_array_elements(p_payload->'variants') v;

  if exists (
    select 1 from public.product_variants
    where id = any(v_ids) and product_id <> v_id
  ) then
    raise exception 'variant id belongs to another product' using errcode = '22023';
  end if;

  delete from public.product_variants pv
  where pv.product_id = v_id
    and pv.id <> all(v_ids)
    and not exists (select 1 from public.order_items oi where oi.variant_id = pv.id);

  update public.product_variants pv
  set is_active = false, updated_at = now()
  where pv.product_id = v_id
    and pv.id <> all(v_ids)
    and pv.is_active;

  for v_item in select * from jsonb_array_elements(p_payload->'variants') loop
    v_item_id := (v_item->>'id')::uuid;
    if v_item_id is not null then
      update public.product_variants
      set sku = v_item->>'sku',
          color_name = v_item->>'color_name',
          color_hex = v_item->>'color_hex',
          size = v_item->>'size',
          price_delta_minor = (v_item->>'price_delta_minor')::integer,
          stock_quantity = (v_item->>'stock_quantity')::integer,
          mockup_file_id = (v_item->>'mockup_file_id')::uuid,
          is_active = (v_item->>'is_active')::boolean,
          updated_at = now()
      where id = v_item_id and product_id = v_id;
      if not found then
        raise exception 'variant % does not belong to product', v_item_id
          using errcode = '22023';
      end if;
    else
      insert into public.product_variants (
        product_id, sku, color_name, color_hex, size, price_delta_minor,
        stock_quantity, mockup_file_id, is_active
      ) values (
        v_id,
        v_item->>'sku',
        v_item->>'color_name',
        v_item->>'color_hex',
        v_item->>'size',
        (v_item->>'price_delta_minor')::integer,
        (v_item->>'stock_quantity')::integer,
        (v_item->>'mockup_file_id')::uuid,
        (v_item->>'is_active')::boolean
      );
    end if;
  end loop;

  -- 4. Зони друку. Немає колонки is_active, а на зону посилаються дизайни
  --    (FK restrict), тому використану зону не видаляємо, а відхиляємо запит.
  select coalesce(array_agg((a->>'id')::uuid) filter (where a->>'id' is not null), '{}')
    into v_ids
  from jsonb_array_elements(p_payload->'print_areas') a;

  if exists (
    select 1 from public.print_areas
    where id = any(v_ids) and product_id <> v_id
  ) then
    raise exception 'print area id belongs to another product' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.print_areas pa
    where pa.product_id = v_id
      and pa.id <> all(v_ids)
      and (
        exists (select 1 from public.designs d where d.print_area_id = pa.id)
        or exists (select 1 from public.design_versions dv where dv.print_area_id = pa.id)
      )
  ) then
    raise exception 'print area is used by designs and cannot be removed'
      using errcode = '23503';
  end if;

  delete from public.print_areas pa
  where pa.product_id = v_id and pa.id <> all(v_ids);

  for v_item in select * from jsonb_array_elements(p_payload->'print_areas') loop
    v_item_id := (v_item->>'id')::uuid;
    if v_item_id is not null then
      update public.print_areas
      set name = v_item->>'name',
          width_mm = (v_item->>'width_mm')::numeric,
          height_mm = (v_item->>'height_mm')::numeric,
          offset_x_mm = (v_item->>'offset_x_mm')::numeric,
          offset_y_mm = (v_item->>'offset_y_mm')::numeric,
          mockup_px_per_mm = (v_item->>'mockup_px_per_mm')::numeric,
          min_dpi = (v_item->>'min_dpi')::integer,
          updated_at = now()
      where id = v_item_id and product_id = v_id;
      if not found then
        raise exception 'print area % does not belong to product', v_item_id
          using errcode = '22023';
      end if;
    else
      insert into public.print_areas (
        product_id, name, width_mm, height_mm, offset_x_mm, offset_y_mm,
        mockup_px_per_mm, min_dpi
      ) values (
        v_id,
        v_item->>'name',
        (v_item->>'width_mm')::numeric,
        (v_item->>'height_mm')::numeric,
        (v_item->>'offset_x_mm')::numeric,
        (v_item->>'offset_y_mm')::numeric,
        (v_item->>'mockup_px_per_mm')::numeric,
        (v_item->>'min_dpi')::integer
      );
    end if;
  end loop;

  -- 5. Знижки: ідентифікатор рядка = кількість (унікальний індекс по
  --    товару й min_quantity). Відсутні деактивуємо, щоб не губити історію.
  update public.discount_tiers dt
  set is_active = false
  where dt.product_id = v_id
    and dt.is_active
    and not exists (
      select 1
      from jsonb_array_elements(coalesce(p_payload->'discount_tiers', '[]'::jsonb)) t
      where (t->>'min_quantity')::integer = dt.min_quantity
    );

  for v_item in
    select * from jsonb_array_elements(coalesce(p_payload->'discount_tiers', '[]'::jsonb))
  loop
    update public.discount_tiers
    set discount_percent = (v_item->>'discount_percent')::numeric,
        is_active = (v_item->>'is_active')::boolean
    where product_id = v_id
      and min_quantity = (v_item->>'min_quantity')::integer;
    if not found then
      insert into public.discount_tiers (product_id, min_quantity, discount_percent, is_active)
      values (
        v_id,
        (v_item->>'min_quantity')::integer,
        (v_item->>'discount_percent')::numeric,
        (v_item->>'is_active')::boolean
      );
    end if;
  end loop;

  -- 6. Фото: прості зв'язки без історії, тому замінюємо повністю.
  delete from public.product_images where product_id = v_id;
  insert into public.product_images (product_id, file_id, position, alt)
  select v_id, (i->>'file_id')::uuid, (i->>'position')::integer, i->>'alt'
  from jsonb_array_elements(coalesce(p_payload->'images', '[]'::jsonb)) i;

  return v_id;
end;
$$;

-- Лише сервісна роль (бекенд). Публічні ролі не повинні викликати функцію,
-- бо вона security definer і обходить RLS.
revoke all on function public.admin_save_product(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.admin_save_product(uuid, jsonb) to service_role;
