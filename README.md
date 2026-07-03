# Order Management System — NestJS Take-Home Assignment

A REST API for a simple Order Management System, built with NestJS, TypeORM,
and MySQL. Provides user authentication (JWT), product CRUD, and order
management with an automatically generated, human-readable, collision-proof
Order ID.

## Tech Stack

- **Framework**: NestJS 10
- **ORM**: TypeORM (MySQL driver via `mysql2`)
- **Database**: MySQL 8.0 (via Docker Compose)
- **Auth**: Passport JWT strategy, bcrypt password hashing
- **Validation**: class-validator / class-transformer, global `ValidationPipe`
- **Docs**: Swagger (`@nestjs/swagger`)

## Setup Instructions

### Prerequisites
- Node.js 18+ and npm
- Docker Desktop (for MySQL — no local MySQL install needed)

### Steps

```bash
# 1. Copy environment config
cp .env.example .env
# (defaults work out of the box with the provided docker-compose.yml)

# 2. Start MySQL (+ Adminer for DB inspection at http://localhost:8080)
docker compose up -d

# 3. Install dependencies
npm install

# 4. Run the app in watch mode
npm run start:dev
```

The API will be available at `http://localhost:3001`.
Swagger UI (interactive API docs): **http://localhost:3001/api/docs**

Tables are created automatically via TypeORM's `synchronize: true` on first
boot — no manual migration step is required (see "Known Limitations" for why
this trade-off was made).

### Quick smoke test

```bash
# Register (also returns a JWT so you can skip a separate login call)
curl -X POST http://localhost:3001/auth/register -H "Content-Type: application/json" \
  -d '{"email":"jane@example.com","password":"StrongPass123!","name":"Jane Doe"}'

# Use the accessToken from the response as a Bearer token for every other endpoint,
# e.g. via the "Authorize" button in Swagger UI, or:
curl -X POST http://localhost:3001/products -H "Content-Type: application/json" \
  -H "Authorization: Bearer <token>" \
  -d '{"name":"Wireless Mouse","category":"Electronics","price":29.99,"stockQuantity":100}'

curl -X POST http://localhost:3001/orders -H "Content-Type: application/json" \
  -H "Authorization: Bearer <token>" \
  -d '{"items":[{"productId":1,"quantity":2}]}'
# -> orderId: "ELE-WIR-260703-0001"
```

## Database Schema

| Table             | Key columns                                                                 | Notes |
|--------------------|------------------------------------------------------------------------------|-------|
| `users`            | `id`, `email` (unique), `password` (hashed, not selected by default), `name` | |
| `products`         | `id`, `name`, `category`, `price`, `stock_quantity`                          | |
| `orders`           | `id`, `order_id` (**unique**, human-readable), `user_id` (FK), `status` (enum), `total_amount` | `status`: PENDING / CONFIRMED / SHIPPED / DELIVERED / CANCELLED |
| `order_items`      | `id`, `order_id` (FK, `CASCADE`), `product_id` (FK, `RESTRICT`), `quantity`, `unit_price`, `subtotal` | `unit_price` is a snapshot of the product's price at order time — changing a product's price later never rewrites historical orders. `RESTRICT` on `product_id` means a product with order history cannot be deleted (surfaces as a `409 Conflict`, not a silent orphan). |
| `order_sequences`  | `seq_key` (PK, e.g. `"ELE-260703"`), `current_value`                        | Internal counter table — the atomicity backbone of Order ID generation. Not exposed via any API. |

An Order has many OrderItems (one row per product line), so a single order
can contain multiple different products.

## Order ID Generation Algorithm

**Format**: `{CATEGORY:3}-{PRODUCT:3}-{YYMMDD}-{SEQ:4}`
**Example**: `ELE-WIR-260703-0001` — a "Wireless Mouse" (category "Electronics")
ordered on 2026-07-03, the 1st order of that category that day.

- **`CATEGORY`** — first 3 alphanumeric characters of the category name,
  uppercased (padded with `X` if the category name is shorter than 3 chars).
- **`PRODUCT`** — same derivation, applied to the product name.
- Both codes are derived from the **first line item** in the order's `items`
  array (documented convention — an order can contain multiple products, but
  the ID reflects the primary/first one).
- **`YYMMDD`** — the order's creation date.
- **`SEQ`** — a 4-digit, zero-padded sequence number that resets per
  category-per-day.

### How uniqueness is guaranteed (not just "usually unique")

The sequence number comes from a dedicated `order_sequences` table with one
row per `(category, day)` pair (`seq_key`, e.g. `"ELE-260703"`). Order
creation runs inside a single database transaction that executes, in order:

```sql
INSERT INTO order_sequences (seq_key, current_value) VALUES (?, 1)
  ON DUPLICATE KEY UPDATE current_value = current_value + 1;

SELECT current_value FROM order_sequences WHERE seq_key = ?;
```

**Why this is safe under concurrent order creation, specifically in
MySQL/InnoDB:**

