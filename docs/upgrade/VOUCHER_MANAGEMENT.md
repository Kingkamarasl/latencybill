# Voucher batch management

## Included in this stage

- Voucher generation validates count, plan UUID, maximum uses, amount, currency, expiry and batch reference.
- A batch is generated inside one PostgreSQL transaction. A failed batch is rolled back rather than leaving a partially-created set of codes.
- Voucher batch summaries are tenant-scoped and report unused, disabled, redeemed and expired counts.
- Batch actions support disabling unused codes, re-enabling unexpired disabled codes, and expiring unused/disabled codes.
- Batch lifecycle changes are written to the tenant audit log.
- Voucher listings support status, plan, batch and text search filters and are bounded to the latest 5,000 records.
- The hourly expiry automation marks expired unused and disabled vouchers as expired.
- The staff voucher page supports plan selection, batch filters, status filters, CSV export and browser printing.

## Voucher status transitions

- `unused`: redeemable when the expiry date and use limit allow it.
- `disabled`: temporarily blocked from redemption; an operator can re-enable it if it has not expired.
- `redeemed`: the configured use limit has been reached.
- `expired`: no longer redeemable.

Redeemed vouchers cannot be disabled or expired by the batch action endpoints. Batch actions never delete voucher records or invoices.

## Operations

Migration `014_voucher_batch_management.sql` adds disable metadata and lookup indexes. Existing voucher codes and redemption records are preserved. The existing expiry automation now includes voucher expiry in its normal hourly run.

No customer, voucher or invoice rows are deleted by these changes.
