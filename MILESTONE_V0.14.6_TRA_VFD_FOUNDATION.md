# TRA VFD provider integration: foundation (provider-neutral)

**Not connected to TRA yet.** No provider adapter is bundled, so nothing is sent and no receipt can be labelled fiscal.

## Added
- `fiscalCore.ts` (pure rules): statuses, stable reference `MSG-<sale id>`, pre-submission validation (provider, TIN, VRN, VFD serial, tax mapping, totals), `pending`/`unknown` are queried before any resend, rejected sales are never auto-resent, an "accepted" answer must carry receipt no., code, https URL and timestamp.
- `fiscalService.ts` + tables `fiscal_providers`, `fiscal_tax_mappings`, `fiscal_transactions`, `fiscal_receipts`, `fiscal_audit_logs`. Fiscal receipts and the audit log are append-only (SQL triggers); fiscalised/cancelled sales cannot change status. The attempt is saved before the network call. The submission queue is folded into `fiscal_transactions` (attempts, next_attempt_at) instead of a separate table.
- `fiscalProvider.ts`: adapter interface; the only bundled adapter refuses.
- Receipt: `tra` data prints "TRA FISCAL RECEIPT", verification URL and a native ESC/POS QR; `traPending` prints a "not a fiscal receipt" warning.
- Settings page (provider, environment, TIN/VRN/serial, tax-code mapping, history, audit). Tax rates are not hard-coded.
- Tests: `tests/fiscalCore.test.ts`, `tests/e2e/fiscal.test.ts` (timeout then query with no duplicate, rejection, incomplete response, immutability).

## Still to do (needs the provider, credentials and a Rust build)
1. Provider adapter in Rust (HTTPS and credentials in protected storage), written against the provider's current documentation after onboarding. DigiTax's docs could not be fetched here.
2. Hook `processFiscalQueue` to a timer and to sale completion; reprint UI using `getFiscalReceipt`; Z-report and credit-note flows per provider.
3. Provider approval and TRA-approved offline procedure before any production use.

## Hybrid fiscalisation (r6)
- Sales are always saved locally first. After each sale the till queues it and, when online, tries to fiscalise within 8 s without holding up the cashier (`fiscalHybrid.ts`).
- Owner-set offline policy (Production only; Sandbox never blocks): **block** (no sale while offline) or **queue** (sell now, fiscalise later). Queue works only after the owner confirms the provider and TRA approved delayed fiscalisation.
- Background runner retries every 60 s and on reconnect, oldest first, always via the original reference (no duplicates). Choosing a provider switches fiscal recording on.
- Warnings: sales waiting longer than the owner's limit, and rejected sales. Reversed sales are not counted.
- Receipts and reprints resolve their wording at print time: stored fiscal details if fiscalised, a "not a TRA fiscal receipt" warning if live but not yet fiscalised, otherwise unchanged.
- Still no provider adapter, so nothing is sent until one is installed.

## DigiTax Tanzania adapter (r8)
Source: https://tz.docs.digitax.tech (API reference + openapi.yaml, read 2026-12-02). Base `https://api.digitax.tech/tz/v1`, header `X-API-Key`.
- `src/digitaxAdapter.ts` (pure, tested against a fake DigiTax): creates a walk-in customer and one DigiTax item per Msingi item + tax type (ids remembered in `fiscal_remote_ids`), then `POST /invoices` with `trader_invoice_number` = Msingi's reference, `INCLUSIVE` amounts, and payment types.
- Statuses: ISSUED -> fiscalised (needs receipt no., verification code, https URL, issued_at); PENDING/SUBMITTED -> waiting; FAILED -> rejected. HTTP 400/412 -> rejected. 401/403/404/429/5xx and network errors -> outcome uncertain, retried (never a rejection).
- 409 (duplicate number) = DigiTax already has it: the adapter finds the original by listing invoices from the sale date and reports ITS state. No second invoice.
- A FAILED invoice needs a new number (DigiTax rule): owner clicks "Authorise correction", reason required; the sale gets reference `MSG-…-R1`, the old attempt stays in the audit log.
- Tax codes are DigiTax tax types (STANDARD, ZERO_RATED, SPECIAL_RATE, SPECIAL_RELIEF, EXEMPTED) entered in Settings. Payment: Cash->CASH, Mobile money->EMONEY, Card->CCARD, credit->INVOICE. **Bank has no DigiTax type**: enter one in Settings (key `pay:Bank`) after confirming with DigiTax, or bank sales will not be sent.
- Discounts: DigiTax receives the charged unit amount (the docs do not say whether `fixed_discount` is per unit or per line), with the discount named in the description. Z reports are automatic on DigiTax's side.

