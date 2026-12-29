# FreshFlow

**FreshFlow** is a full-stack perishable inventory management web application built for small grocery shops, cafés, and canteens. It tracks stock from receiving to usage or disposal at the **physical batch level**, combining an immutable PostgreSQL movement ledger with server-authoritative **FEFO/FIFO** allocation, timezone-aware expiry monitoring, and waste cost reporting.

---

## Key Features

- **Product Catalogue & Unit Conversions**
  - Manage products with base units (`kg`, `litre`, `piece`), categories, SKU/barcode, default storage locations, default shelf life, and expiry warning windows.
  - Lifecycle controls (`active` → `discontinued` → `archived`) enforced at the database level (products cannot be archived while stock remains on hand, and base units lock once batches exist).
  - Product-specific, versioned input unit conversions (e.g., `box`, `crate`, `g`, `ml`, `packet`) with conversion factor snapshots saved on every stock movement.
- **Batch-Level Goods Receiving**
  - Draft, confirm, or cancel multi-line goods receipts (`draft` → `confirmed` / `cancelled`) with idempotency keys.
  - Every confirmed receipt line creates a distinct physical batch with its own expiry date/precision, supplier, storage location, and optional purchase cost.
- **Timezone-Aware Expiry Monitoring**
  - Evaluates batch status against the business timezone (`Asia/Kolkata` by default): `expired`, `expires_today`, `expiring_soon`, `unknown_expiry`, `normal`, `not_tracked`, and `depleted`.
  - Surface alerts for expired, expiring-soon, and unknown-expiry batches on the dashboard and reports.
- **Server-Authoritative FEFO & FIFO Usage**
  - **FEFO (First Expired, First Out)** for expiry-tracked products; **FIFO (First In, First Out)** for non-expiry-tracked products.
  - Excludes `expired` and `unknown_expiry` stock from automatic allocation.
  - Two-step preview and confirmation flow: the backend recalculates and validates allocations inside a PostgreSQL transaction at confirmation time and prevents negative stock.
- **Waste Tracking & Cost Transparency**
  - Record waste against specific batches with reason codes and immutable unit/total cost snapshots.
  - Reports explicitly separate known waste cost from unpriced allocations so missing costs never understate totals silently.
- **Immutable Ledger & Balance Reconciliation**
  - Append-only `stock_movements` and signed `movement_allocations` act as the source of truth, paired with cached `batch_balances` and a `v_batch_ledger_reconciliation` view to detect discrepancies.
  - Exact decimal arithmetic using `decimal.js` (avoiding floating-point rounding drift).
- **Cloud-Ready Security & Demo Gate**
  - Optional shared-demo passcode gate (`POST /api/auth/login`) issuing signed JWTs (`DEMO_ACCESS_CODE` + `DEMO_AUTH_SECRET`), strict CORS allowlisting, API/login rate limiting, and verified TLS support for Supabase.

---

## Tech Stack

| Layer | Technologies |
| --- | --- |
| **Frontend** | React 19, Vite 6, React Router 7 |
| **Backend** | Node.js (>= 20), Express 5, `pg`, `decimal.js`, `jsonwebtoken`, `express-rate-limit`, `cors` |
| **Database** | PostgreSQL (16 tables, 2 views, 17 PL/pgSQL functions/triggers) — local PostgreSQL or Supabase |
| **Deployment** | Vercel (frontend SPA), Render / Node.js host (backend API), Supabase (PostgreSQL) |

---

## Project Structure

```text
freshflow/
├── backend/
│   ├── db.js                     # PostgreSQL connection pool (local DB_* or cloud DATABASE_URL + TLS)
│   ├── server.js                 # Express app, CORS, rate limiting, auth gate, route wiring
│   ├── lib/                      # Audit logging, decimal math, date/unit helpers, transactions, demo auth
│   ├── routes/                   # REST endpoints: auth, products, receipts, usage, waste, inventory, reference
│   ├── services/                 # Transactional business logic for receipts, FEFO/FIFO usage, and waste
│   ├── sql/
│   │   ├── 001_schema.sql        # Full PostgreSQL schema (tables, views, triggers, constraints)
│   │   └── 002_seed_demo.sql     # Idempotent seed (measurement units, demo business, starter product)
│   ├── scripts/                  # Migration runner, demo owner seeder, Supabase & hardening verifiers
│   └── tests/                    # Automated Node test suite (phase1_core through phase7_e2e)
├── frontend/
│   ├── src/
│   │   ├── api/client.js         # API client with bearer token & 401 session handling
│   │   ├── components/           # Layout, StatusBadge, FeedbackBanner, QuickAddProductModal, StateBoxes
│   │   ├── pages/                # Dashboard, Products, Receive Stock, Inventory, Usage, Waste, Reports, Demo Login
│   │   └── styles/               # Design tokens and global styles
│   ├── vercel.json               # SPA rewrite rules for Vercel
│   └── vite.config.js            # Vite config with local /api & /health proxy to port 5000
└── docs/
    └── docs/                     # Implementation plan, functional design, database design & amendments
```

