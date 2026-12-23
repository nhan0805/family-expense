# Family Expense — Project Map

## Project overview

Family Expense is a Vietnamese, mobile-first Progressive Web App for managing family income, expenses, budgets, recurring transactions, savings books, physical gold, catalogs, members and Excel data. Amounts are VND and dates use `Asia/Ho_Chi_Minh`. The application supports a demo/local fallback when Supabase is not configured.

The browser is a React application backed by Supabase Auth, PostgreSQL, RLS, RPCs and Deno Edge Functions. Cloudflare Pages hosts the frontend. Gemini is used only behind Edge Functions for transaction suggestions, natural-language search filters and dashboard summaries; the user confirms any suggested transaction before saving.

## Technology stack

| Area | Technology | Source of truth |
|---|---|---|
| Frontend | React 19, TypeScript strict, Vite | `src/`, `vite.config.ts` |
| Routing/UI | React Router, Tailwind CSS, Lucide icons | `src/App.tsx`, `src/index.css` |
| Server state | TanStack Query | `src/main.tsx`, page components |
| Forms/validation | React Hook Form, Zod | `src/pages/`, `src/lib/domain.ts` |
| Charts/PWA | Recharts, vite-plugin-pwa | `src/pages/Dashboard.tsx`, `vite.config.ts` |
| Database/auth | Supabase PostgreSQL, Auth, RLS, RPC | `supabase/migrations/`, `src/lib/supabase.ts` |
| Server integrations | Supabase Edge Functions on Deno | `supabase/functions/` |
| AI/email | Google Gemini API, Brevo SMTP API | Edge Functions and Supabase secrets |
| Hosting | Cloudflare Pages Git integration | External Pages project; `.github/workflows/` verifies builds |
| Tests | Vitest, Testing Library, Playwright, pgTAP | `vite.config.ts`, `playwright.config.ts`, `supabase/tests/` |
| Package manager | pnpm | `package.json`, `pnpm-lock.yaml` |

## Repository structure

```text
/
├── src/
│   ├── components/       Shared layout, feedback, fields, tabs and transaction row UI
│   ├── context/          Auth/family bootstrap, language and theme state
│   ├── lib/              Domain models, validation, API/RPC adapters, AI and imports
│   ├── pages/            Routed screens and page-level tests
│   ├── test/              Vitest setup
│   ├── App.tsx            Route tree and auth/layout composition
│   └── main.tsx           React, providers and TanStack Query bootstrap
├── supabase/
│   ├── migrations/        Schema, constraints, RLS, RPCs and scheduled jobs
│   ├── functions/         Deno Edge Functions and scoped rules
│   ├── tests/             pgTAP database/security tests
│   ├── config.toml        Auth URLs and function JWT settings
│   └── AGENTS.md          Database-specific rules
├── scripts/               Excel migration, performance and staging operations
├── tests/e2e/             Playwright browser flows
├── docs/                  Stable architecture, privacy, deploy and operations docs
├── .agent/skills/         Project-specific repeatable agent workflows
├── .github/workflows/     CI, preview verification, Supabase deploy and staging drill
├── public/                PWA assets and SPA/offline routing helpers
├── AGENTS.md              Permanent agent rules
├── HANDOFF.md             Current development state only
├── CHANGELOG.md           Historical meaningful changes
└── README.md              Human setup and feature documentation
```

Generated/dependency output such as `node_modules/`, `dist/`, `coverage/`, Playwright reports and Supabase temp state is not application source and must not be used as architecture context.

## Major application modules

### Bootstrap, auth and family context

- `src/main.tsx` creates the browser root, theme/language/feedback/query providers and query defaults.
- `src/App.tsx` defines login, reset-password, family onboarding and authenticated routes.
- `src/context/AppContext.tsx` loads the authenticated user, active family, role and catalogs; it also preserves demo fallback behavior and exposes family/member/catalog mutations.
- `src/context/LanguageContext.tsx` and `src/context/ThemeContext.tsx` own cross-cutting presentation preferences.
- `src/components/ui/` owns shared UI behavior: `Dialog` handles portal/focus/Escape/restore, `StatusMessage` handles accessible status tones, and `Primitives.tsx` provides the shared keyboard-aware `Tabs`, `IconButton` and field contract used by routed screens.

### Transactions

