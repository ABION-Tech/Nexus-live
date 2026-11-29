// Session 63 — the starter chart of accounts (PRD "Accounting model").
// Created once per company by "Set up the books", then the company's own
// to edit. Codes leave gaps so a company can add its own accounts in
// between. `systemKey` marks the accounts NEXUS posts to automatically in
// later phases (Phase 2: payables, bank; Phase 3: advances, receivables).
import type { FinAccountType } from '@nexus/shared';

export interface ChartTemplateAccount {
  code: string;
  name: string;
  type: FinAccountType;
  /** Code of the group this sits under. */
  parent?: string;
  isGroup?: boolean;
  systemKey?: string;
}

export const STARTER_CHART: ChartTemplateAccount[] = [
  // Assets
  { code: '1', name: 'Assets', type: 'asset', isGroup: true },
  { code: '10', name: 'Current assets', type: 'asset', parent: '1', isGroup: true },
  { code: '1000', name: 'Bank', type: 'asset', parent: '10', systemKey: 'bank' },
  { code: '1010', name: 'Cash on hand', type: 'asset', parent: '10', systemKey: 'cash' },
  { code: '1100', name: 'Accounts receivable', type: 'asset', parent: '10', systemKey: 'accounts_receivable' },
  { code: '1200', name: 'Staff advances', type: 'asset', parent: '10', systemKey: 'staff_advances' },
  { code: '1300', name: 'VAT receivable (input)', type: 'asset', parent: '10', systemKey: 'vat_input' },
  { code: '15', name: 'Fixed assets', type: 'asset', parent: '1', isGroup: true },
  { code: '1500', name: 'Equipment', type: 'asset', parent: '15', systemKey: 'equipment' },
  { code: '1590', name: 'Accumulated depreciation', type: 'asset', parent: '15', systemKey: 'accumulated_depreciation' },
  // Liabilities
  { code: '2', name: 'Liabilities', type: 'liability', isGroup: true },
  { code: '20', name: 'Current liabilities', type: 'liability', parent: '2', isGroup: true },
  { code: '2000', name: 'Accounts payable', type: 'liability', parent: '20', systemKey: 'accounts_payable' },
  { code: '2010', name: 'Reimbursements payable', type: 'liability', parent: '20', systemKey: 'reimbursements_payable' },
  { code: '2100', name: 'VAT payable (output)', type: 'liability', parent: '20', systemKey: 'vat_output' },
  { code: '2110', name: 'Withholding tax payable', type: 'liability', parent: '20', systemKey: 'wht_payable' },
  { code: '25', name: 'Long-term liabilities', type: 'liability', parent: '2', isGroup: true },
  { code: '2500', name: 'Loans payable', type: 'liability', parent: '25', systemKey: 'loans_payable' },
  // Equity
  { code: '3', name: 'Equity', type: 'equity', isGroup: true },
  { code: '3000', name: "Owner's capital", type: 'equity', parent: '3', systemKey: 'owner_capital' },
  { code: '3100', name: 'Retained earnings', type: 'equity', parent: '3', systemKey: 'retained_earnings' },
  // Income
  { code: '4', name: 'Income', type: 'income', isGroup: true },
  { code: '4000', name: 'Sales revenue', type: 'income', parent: '4', systemKey: 'sales' },
  { code: '4900', name: 'Other income', type: 'income', parent: '4', systemKey: 'other_income' },
  // Expenses
  { code: '5', name: 'Cost of sales', type: 'expense', isGroup: true },
  { code: '5000', name: 'Cost of sales', type: 'expense', parent: '5', systemKey: 'cost_of_sales' },
  { code: '6', name: 'Operating expenses', type: 'expense', isGroup: true },
  { code: '6000', name: 'Rent', type: 'expense', parent: '6' },
  { code: '6100', name: 'Salaries and wages', type: 'expense', parent: '6' },
  { code: '6200', name: 'Transport', type: 'expense', parent: '6' },
  { code: '6250', name: 'Travel', type: 'expense', parent: '6' },
  { code: '6300', name: 'Internet and phone', type: 'expense', parent: '6' },
  { code: '6400', name: 'Marketing', type: 'expense', parent: '6' },
  { code: '6500', name: 'Office supplies', type: 'expense', parent: '6' },
  { code: '6600', name: 'Professional fees', type: 'expense', parent: '6' },
  { code: '6700', name: 'Bank charges', type: 'expense', parent: '6', systemKey: 'bank_charges' },
  { code: '6800', name: 'Depreciation', type: 'expense', parent: '6', systemKey: 'depreciation' },
  { code: '6900', name: 'General expenses', type: 'expense', parent: '6', systemKey: 'general_expense' },
];