1. The `INSERT ... ON DUPLICATE KEY UPDATE` is a **single atomic statement**.
   InnoDB takes an exclusive lock on the `seq_key` row (or a gap/insert-intention
   lock if the row doesn't exist yet) for the duration of the statement. If two
   requests for the *same category on the same day* arrive at the same time,
   the second one blocks at this statement until the first transaction commits
   or rolls back. There is no read-then-increment-then-write window in
   application code where two requests could observe and reuse the same value.
2. The follow-up `SELECT` runs on the **same connection, inside the same
   transaction**, reading back the row it just wrote and locked. This isn't
   subject to the staleness a `REPEATABLE READ` snapshot would normally show
   for another transaction's commits — a transaction always sees its own
   writes.
3. The lock is held for the **entire enclosing transaction**, not just the one
   statement, so it also serializes against the rest of that order's creation
   logic (stock checks, order/item inserts). If the transaction rolls back
   (e.g. insufficient stock discovered partway through), the sequence
   increment rolls back with it — failed attempts never burn sequence numbers
   or create gaps.
4. Different `seq_key`s (different category or different day) don't contend
   with each other at all — only orders for the same category on the same day
   serialize, which is the minimum contention necessary.
5. **Safety net**: `orders.order_id` also has a database-level `UNIQUE`
   constraint. If an insert ever throws a MySQL duplicate-entry error (errno
   1062) on that column — which the mechanism above should make effectively
   impossible, but is cheap insurance against future refactors — the service
   catches it, rolls back, and retries the entire generate-and-insert flow up
   to 3 times with a small jittered backoff. This is defense in depth, not the
   primary correctness mechanism.

This was verified manually by firing 5 concurrent `POST /orders` requests for
the same product/category and confirming all 5 orders received distinct,
contiguous sequence numbers (`...0002` through `...0006`) with no collisions
or errors.

**Stock concurrency** uses the same underlying technique for consistency:
each product row involved in an order is locked with `SELECT ... FOR UPDATE`
(TypeORM `.setLock('pessimistic_write')`) inside the transaction before its
`stock_quantity` is checked and decremented, which prevents overselling under
concurrent orders for the same product.

## Architectural Decisions

- **Global auth guard + `@Public()` escape hatch**: `JwtAuthGuard` is
  registered as `APP_GUARD`, protecting every route by default. Only
  `POST /auth/register` and `POST /auth/login` are marked `@Public()`. This
  means Products/Orders controllers need zero per-route guard boilerplate,
  and it's impossible to accidentally leave a new endpoint unauthenticated.
- **Order has many OrderItems**, not one product per order. This is closer to
  how a real order management system behaves, and the price is snapshotted
  onto each `OrderItem` (`unitPrice`) so historical order totals stay correct
  even if a product's price changes later.
- **`RESTRICT` on `order_items.product_id`**: deleting a product that has
  order history throws a FK violation, which the Global Exception Filter maps
  to a `409 Conflict` — order history is never silently orphaned.
- **Global Exception Filter** (`@Catch()`, catches everything): normalizes
  `HttpException`s (preserving `ValidationPipe`'s array-of-messages body),
  maps known MySQL error codes (`1062` duplicate, `1451`/`1452` FK violations)
  to sensible HTTP statuses, and falls back to a generic `500` with the full
  error only logged server-side (never leaked to the client).
- **Pagination/filtering/sorting**: a shared `PaginationQueryDto` is extended
  per-resource (`QueryProductDto`, `QueryOrderDto`). `sortBy` is whitelisted
  against an explicit allowed-columns list per entity to prevent arbitrary
  `ORDER BY` injection via query params.
- **`synchronize: true` instead of migrations**: given the same-day deadline
  for this assignment, schema sync is used instead of writing/maintaining
  migration files. In a production codebase this would be replaced with
  versioned TypeORM migrations before the first deploy.
- **Cancel vs. status update are separate endpoints**: `PATCH /orders/:id/cancel`
  additionally restocks every item's product quantity and is blocked once an
  order is `DELIVERED` or already `CANCELLED`; `PATCH /orders/:id/status` is a
  general status transition endpoint that also refuses to touch a cancelled
  order.

## API Documentation

Full interactive documentation (all endpoints, request/response schemas, and
a built-in "Try it out" + Bearer-token auth flow) is served at:

**http://localhost:3001/api/docs**

### Endpoint summary

| Method | Path                  | Auth | Description |
|--------|-----------------------|------|-------------|
| POST   | `/auth/register`      | No   | Register a new user, returns JWT |
| POST   | `/auth/login`         | No   | Log in, returns JWT |
| POST   | `/products`           | Yes  | Create a product |
| GET    | `/products`           | Yes  | List products (pagination, category/name/price filters, sorting) |
| GET    | `/products/:id`       | Yes  | Get a product by id |
| PATCH  | `/products/:id`       | Yes  | Update a product |
| DELETE | `/products/:id`       | Yes  | Delete a product |
| POST   | `/orders`             | Yes  | Create an order (auto-generates Order ID) |
| GET    | `/orders`             | Yes  | List orders (pagination, status/date filters, sorting) |
| GET    | `/orders/:id`         | Yes  | Get an order by id |
| PATCH  | `/orders/:id/status`  | Yes  | Update order status |
| PATCH  | `/orders/:id/cancel`  | Yes  | Cancel an order (restocks items) |

## Known Limitations / Possible Improvements

- No automated test suite (unit/e2e) — out of scope for the same-day deadline.
- No TypeORM migrations — using `synchronize: true` instead (see above).
- No role-based access control — every authenticated user can manage every
  product/order; a real system would likely scope orders to their owner
  and/or add an admin role.
- No refresh tokens — access tokens are long-lived (`JWT_EXPIRES_IN`) rather
  than short-lived-plus-refresh.
