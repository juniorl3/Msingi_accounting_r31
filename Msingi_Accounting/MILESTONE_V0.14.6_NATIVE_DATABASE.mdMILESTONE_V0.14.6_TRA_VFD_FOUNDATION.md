
## r23 — warehouse on orders, view-only stock, payments in order history
- **Warehouse on the PO**: "Deliver to" on a purchase order (default Main store; stored as `purchase_orders.location_id`). The receive form's "Receive into" defaults to it and can be changed. Accepted stock is added to that location's quantity (`goods_receipts.location_id`); the item total, value and ledger are unchanged. Reversing the delivery takes the quantity back out of the warehouse (never below zero). Shown on the order list and the printed order.
- **View-only stock right** (`stockview`): opens a new read-only **Stock levels** page (quantity, reorder level, on order, status — no costs or values, no editing). Included in the Requester, Approver, Procurement and Storekeeper presets; the read-only Accountant can open it too. Existing users are not changed.
- **Supplier payments in an order's History**: payments on the bills raised from the order's deliveries appear in its trail.
- Accountant unchanged (read-only); "Accountant (accounts payable)" remains a separate job.
- Tests: `tests/e2e/po3.test.ts`.
