# CUP 1.1D — D1: CI recovery, metrics integrity and dashboard consistency

First stage only. Baseline: `ddaac11` on the existing 1.1C Draft branch.

1. Reproduce both hosted failures. Correct floating-point test comparisons
   without changing production precision or integer assertions.
2. Reconcile the SQL, API and dashboard scopes. Exercise time boundaries,
   tenant isolation, engine attribution and incident counts with PostgreSQL.
3. Clarify scheduling and dashboard labels in both languages. Keep the
   existing layout and distinguish workspace budgets from selected runs.
4. Check CI duplication, run local regression and record performance,
   residual risks and the separate hosted CI gate.

See [metric definitions](../architecture/metrics-semantics.md),
[verification](../testing/dashboard-consistency.md) and
[acceptance](mvp-01-1d-d1-acceptance.md). No publication or later stage
is included.