- `src/pages/Transactions.tsx` handles filters, pagination, bulk actions, deletion and confirmation. Due planned transactions are surfaced and confirmed from `src/components/BudgetNotifications.tsx`.
- `src/pages/TransactionForm.tsx` handles create/edit/copy and AI-assisted entry.
- `src/components/TransactionRow.tsx` renders responsive desktop/mobile transaction rows.
- `src/lib/transactionsApi.ts` maps rows and calls family-scoped RPC/table queries. `src/lib/transactionDraft.ts`, `src/lib/quickTransactionSearch.ts` and `src/lib/domain.ts` hold reusable transaction logic.
- Planned recurring rows are created by the database scheduled job; active screens refetch server queries every 30 seconds and on window focus.

### Dashboard and budgets

- `src/pages/Dashboard.tsx` loads aggregate facts, trends, recent and due transactions and the AI summary.
- `src/pages/Budgets.tsx`, `src/lib/budgetsApi.ts`, `src/lib/budget.ts` and `src/lib/budgetNotifications.ts` implement monthly budgets, totals and alerts.
- Dashboard aggregate and budget RPCs keep large calculations in PostgreSQL rather than relying only on browser state.

### Savings, gold and securities assets

- `src/pages/Assets.tsx` is the asset ledger for savings books, physical gold and a lightweight securities portfolio. Active family members can create/edit/close/archive savings books, record interest/withdrawal/fee/settlement movements, update the shared gold buy-back price, sell a quantity from the aggregate gold holding, add securities deposits by date, enter the securities portfolio's current value manually, and record a full-portfolio sale.
- `src/lib/assets.ts` contains validation, maturity/interest calculations, aggregate gold quantity/average-cost/P&L helpers, dated securities investment/current-value/realized-P&L helpers and the local-storage fallback. `src/lib/assetsApi.ts` maps asset rows and calls the family-scoped RPCs.
- Asset migrations `202609160001_asset_management.sql`–`202609160006_delete_assets_with_transactions.sql`, `202609170003_aggregate_gold_sales.sql` and `202612230001_securities_asset_management.sql` add the asset tables, repair linked transaction writes, store one shared family buy-back price, calculate savings maturity in a trigger, expose active-member RLS/RPC access, support aggregate gold sales and add the securities ledger. Asset mutations atomically create linked `transactions` with source `asset`: deposits and securities investments are expenses, interest/withdrawals/gold sales/securities sale proceeds are income, and savings fees are expenses. Aggregate gold sales allocate history across purchase lots but create one income transaction; securities sale history stores the active invested cost, actual proceeds and positive or negative realized P/L.
- `get_asset_summary` returns all-time actual net cash (`income - expenses`), the shared buy-back price, the current savings/gold list and securities invested/current/P&L values for the Dashboard, independent of the selected spending-period charts. Dashboard total assets equals net cash + savings + gold estimate + securities current value; invested securities value is not added a second time.

### Recurring transactions

- `src/pages/RecurringExpenses.tsx`, `src/lib/recurringExpensesApi.ts` and `src/lib/recurringExpense.ts` implement template CRUD, pause/resume, due generation, history, restore and permanent deletion.
- Migrations `202609050001`–`202609050005` define the recurring schema, idempotent occurrence runs, hardening and owner-only deletion/restore RPCs.

### Catalogs and members

- `src/pages/Catalogs.tsx` manages purposes, expense types, payment methods and icons.
- `src/pages/Members.tsx` manages owner/member access and display names through guarded RPCs.
- Catalog and member authorization is enforced in Supabase; UI role checks are only a presentation layer.

### Import/export and data tools

- `src/pages/ImportExport.tsx` handles Excel template import, CSV export, data summary and active-member email export. Khi chưa cấu hình Supabase, `src/lib/localDemoStorage.ts` lưu dữ liệu demo theo `local-family` trên trình duyệt.
- `src/lib/importExcel.ts`, `src/lib/templateImport.ts`, `src/lib/importSummary.ts` and `src/lib/templateTypes.ts` implement parsing, normalization, duplicate handling and validation.
- `supabase/functions/email-transactions/` sends active-member-requested CSV exports through Brevo; credentials remain server-side.

### Edge Functions and AI

