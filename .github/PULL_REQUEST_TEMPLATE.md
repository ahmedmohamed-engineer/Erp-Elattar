## Summary

<!-- Describe what changed and why. Link related issues: Closes #123 -->

## Type of change

- [ ] Feature
- [ ] Bug fix
- [ ] Refactor / chore
- [ ] Documentation
- [ ] CI/CD or infrastructure

## Checklist

- [ ] **Financial & decimal safety:** no native JS floating-point math for money or quantities; `DECIMAL`/`NUMERIC` in DB and `decimal.js` (`DecimalMath`) in code.
- [ ] **UoM safety:** all persisted stock quantities are stored in `base_uom`; conversions are explicit and validated.
- [ ] **Transactional integrity:** stock/treasury mutations run through `TransactionRunner`; FEFO deductions and balance updates use row-level locks (`SELECT ... FOR UPDATE`).
- [ ] **Immutability:** `stock_movements` and `treasury_transactions` are append-only; posted documents are not mutated or deleted (reversal/adjustment only).
- [ ] **Module boundaries:** no cross-module repository/table access; communication goes through exported module APIs/events.
- [ ] **Migrations:** database migrations are included, reviewed, reversible, and do not rewrite append-only ledger history.
- [ ] **Tests:** unit and/or e2e tests added or updated; `pnpm test` and `pnpm test:e2e` pass.
- [ ] **Local gates:** `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, and `pnpm build` pass.
- [ ] **Docs/env:** `.env.example`, docs, and API contracts updated when required.
- [ ] **Branch flow:** feature branch `feat/*` targets `dev`; `dev` is promoted to `main` only through a release PR.

## Verification

```bash
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm test:e2e
pnpm build
```