### ASSUMPTIONS to confirm in the DigiTax sandbox
walk-in (`NO_IDENTIFICATION`) customer accepted for retail; `pagination.next` is passed back as `after`; a one-shilling rounding difference between Msingi and DigiTax totals; items may be created with the first-seen unit price. Credit notes/refunds are not in the public docs: ask DigiTax.

## API key storage and the Rust connection (r9)
- `src-tauri/src/fiscal.rs`: commands `fiscal_key_status`, `fiscal_key_save`, `fiscal_key_clear`, `fiscal_http`. The key is kept in the OS protected store (macOS Keychain / Windows Credential Manager via `keyring`); the web view can save, clear and ask "saved?", never read it. `fiscal_http` sends only to `https://api.digitax.tech/tz/v1`, GET/POST only, 20 s timeout, no redirects, key marked sensitive and scrubbed from error text. Network failure = error (sale stays "outcome uncertain"); HTTP statuses are returned as statuses.
- `src-tauri/src/fiscal_rules.rs`: host/path/method/key-format rules with unit tests (`cargo test --lib`, also run by the GitHub workflow).
- Settings: "API key" box (hidden input, "Key saved" status, Save / Remove).
- **Cargo.toml gained `reqwest` (rustls) and `keyring`; Cargo.lock is NOT refreshed** (no internet where this was written). Both build scripts run `cargo metadata` first, which updates it. Keep the refreshed Cargo.lock with the source afterwards.
- **The Rust command code has not been compiled.** The rule logic was tested with rustc; the command code was only type-checked against stand-ins for the three crates. Expect to run the first real build and send back any compiler message.
- Removed: the old "TRA fiscal queue" page (manual matching list) and the "enter receipt number from your EFD/VFD" box on the till. The page is now "TRA fiscalisation" (settings, key, submission history). The `fiscal_queue` table stays: it holds each sale's snapshot that is sent to the provider.


## Go-live gate and "Fiscalise now" (r10)
- Switching from Sandbox to Production is blocked until a checklist is fully ticked: provider chosen; business name, TIN and VFD serial filled; all tax codes and the Bank payment type set; API key saved; Test connection succeeded; at least one sale fiscalised by the provider; the owner confirms the provider confirmed in writing that the business is live with TRA; the owner confirms the printed receipt was checked against the provider's required fields. (`fiscalCore.liveChecklist`, tested.)
- Each sale that is waiting (not sent, pending, uncertain) has a **Fiscalise now** button in the submission history. It uses the same safe path as the background runner (query the original reference first, never a second receipt).
- This gate cannot make the business live. Going live still needs the Rust build, sandbox tests and the provider's/TRA's approval.

## Printer note, test-page QR, Stock tiles (r11)
- Quick sale printer note rewritten: a receipt is labelled "TRA fiscal receipt" only after the provider fiscalised the sale; in system-dialog mode it also says the QR prints only with direct printing.
- "Print test page" now ends with a sample QR (opens a harmless example page) to check the printer draws and a phone scans it.
- Stock summary tiles: the base layout styles were missing (label, value and note ran together). Added `.stats` / `.stat` styles; label, value and note now sit on separate lines, tiles side by side.

## r12 - Reports, charts and the Accountant role
- Insights and alerts: column charts and pie/donut charts replace the inline bar cells (`Charts.tsx`, `chartMath.ts`).
- Every report table gets a toolbar: filter box, row count, Export CSV, Export Excel, Print (`ReportTools.tsx`, `tableExport.ts`). Items also has a stock filter.
- New role Accountant: opens every report, cannot open Settings or Users, and is view-only (enforced in `db.ts`). Stored as role `manager` plus marker `@accountant`, so no table rebuild is needed.
- Pending: date/category filters per report, charts on Dashboard and financial statements, full-app browser test, `tsc` type-check, Rust compile with real crates.