| Function | Responsibility | Provider/data boundary |
|---|---|---|
| `parse-expense` | Suggest one transaction from natural language | Gemini; validates output; does not save automatically |
| `search-transactions` | Turn natural language into structured transaction filters | Gemini when needed; results are applied by the frontend through family-scoped queries |
| `summarize-dashboard` | Serve a fresh cached summary or generate one from aggregate facts | `get_ai_dashboard_context` validates the family/date scope and returns cache hits before aggregation; Gemini receives aggregate facts rather than raw transaction lists |
| `email-transactions` | Email active-member-authorized CSV export | Brevo; queries by authenticated user/family |

All functions verify JWT and membership, validate inputs, use the shared CORS/HTTP helpers in `supabase/functions/_shared/`, enforce rate/timeout behavior and read secrets with `Deno.env.get`. Email export is additionally limited by `consume_email_export_slot` to three sends per user per hour. Semantic embedding functions/tables were removed from the current production path; do not reintroduce them without an explicit design decision.

The browser keeps the standard Supabase client on a 15-second request budget for CRUD/RPC traffic and uses a separate 30-second client for AI Edge Functions, whose Gemini calls may take up to 25 seconds. Catalog context is cached for 60 seconds and dashboard summaries for 5 minutes; cache hits do not consume an AI request slot.

## Data flow

### Authenticated cloud flow

```text
Browser route
  → AppContext/session + family_id
  → page query or src/lib adapter
  → Supabase table/RPC or verified Edge Function
  → PostgreSQL/RLS or external provider
  → validated response
  → TanStack Query/cache and UI
```

### Transaction creation

```text
Form/import/AI suggestion
  → Zod/domain validation and catalog ID checks
  → Supabase insert/RPC scoped by family_id
  → invalidate affected queries after success
  → render persisted transaction
```

AI suggestions and imported values are untrusted. AI never writes a transaction directly; import writes are batch-audited and duplicate-aware.

### Asset mutation

```text
Active family member form validation
  → savings/gold/securities RPC locks the asset rows and inserts its linked cash transaction
  → invalidate asset, transaction, dashboard and budget queries
  → render the persisted asset and transaction
```

### Recurring transaction generation

```text
Supabase pg_cron
  → generate_due_recurring_transactions()
  → idempotent recurring_transaction_runs
  → planned transactions
  → browser refetch/focus refresh
  → user confirmation
```

### New-family catalog defaults

```text
Catalog migration seeds an initial snapshot; a family owner can promote
their active catalogs from the Catalogs screen
  → system catalog template tables
  → saved automatic transaction mapping template
  → create_family()/seed_family_defaults()/seed_automatic_transaction_defaults()
  → new family receives copied catalogs and automatic transaction mappings
```

The system catalog template is configuration rather than tenant data. It has
RLS with no direct client table privileges and is updated only through the
owner-guarded promotion RPC exposed from the Catalogs screen. When no
template exists, new-family onboarding keeps using the built-in catalog
fallback; required savings/gold codes remain present even when the source
family has customized labels. The seven asset automatic-transaction mappings
are stored separately by stable purpose/category codes and payment-method name;
promoting a catalog snapshot requires all seven saved mappings to point to
active family catalog rows.

## Core entities and relationships

- `families` owns the tenant boundary.
- `family_members` links authenticated users to a family with owner/member role and active status.
- `purposes`, `expense_types`, `payment_methods` and `beneficiaries` are family-scoped catalogs.
- `system_catalog_template_items` and `system_catalog_template_meta` store the global catalog snapshot used for future family onboarding; they are only writable through the owner-guarded promotion RPC.
- `system_automatic_transaction_template` stores the global seven-operation mapping snapshot used when new-family automatic defaults are seeded; it has no direct client privileges.
- `transactions` belongs to a family and references catalogs; soft deletion uses `deleted_at`. Amount is positive; `transaction_type` determines income/expense net meaning.
- `budgets` belongs to a family/month/purpose and is guarded by budget visibility rules.
- `recurring_transactions` stores templates; `recurring_transaction_runs` records idempotent occurrences; generated `transactions` link back with `recurring_transaction_id`.
- `savings_accounts` stores a savings book and its current balance; `savings_movements` stores opening, interest, withdrawal, fee and settlement history.
- `gold_assets` stores one purchase record per buy date/price; `gold_sales` stores the internal lot allocations for aggregate sales and their shared linked income transaction. The estimated sell value uses the shared family shop buy-back price, while cost and P/L use the remaining lots' weighted average cost.
- `securities_assets` stores one family portfolio and its manually entered current value; `securities_investments` stores each dated capital deposit; `securities_sales` stores full-sale proceeds and realized P/L against the active deposits. Securities deposits and sale proceeds have separate automatic transaction mappings.
- `import_batches` and `import_issues` audit Excel imports.
- `ai_usage_logs` records minimal AI request metadata and is subject to retention; AI cache/RPC access is server-controlled where configured.

