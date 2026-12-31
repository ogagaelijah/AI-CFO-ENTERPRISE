// frontend/src/db/replicaRepository.js
// v2.0.0 - Split into replica/ modules, barrel re-export only.
//          All existing imports unchanged. Logic verbatim from v1.3.0:
//          helpers, inventory, customers, sales, debtors, expenses, income.
//          New modules (purchases, creditors) add one line here.

export * from './replica/inventory';
export * from './replica/customers';
export * from './replica/sales';
export * from './replica/debtors';
export * from './replica/expenses';
export * from './replica/income';