## r13 - Reconciliation, recovery, verification kit
- `fiscalRecon.ts` + `reconcileFiscal`: queues missed sales, asks the provider about pending/unknown sales (query before resend), flags rejected, stuck, voided-but-fiscalised and receipt mismatches. "Reconcile now" button in Settings, TRA fiscalisation.
- `tests/e2e/recovery.test.ts`: reconciliation, VACUUM INTO backup (integrity + append-only triggers survive), restore, in-place upgrade from the earlier foundation schema.
- `tools/digitax-sandbox-check.mjs` and WINDOWS_ACCEPTANCE_TEST.md section H: the steps that need a Windows PC, crates registry, or a DigiTax key.

## r14 - Msingi Intelligence (Insights tab)
- `intelligence.ts` (pure rules) and `intelligenceDb.ts` (SELECT only): cash scenarios (plan vs customers 14 days late), 4-week sales forecast with range, reorder list (lead time, safety, cover), customer profitability actions, unusual single expenses (median/MAD), KPI alerts (margin, expenses, days to collect, stock-outs, month pace).
- Every recommendation has a "How this was worked out" line. Nothing posts, orders or changes data; tests run it on a view-only database and scan the source for write statements.
- Tests: `tests/intelligence.test.ts`, `tests/e2e/intelligence.test.ts`.
- Pending: reorder settings (lead time, safety days) are fixed defaults 7/3/14, not yet editable; forecast ignores seasonality and holidays; sale returns not netted from item demand.

## r15 - Intelligence pendings closed
- Reorder settings (delivery, safety, cover, history days) editable in Insights; stored per business (`intelSettings.ts`), validated, blocked for view-only accounts.
- Sales forecast adjusts for the same season last year when 13+ months of history exist (factor capped 0.7-1.4); says so in its method line.
- Sales returns are subtracted from item demand (never below zero).
- Still pending: holiday calendar, per-item lead times per supplier.

## r16 - build fix
- r15 put the reorder-settings panel inside the Overview tab (compile error `Cannot find name 'st'`) and left chart series without `color`. Moved the panel into the Intelligence tab and added colours. The app is now type-checked with `tsc` before each release (react type noise filtered because node_modules is absent in the cloud session).

## r17 - Intelligence noise fix
- Area buttons now switch the sections (cash chart, sales forecast, reorder table and settings), not just the list; each button shows its count; lists show 8 with "Show all".
- 40+ slow items collapse into one summary suggestion.
- "First spending" and unusual-entry rules need 90+ days of expense history and ignore cost of goods sold, so a new business no longer gets hundreds of alerts.

## r18 - field fixes
- Insights now agrees with the Stock page: any item at or below its "warn at" level is "order soon/now" even with no recent sales (suggests twice the warn level); a "Why" column says whether it is the warn level or the sales pace.
- Users table: long permission lists wrap instead of overflowing into Discount/Status.
- Accountant (view-only) can unlock the screen again: the guard is switched off while the lock screen is up, back on after sign-in.
- Built-in 30-day trial removed. No licence key = blocked from the first start; a trial is a 30-day key issued with `tools/licence.mjs`.

## r19
- Insights reorder reverted to sales-pace intelligence (r18 warn-level rule removed). A small note under the table says how many items are under the Stock page warn level but not selling.
- New permission "invoicing" (Issue sales invoices and receive customer payments): opens Sales invoices and Customers. Managers have it by default; existing managers receive it once on update; owner can untick it per user; cashiers and accountants do not have it.

## r20 — Advanced accounting and inventory
- **Manager rights**: Managers can now open Suppliers, Supplier bills, Aging reports and the General ledger (permission "books"), issue invoices and receive payments ("invoicing"). Existing managers receive both once; the accountant stays view-only.
- **Comparative financial statements** (Comparative statements page): income statement and balance sheet against the previous period or the same period last year; ties to the ledger.
- **Stock-taking and variance reports**: blind counts, one open count per scope, differences measured against the books at finish time, posted through the existing stock-adjustment path; safe recovery if a crash happens mid-posting.
- **Batch and expiry management**: batch/lot labels with expiry; remaining quantity derived first-expiry-first-out; expired stock can be written off (ledger-consistent); expiry alerts in Intelligence.
- **Multiple stock locations**: Main store plus any locations; transfers never change item totals, value or the ledger; undo; the main store is "total minus the others" and a warning shows when sales have taken stock recorded elsewhere.
- **Advanced bank reconciliation**: import a bank/mobile-money CSV in Account reconciliation; matches by amount + date window (+ reference words), one to one, ambiguous cases left for a person; lists items missing from the books and outstanding items; ticks the matches (you still finish the reconciliation); CSV report. Nothing is posted automatically.
- **Advanced audit reports** (Audit reports page, read-only, available to the accountant): till and accounting events in one feed with user, filters and CSV; summary by person; fixed-rule exceptions (after hours, large reversals, self-approval, frequent reversals, failed overrides/sign-ins, shift differences, period/year/delete actions, journal reversals).
- Not verified here: Rust build, Windows SQLite, DigiTax sandbox, printed QR; screens have not been looked at in the running app. Bank CSV layouts vary by bank, so try one real statement from each bank you use.