The authoritative schema and policy definitions are the ordered SQL migrations, not this document.

## Important entry points

### Browser routes

| Route | Screen |
|---|---|
| `/dang-nhap` | Login, sign-up, magic link and password reset request |
| `/dat-lai-mat-khau` | Password reset completion |
| `/tao-gia-dinh` | Family onboarding |
| `/` | Dashboard |
| `/giao-dich` | Transaction list, filters and planned confirmation |
| `/giao-dich/moi`, `/giao-dich/:id` | Create/edit transaction |
| `/cai-dat` | Settings tabs for default filters and automatic transactions |
| `/cai-dat/giao-dich` | Backward-compatible redirect to `/cai-dat?tab=filters` |
| `/tai-san` | Savings books, gold and securities assets |
| `/ngan-sach` | Budgets |
| `/chi-phi-dinh-ky` | Recurring templates and runs |
| `/danh-muc` | Catalog management |
| `/thanh-vien` | Family members |
| `/du-lieu` | Import/export and email export |

### Backend entry points

- Migrations and RPCs: `supabase/migrations/`.
- Edge Functions: `supabase/functions/*/index.ts`; shared date/CORS/HTTP helpers: `supabase/functions/_shared/`.
- Local DB/security tests: `supabase/tests/*.sql` through `supabase test db --local`.
- GitHub deploy entry: `.github/workflows/supabase-deploy.yml`.

## External services and configuration

| Service | Used for | Configuration names | Failure considerations |
|---|---|---|---|
| Supabase Auth/Postgres | Login, tenant data, RLS, RPC, cron | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, workflow Supabase secrets/vars | Membership, RLS and network errors must be surfaced; demo fallback only applies when cloud is not configured |
| Gemini | AI suggestion/search/summary | `GEMINI_API_KEY`, `GEMINI_MODEL` in Supabase secrets | Quota, timeout, malformed JSON and rate limit; allow manual fallback |
| Brevo | Active-member email export | `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME` in Supabase secrets | Provider/quota failure must not expose credentials or financial data; app quota is 3 sends/user/hour and provider timeout is 15 seconds |
| Edge CORS | Browser access to verified functions | Optional `CORS_ALLOWED_ORIGINS` environment value | Defaults to known Pages/local origins; unknown origins do not receive CORS permission |
| Cloudflare Pages | Frontend preview/production hosting | Pages dashboard build settings and `VITE_*` deploy environment values | Git integration builds from PR/main; verify merge-commit deployment and HTTP 200 |

Never put secret values in this map, changelog, handoff or source code.

## Deployment architecture

- Local development uses Vite (`pnpm dev`) and either demo fallback or a local/isolated Supabase project. Supabase local tests require the CLI/container runtime.
- Pull requests run CI quality, E2E, DB/security checks and a secret-free frontend build verification. Cloudflare Pages Git integration creates the preview deployment externally.
- A merge to protected `main` triggers the final CI and Cloudflare Pages production build. Changes under `supabase/migrations/`, `supabase/functions/` or `supabase/config.toml` also trigger the Supabase production workflow.
- Production deploy is Git-based. Do not use `wrangler pages deploy` for the normal production path.
- For schema/frontend contract changes, validate the migration and ensure the backend is available before relying on the new frontend contract. Rollback of frontend does not automatically rollback database migrations.

## Source-of-truth boundaries

- Permanent agent rules: `AGENTS.md` plus scoped Supabase `AGENTS.md` files.
- Stable architecture: this file and the solution architecture document.
- Current state: `HANDOFF.md`.
- History: `CHANGELOG.md`.
- Human setup/features: `README.md`.
- Deploy/operations details: `docs/DEPLOY_RUNBOOK.md`, `docs/RELEASE_GOVERNANCE.md`, `docs/OPERATIONS_RUNBOOK.md`.
- Database contract: ordered SQL migrations and pgTAP tests.
- AI/privacy contract: Edge Function source and `docs/AI_PRIVACY.md`.