---

## Local Development Setup

### Prerequisites

- **Node.js** `>= 20.0.0`
- **PostgreSQL** (local instance or Supabase)

### 1. Clone the repository

```bash
git clone https://github.com/Jegan-SK/FreshFlow.git
cd FreshFlow
```

### 2. Configure and initialize the backend

```bash
cd backend
npm install
```

Create `backend/.env` from `backend/.env.example`:

```bash
cp .env.example .env
```

Update `backend/.env` with your local PostgreSQL credentials (and create the `freshflow_db` database in PostgreSQL if it does not exist yet), then run migrations and seed the demo owner:

```bash
npm run migrate
npm run seed:demo
```

Start the API server (defaults to `http://localhost:5000`):

```bash
npm start
```

### 3. Configure and start the frontend

In a new terminal:

```bash
cd frontend
npm install
cp .env.example .env
npm run dev
```

Open `http://localhost:5173`. During local development, leave `VITE_API_BASE_URL` blank so Vite proxies `/api` and `/health` directly to `http://localhost:5000`.

---

## Environment Variables

### Backend (`backend/.env`)

| Variable | Required | Description |
| --- | --- | --- |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | Local only | Local PostgreSQL connection settings (used when `DATABASE_URL` is unset). |
| `DATABASE_URL` | Cloud only | PostgreSQL connection string (e.g., Supabase pooler URL); overrides `DB_*`. |
| `DB_SSL_CA_PATH` | Optional | Path to CA certificate file (e.g., Supabase root CA on Render). |
| `DB_SSL` | Optional | Explicit TLS mode (`true`/`require`/`verify-full`/`false`). |
| `DB_POOL_MAX` | Optional | Max pool connections (defaults to `5` with `DATABASE_URL`, `10` locally). |
| `PORT`, `HOST` | Optional | Server binding (defaults to `5000` and `0.0.0.0`). |
| `NODE_ENV` | Production | Set to `production` in deployed environments. |
| `CORS_ORIGINS` | Production | Comma-separated allowed browser origins (e.g., `https://your-app.vercel.app`). |
| `DEMO_BUSINESS_ID` | Yes | Active business UUID matching `businesses.id` (seeded default: `f05c5653-873d-4a3d-bd3d-7b931c7a97ca`). |
| `DEMO_ACCESS_CODE` | Production | Shared passcode for the demo access gate (omit locally for open local dev). |
| `DEMO_AUTH_SECRET` | Production | Random JWT signing secret (>= 16 chars) required when demo access gate is enabled. |
| `DEMO_TOKEN_TTL` | Optional | JWT expiry duration (default `2h`). |
| `API_RATE_LIMIT_MAX`, `API_RATE_LIMIT_WINDOW_MS` | Optional | Global `/api` rate-limit configuration (defaults: `300` requests / 15 min). |
| `DEMO_LOGIN_RATE_LIMIT_MAX`, `DEMO_LOGIN_RATE_LIMIT_WINDOW_MS` | Optional | Login endpoint rate-limit configuration (defaults: `10` attempts / 15 min). |

### Frontend (`frontend/.env`)

| Variable | Description |
| --- | --- |
| `VITE_API_BASE_URL` | Leave empty locally to use the Vite proxy. Set to your deployed backend URL (no trailing slash) in production (e.g., `https://freshflow-api.onrender.com`). |

---

## API Overview