## r21 — Purchase order control and receiving
- A purchase order is an order awaiting delivery, not stock: creating, approving or sending it adds no stock and makes no ledger entry (tested).
- Approval: set a limit under Purchasing > Purchase orders (off by default, so nothing changes until you turn it on). Orders above the limit start as Draft, are submitted, and must be approved by another person with the approve right (the owner may approve their own). Rejected orders close with a reason.
- Stages shown: Draft, Pending approval, Approved (not sent), Awaiting delivery (sent), Part received, Fully received, Rejected, Cancelled. Print PO and Mark sent record the dispatch. Payment terms added.
- Receiving: only against approved orders, with a new "receiving" right (storekeeper). Per line: accepted into stock, rejected (with reason; never stocked) and excess (needs an approver). Rejection-only deliveries are recorded without stock or bill. Multiple GRNs per order as before.
- On order: approved open quantities are shown beside available stock (available + on order); never added to stock.
- Matching: order vs accepted vs rejected vs price paid per order, with the GRN and supplier bill numbers; discrepancies list with who recorded and who approved.
- Rights (checked in the database, not only on screen): purchasing (create/send/cancel), po_approve, receiving. Managers get purchasing and approve by default; storekeeper = a Cashier-type user ticked for Items and stock + Receive goods. Existing managers are granted all three once so nobody loses what they could do; new managers do not get receiving.
- NOT done: GRNI accounting. Msingi still posts Dr Inventory / Cr Accounts Payable when goods are received and raises the supplier bill then. Switching to Dr Inventory / Cr GRNI with the bill posted at invoice verification changes VAT and supplier-balance posting and needs its own careful step.

## r22 — Purchase flow roles, requests, GRNI, read-only purchasing
Based on "Msingi_PO_Flow_Users_and_Charts.pdf".
- **Job roles** (Users > Add user > "Start from a job"): Purchase Requester, Store Manager, Approving Manager / Director, Procurement Officer, Storekeeper / Receiving Officer, Accountant (accounts payable). Each fills the role and permissions and can be adjusted. The existing read-only "Accountant" role is unchanged (it can look at everything, including Purchasing, but never change anything); the new accounts-payable job is a normal user who may verify invoices and use supplier bills and payments.
- **New rights**: request, prepare/amend orders (purchasing), send, approve, receive, approve receiving differences, direct receipt (no order), verify supplier invoices. All checked in the database. Existing managers keep every right they had (granted once): send, receiving, extra-stock approval, direct receipt. New managers get request, prepare, send, approve and receiving-difference approval, not receiving.
- **Purchase requests** (page "Purchase requests"): requester says item, quantity, reason, required date; the store manager sees all (requesters see only their own), declines with a reason or turns several requests into one draft PO (same item combined). Requests move no stock and post nothing.
- **PO flow**: Draft (edit) > Submit > Pending (Approve / Return with a note / Reject) > Approved (Print, Send) > Awaiting delivery > Part/Fully received. Nobody approves an order they created, submitted or amended (except the owner).
- **Amendments**: an approved order changes only through Amend: a revision records before/after, who and why; it cannot go below what has been received; if approval is on and the new value is above the limit it returns to Pending approval and must be sent again.
- **Direct receipt** (goods with no PO) needs its own right; the storekeeper does not have it. Extra stock beyond the order needs the receiving-difference right.
- **GRNI** (Purchase orders > setting, off by default): receipt posts Dr Inventory / Cr GRNI (net, no VAT); the Invoices to match tab posts the supplier bill when the invoice is verified: Dr GRNI (what was received), Dr/Cr Cost of Goods Sold for any price difference, Dr Input VAT, Cr Accounts Payable, in one journal. A difference above the configured percentage (default 5%) needs a user who may approve receiving differences. Reversing a delivery reverses its accrual and its bill together. New integrity check: GRNI balance equals deliveries awaiting an invoice. Switching the setting does not change deliveries already made.
- **Price check** now compares costs before VAT, using the VAT settings stored with each delivery, so VAT-inclusive entries no longer give false flags.
- **Accountant** can open Purchasing read-only.
- **PO screen**: order total, accepted value, still-to-deliver value, invoice status, revision, returned note; History button shows each order's audit trail (requests, approvals, returns, amendments, sending, deliveries, invoice matches).
- Not done: warehouse per PO and receiving into a chosen stock location; supplier payment is not in the order's history (it is on the supplier bill); no separate view-only stock right (procurement and storekeeper see on-hand in Purchase requests and On order).

