-- Atomic stock operations for POST /orders. The application checks availability
-- in the quote; these functions are the final guard against overselling.
create or replace function public.reserve_variant_stock(
  p_variant_id uuid,
  p_quantity integer
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_quantity is null or p_quantity <= 0 then
    return false;
  end if;

  update public.product_variants
  set stock_quantity = stock_quantity - p_quantity,
      updated_at = now()
  where id = p_variant_id
    and is_active
    and stock_quantity >= p_quantity;

  return found;
end;
$$;

create or replace function public.release_variant_stock(
  p_variant_id uuid,
  p_quantity integer
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_quantity is null or p_quantity <= 0 then
    return false;
  end if;

  update public.product_variants
  set stock_quantity = stock_quantity + p_quantity,
      updated_at = now()
  where id = p_variant_id;

  return found;
end;
$$;
