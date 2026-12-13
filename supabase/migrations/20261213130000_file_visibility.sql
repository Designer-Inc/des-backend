-- Публічні типи файлів читаються без токена (редактор, каталог, аватари).
-- Приватні: вектори бренду, списки імен, файли друку, рахунки.
update public.files
set visibility = 'public'
where kind in ('artwork', 'preview', 'product_image', 'avatar')
  and visibility <> 'public';