## r23 — warehouse on orders, view-only stock, payments in order history
- **Warehouse on the PO**: "Deliver to" on a purchase order (default Main store; `purchase_orders.location_id`). The receive form's "Receive into" defaults to it and can be changed. Accepted stock is added to that location's quantity (`goods_receipts.location_id`); item total, value and ledger are unchanged. Reversing the delivery takes the quantity back out of the warehouse (never below zero). Shown on the order list and the printed order.
- **View-only stock right** (`stockview`): opens a read-only **Stock levels** page (quantity, reorder level, on order, status; no costs or values, no editing). In the Requester, Approver, Procurement and Storekeeper presets; the read-only Accountant can open it. Existing users are not changed.
- **Supplier payments in an order's History**.
- Not covered: supplier returns do not yet reduce a warehouse's quantity.
- Tests: `tests/e2e/po3.test.ts`.

## r24 — cash to bank, print preview
- **Cash to bank** page: "Send cash to bank" (Dr 1030 Cash in Transit, Cr 1000), "Confirm deposit" by a different person (owner may do both) with the bank slip number (Dr 1010/1020, Cr 1030), "Take cash out of bank" (one step, reference required), reversal with a reason (a banked deposit reverses both journals).
- Controls: cannot send more than the till holds (books or count); counted cash differing from the books posts to **6950 Cash Over/Short**; till limit (default TZS 500,000, warning); deposits unconfirmed after N days (default 3) flagged in the checks; check that 1030 equals deposits in transit.
- Rights `cashsend`, `cashconfirm` (granted once to existing managers; Store Manager preset gets send, Accountant (accounts payable) gets confirm). Cash in Transit counts as cash in dashboard, insights and cash-flow totals.
- **Print fix**: report, purchase-order and slip printing open an in-app **print preview** with Print…, Save as file (HTML) and a message when no printer responds. System-dialog receipts unchanged.
- Tests: `tests/cashBank.test.ts`, `tests/e2e/cashbank.test.ts`.

## r25 — Insights charts, accessibility and negative values
- Column and donut charts have been in Insights since r12; r25 closes the gaps.
- Column charts: numerical legend (total per series, periods below zero); negative bars hatched as well as red; value labels up to 6 periods; screen-reader summary plus hidden data table; new **Profit** series that can go below zero in "Income and expenses by month".
- Donut charts: zero/negative items listed under the chart ("Not shown: …"); new **Alerts by area** donut.
- Tests: extended `tests/charts.test.ts`. Not verified on screen (no React/browser in the build sandbox).

## r26 — Cash & bank split
- Dashboard: new **Where your money is** panel (Cash on hand, In transit, Bank, Mobile money) under the overview; the old card is now "Cash & bank (all)" and equals the sum of the four. Cash on hand turns red above the till limit; In transit is flagged while a deposit is unconfirmed; link to Cash to bank.
- Financial reports: the cash position block now has a by-place table (opening, closing, change).
- Sending cash to the bank changes the split but not the total (tested).
- Tests: extended `tests/e2e/cashbank.test.ts`. Not verified on screen.

## r27 — Purchasing settings layout fix
- The settings rows above the purchase order list (approval limit, GRNI, invoice price difference) were stretched by the global form-label styles: checkbox above its text, input squeezed, "%" on its own line. Rebuilt as three aligned rows with proper label-for links. Layout only; no logic changed.