| Group | Method & Path | Description |
| --- | --- | --- |
| **Health** | `GET /health` | Service status, DB connectivity, and whether demo auth is enabled. |
| **Auth** | `POST /api/auth/login` | Authenticate with the shared demo passcode and receive a JWT. |
| | `GET /api/auth/session` | Validate the current bearer token session. |
| **Products** | `GET /api/products` | List products (supports `status` and `search` filters). |
| | `POST /api/products` | Create a new catalogue product. |
| | `GET /api/products/:id` | Get product details, active unit conversions, and inventory summary. |
| | `PATCH /api/products/:id` | Update permitted product metadata or status. |
| | `GET /api/products/:id/conversions` | List unit conversions for a product. |
| | `POST /api/products/:id/conversions` | Create or version a product unit conversion. |
| **Receipts** | `GET /api/receipts` | List goods receipts (optional `status` filter). |
| | `GET /api/receipts/:id` | Get receipt header, line items, and created batches. |
| | `POST /api/receipts` | Create a draft or immediately confirmed goods receipt (idempotent). |
| | `POST /api/receipts/:id/confirm` | Confirm a draft receipt and atomically create movements, batches, and balances. |
| | `POST /api/receipts/:id/cancel` | Cancel a draft receipt. |
| **Usage** | `POST /api/usage/preview` | Preview FEFO/FIFO batch allocation without mutating stock. |
| | `POST /api/usage` | Record stock usage with transactional server-side allocation. |
| **Waste** | `POST /api/waste/preview` | Preview batch-level waste allocation and estimated cost snapshot. |
| | `POST /api/waste` | Record waste against specific batches with reason and cost snapshots. |
| **Inventory** | `GET /api/inventory` | Product-level inventory summary (on-hand, available, expired, expiring soon, known value). |
| | `GET /api/inventory/batches` | Batch-level inventory from `v_batch_inventory`. |
| | `GET /api/inventory/expiring` | Expiring, expired, and unknown-expiry alert batches. |
| | `GET /api/inventory/movements` | Movement ledger history with per-batch allocations. |
| | `GET /api/inventory/waste-summary` | Waste totals by product and reason, separating priced vs. unpriced allocations. |
| | `GET /api/inventory/reconciliation` | Compare cached `batch_balances` against the signed allocation ledger. |
| **Reference** | `GET /api/units` | Active measurement units and decimal precision rules. |
| | `GET /api/locations`, `POST /api/locations` | List or create business storage locations. |

---

## Database Schema Highlights

Defined in [`backend/sql/001_schema.sql`](backend/sql/001_schema.sql), the PostgreSQL schema includes **16 tables**, **2 views**, and **17 PL/pgSQL functions/triggers**:

- **Core tables:** `businesses`, `users`, `business_members`, `storage_locations`, `measurement_units`, `products`, `product_unit_conversions`, `goods_receipts`, `goods_receipt_items`, `batches`, `stock_movements`, `movement_allocations`, `batch_balances`, `shortfalls`, `shortfall_resolutions`, `audit_logs`.
- **Views:** `v_batch_inventory` (derived expiry statuses and available/expired quantities) and `v_batch_ledger_reconciliation` (cache vs. ledger verification).
- **Database-enforced invariants:**
  - Confirmed movements, allocation quantities, closed receipts, and audit logs are immutable via triggers.
  - Product base units cannot change once batches exist, and products cannot be archived with non-zero stock.
  - Date-only events and batch expiry dates are normalized consistently in the business timezone.

---

## Testing & Verification

From the `backend/` directory:

```bash
# Run the full automated test suite (phases 1–7, including end-to-end flows)
npm test

# Verify demo authentication gate and security hardening
npm run verify:hardening

# Test Supabase connectivity (requires backend/.env.supabase)
npm run test:supabase-connection

# Run migrations and seed demo owner directly against Supabase
npm run migrate:supabase
npm run seed:demo:supabase
```

---

## Cloud Deployment Notes

- **Database (Supabase):** Apply `backend/sql/001_schema.sql` and `backend/sql/002_seed_demo.sql` using `npm run migrate:supabase`, then run `npm run seed:demo:supabase`.
- **Backend (Render / Node host):** Deploy `backend/` with `npm start`, `NODE_ENV=production`, `DATABASE_URL`, `DB_SSL_CA_PATH`, `CORS_ORIGINS`, `DEMO_BUSINESS_ID`, `DEMO_ACCESS_CODE`, and `DEMO_AUTH_SECRET`.
- **Frontend (Vercel):** Deploy `frontend/` with `VITE_API_BASE_URL` pointing to the backend URL. [`frontend/vercel.json`](frontend/vercel.json) handles client-side route rewrites.

---

## Design Documentation

Detailed functional and database design documents are available in [`docs/docs/`](docs/docs/):

- [`01_Implementation_Plan.md`](docs/docs/01_Implementation_Plan.md)
- [`02_Functional_Design_Draft_0.3.md`](docs/docs/02_Functional_Design_Draft_0.3.md)
- [`03_Database_Design_Draft_1.1.md`](docs/docs/03_Database_Design_Draft_1.1.md)
- [`04_Database_Design_Amendment_Draft_1.2.md`](docs/docs/04_Database_Design_Amendment_Draft_1.2.md)
