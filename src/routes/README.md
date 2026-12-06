# Route modules

Усі модулі змонтовано в `index.ts`. Контракт: `../openapi.yaml` у `des-docs`, правила й стани: `PRODUCT_SPEC.md`.

| Файл | Що в ньому |
| --- | --- |
| `health.ts`, `config.ts` | `GET /health`, `GET /config` |
| `auth.ts` | register, login, refresh, logout, forgot, reset, verify email, Google, me |
| `users.ts` | `PATCH /users/me`, статистика й винагорода автора, реквізити компанії, видалення акаунта, сповіщення |
| `catalog.ts` | категорії, товари, пошук |
| `designs.ts` | CRUD чернеток, publish, fork, версії, статистика, скарги |
| `moderation.ts` | черга дизайнів і замовлень, рішення, скарги |
| `uploads.ts` | завантаження файлів, `GET /uploads/{id}`, видача й видалення файлів |
| `personalization.ts` | списки імен (CSV/XLSX), перевірка вміщення найдовшого імені |
| `cart.ts` | quote, знижки, доставка |
| `delivery.ts` | міста, відділення, вартість Нової Пошти |
| `orders.ts` | створення (разом із рахунком для банківського переказу), список, деталі, скасування |
| `invoices.ts` | `POST/GET /orders/{id}/invoice`, `GET /invoices/{id}/pdf` |
| `payments.ts` | оплата карткою, webhook |
| `admin.ts` | замовлення: статуси, відправлення, повернення |
| `admin-catalog.ts` | CRUD категорій і товарів із варіантами |
| `admin-print.ts` | черга друку, print jobs, файли друку |
| `admin-stats.ts` | дашборд, журнал аудиту |
| `admin-users.ts` | користувачі: пошук, блокування, зміна ролі |

Чиста логіка (розбір, розрахунки, PDF) лежить у `src/lib/`, у `routes/` лише HTTP, доступ і запити до БД.

## Правила

- Кожен handler повертає помилки через `AppError` або кидає її.
- Списки мають формат `{ items, page, limit, total, hasMore }`.
- Гроші тільки в копійках.
- Власність перевіряйте в handler-і, навіть якщо є RLS.
- Для мутацій з грошима або друком читайте `Idempotency-Key`.
- Не дублюйте бізнес-правила з `PRODUCT_SPEC.md` у випадкових місцях. Краще винести в `src/lib/`.