## r28 – Stock transfer visibility and stock list filters
- Stock locations: Transfer stock explained when only one location exists (hint to add a second); per-item Move button; Stock page gains "Move stock between locations".
- New pure `src/stockFilter.ts` + `StockFilterBar.tsx`: search, category, status filters on Stock, Stock levels, Stock locations; movements list filter by type/search with Show more; scrolling lists with sticky headings. Test: `tests/stockFilter.test.ts`.

## r29 – Receive stock into a chosen location
- Stock > Receive stock gains "Receive into" (shown when more than one location exists; default main store). `receiveStock({locationId})` adds to `stock_location_qty` in the same transaction; `stock_events.location_id` (new nullable column, migrated by PRAGMA check) lets a reversal take the quantity back out (never below zero). Orders keep using goods_receipts.location_id. Test appended to tests/e2e/po3.test.ts.

## r30 – Opening stock and CSV import into a stock location
- Items: "Where is this stock?" on the opening-stock box and "Load quantities into" in the import window, shown only when more than one location exists. Import accepts an optional `location` column (aliases warehouse/store/branch/stock_location), matched by name ignoring case/spaces; unknown name rejects the whole import. A second template with the column is offered only with several locations.
- `OpeningLine.locationId`; `stock_moves.location_id` (new nullable column) so reversing an opening event takes quantities back out of the right location. Tests: po3 e2e, itemsImport.

## r31 – Multi-location in reports, stock-taking and Insights
- Stock levels and Stock on hand: a column per location (only with 2+ locations). Valuation export: qty and value per location (qty x average cost).
- Insights: `transferTips` (pure, locationRules.ts) -> "Shop is out/low but Store has N: move stock" recommendation (no purchase); order suggestions show where stock is held (`StockFact.places`).
- Stock-taking by location: `stock_counts.location_id` (migration), system quantity = that location's quantity, difference applied at that location via `adjustStock({locationId})`; "Everything together" keeps the old behaviour. Adjust stock gets a "Where" choice. `stock_moves.location_id` lets reversals restore the right location.
- Tests: tests/locationRules.test.ts, tests/e2e/po3.test.ts (adjust, count, Insights).
- Not built: selling from a chosen location / per-location sales reports.

## r31 (final) – Owner-defined roles and the release label
- `access_roles` table + `users.role_id`; ready-made roles seeded once (Manager, Cashier, Accountant read-only, Stock viewer read-only, six buying jobs); existing people whose rights match exactly are linked, others stay custom. Owner-only `saveRole`/`deleteRole`/`listRoles`; saving a role rewrites the stored rights of everyone who holds it (enforcement in the database layer is unchanged: it reads the stored rights and the "@accountant" marker). Read-only roles keep only VIEW_PERMS (reports, viewall, stockview). Delete refused while in use; deleted names are freed. Users page: People / Roles tabs, role picker (or custom rights), role editor with "copy rights of…". Test: tests/e2e/roles.test.ts (added to test:e2e).
- `RELEASE = "r31"`, `VERSION_LABEL` shown in the sidebar and Settings > About; READ_ME_FIRST.txt updated.

## r31 – Kiswahili (core daily screens)
- Language switch (English / Kiswahili) in the header and on the sign-in screen; choice remembered in `localStorage` (`msingi.lang`).
- `src/sw.ts` dictionary keyed by the exact English text; `src/i18n.ts` lookup (receipt overrides → exact → ALL-CAPS → `{0}` patterns); `src/domTranslate.ts` swaps text and placeholder/title/aria-label/alt, re-translates what React rewrites, and restores English on switch back.
- Receipts (screen, print, ESC/POS) are written in the chosen language: labels only; business name, address, item names and footer are never translated. A pending slip still says it is NOT a TRA fiscal receipt.
- Covered: menu, sign-in, Dashboard, Quick sale, My shift, receipts, Stock/Items basics, Stock locations, Cash to bank, Users/roles, common buttons. Other screens stay English until a later release.
- Tests: `tests/i18n.test.ts` (dictionary integrity, lookup rules, menu coverage, receipts incl. 58/80 mm widths). Browser-checked the translator in Chromium (switch, React-style rewrite, new nodes, switch back, PRE and `data-no-i18n` skipped).
- Caveats: Swahili wording needs native-speaker review. An item/customer name exactly equal to a dictionary key (e.g. "Services") is shown translated; add `data-no-i18n` or rename if that matters.
- Docs: `man/Msingi_Accounting_User_Guide_sw_r31.pdf` (Swahili edition, 18 chapters).
