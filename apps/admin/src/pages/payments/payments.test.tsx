import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { invoiceBalance, type CustomerStatement, type InvoiceDetail, type InvoiceListItem, type ReceivablesSummary, type Role } from '@velluto/shared';
import { jsonResponse, mockApi, renderApp, sessionFor, signedInRoutes } from '../../test/fixtures';

const INV = 'i0000000-0000-4000-8000-000000000001';
const PID = 'p0000000-0000-4000-8000-000000000001';
const CUST = 'c0000000-0000-4000-8000-000000000001';
const ITEM_DEP = 'd0000000-0000-4000-8000-000000000001';
const ITEM_PROG = 'e0000000-0000-4000-8000-000000000001';

const listItem = (extra: Partial<InvoiceListItem> = {}): InvoiceListItem => ({
  id: INV,
  number: 1004,
  kind: 'progress',
  status: 'issued',
  project: { id: PID, number: 1001, title: 'Kitchen, Ana Lopez', status: 'in_progress' },
  customer: { id: CUST, number: 1001, name: 'Ana Lopez' },
  issueDate: '2026-11-01',
  dueDate: '2026-11-15',
  totalCents: 428_000,
  balance: invoiceBalance({ status: 'issued', totalCents: 428_000, paidCents: 100_000, dueDate: '2026-11-15' }, '2026-11-30'),
  createdAt: '2026-11-01T12:00:00Z',
  updatedAt: '2026-11-01T12:00:00Z',
  ...extra,
});

function draft(extra: Partial<InvoiceDetail> = {}): InvoiceDetail {
  return {
    ...listItem({ number: null, status: 'draft', kind: 'deposit', issueDate: null, dueDate: null, totalCents: 321_000, balance: invoiceBalance({ status: 'draft', totalCents: 321_000, paidCents: 0, dueDate: null }, '2026-11-30') }),
    lines: [{ id: 'l1', position: 0, paymentItemId: ITEM_DEP, description: 'Deposit', amountCents: 321_000 }],
    notes: null,
    billTo: { name: 'Ana Lopez', companyName: null, email: 'ana@example.com', phone: null, address: '12 Ocean Ave, Delray Beach, FL 33483' },
    allocations: [],
    billable: [
      { paymentItemId: ITEM_DEP, position: 0, label: 'Deposit', kind: 'deposit', amountCents: 321_000, invoicedCents: 0, remainingCents: 321_000, withFinal: false },
      { paymentItemId: ITEM_PROG, position: 1, label: 'Cabinet delivery', kind: 'progress', amountCents: 428_000, invoicedCents: 0, remainingCents: 428_000, withFinal: false },
    ],
    contract: { originalContractCents: 1_070_000, approvedChangeOrdersCents: 0, revisedContractCents: 1_070_000, contractTaxCents: 70_000, invoicedCents: 0, notInvoicedCents: 1_070_000, paidCents: 0, outstandingCents: 1_070_000 },
    problems: [],
    issuedAt: null,
    issuedBy: null,
    voidedAt: null,
    voidedBy: null,
    voidReason: null,
    createdBy: { id: 'b', fullName: 'Bea Books' },
    events: [{ id: '1', kind: 'created', occurredAt: '2026-11-30T12:00:00Z', actor: { id: 'b', fullName: 'Bea Books' }, details: { lines: 1, totalCents: 321_000 } }],
    ...extra,
  };
}

const summary: ReceivablesSummary = {
  asOf: '2026-11-30',
  receivableCents: 328_000,
  overdueCents: 328_000,
  aging: { current: 0, days_1_30: 328_000, days_31_60: 0, days_61_90: 0, days_over_90: 0 },
  openInvoices: 1,
  overdueInvoices: 1,
  unallocatedCreditCents: 5_000,
  notInvoicedCents: 321_000,
  customers: [{ customer: { id: CUST, number: 1001, name: 'Ana Lopez' }, receivableCents: 328_000, overdueCents: 328_000, oldestDueDate: '2026-11-15' }],
};

function routes(role: Role, extra: Parameters<typeof mockApi>[0] = {}) {
  return {
    ...signedInRoutes(sessionFor(role)),
    'GET /api/invoices/summary': () => jsonResponse(summary),
    'GET /api/invoices': () => jsonResponse({ items: [listItem()], total: 1 }),
    [`GET /api/invoices/${INV}`]: () => jsonResponse(draft()),
    ...extra,
  };
}

describe('Payments & Deposits', () => {
  it('shows receivables by age and the customers who owe', async () => {
    mockApi(routes('bookkeeper'));
    renderApp('/payments');
    expect(await screen.findByText('Receivable (1 open invoice)')).toBeInTheDocument();
    const aging = screen.getByRole('region', { name: 'Aging' });
    expect(within(aging).getByText('1–30 days').nextElementSibling).toHaveTextContent('$3,280.00');
    const customers = screen.getByRole('region', { name: 'Customers with balances' });
    expect(within(customers).getByRole('link', { name: 'Statement' })).toHaveAttribute('href', `/payments/statements?customer=${CUST}`);
    expect(screen.getByRole('link', { name: 'Billing settings' })).toBeInTheDocument();
  });

  it('lists invoices with their state, and keeps the module from field crew', async () => {
    mockApi(routes('sales'));
    const { unmount } = renderApp('/payments/invoices');
    const row = (await screen.findByText('INV-1004')).closest('a')!;
    expect(within(row).getByText('Overdue 15 days')).toBeInTheDocument();
    expect(within(row).getByText('$3,280.00 due')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Billing settings' })).not.toBeInTheDocument();
    unmount();
    mockApi(routes('field'));
    renderApp('/payments');
    expect(await screen.findByText(/You don't have access to this page/)).toBeInTheDocument();
    expect(within(screen.getByRole('navigation', { name: 'Main' })).queryByRole('link', { name: 'Payments & Deposits' })).not.toBeInTheDocument();
  });

  it('edits a draft from the billing schedule and issues it', async () => {
    const calls: { key: string; body: unknown }[] = [];
    mockApi(
      routes('bookkeeper', {
        [`PUT /api/invoices/${INV}`]: (body) => {
          calls.push({ key: 'save', body });
          return jsonResponse(draft({ lines: [{ id: 'l1', position: 0, paymentItemId: ITEM_DEP, description: 'Deposit', amountCents: 321_000 }, { id: 'l2', position: 1, paymentItemId: ITEM_PROG, description: 'Cabinet delivery, half', amountCents: 214_000 }], totalCents: 535_000 }));
        },
        [`POST /api/invoices/${INV}/issue`]: (body) => {
          calls.push({ key: 'issue', body });
          return jsonResponse({ ...draft(), number: 1005, status: 'issued', issueDate: '2026-11-30', dueDate: '2026-11-30', balance: invoiceBalance({ status: 'issued', totalCents: 535_000, paidCents: 0, dueDate: '2026-11-30' }, '2026-11-30') });
        },
      }),
    );
    renderApp(`/payments/invoices/${INV}`);
    const editor = await screen.findByRole('region', { name: 'Invoice editor' });
    const prog = within(editor).getByRole('group', { name: 'Cabinet delivery' });
    fireEvent.click(within(prog).getByLabelText('Bill Cabinet delivery'));
    fireEvent.change(within(prog).getByLabelText('Description'), { target: { value: 'Cabinet delivery, half' } });
    fireEvent.change(within(prog).getByLabelText('Amount'), { target: { value: '2140' } });
    expect(within(editor).getByText('Invoice total').nextElementSibling).toHaveTextContent('$5,350.00');
    fireEvent.click(within(editor).getByRole('button', { name: 'Save and issue…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Issue invoice' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Issue \$/ }));
    await waitFor(() => expect(calls.map((c) => c.key)).toEqual(['save', 'issue']));
    expect(calls[0]!.body).toMatchObject({
      lines: [
        { paymentItemId: ITEM_DEP, description: 'Deposit', amountCents: 321_000 },
        { paymentItemId: ITEM_PROG, description: 'Cabinet delivery, half', amountCents: 214_000 },
      ],
      dueDate: null,
    });
    expect(await screen.findByText('Issued as INV-1005.')).toBeInTheDocument();
  });

  it('shows a statement for a chosen customer, with its PDF', async () => {
    const statement: CustomerStatement = {
      customer: { id: CUST, number: 1001, name: 'Ana Lopez', email: 'ana@example.com', phone: null, address: null },
      from: '2026-09-01',
      to: '2026-11-30',
      generatedAt: '2026-11-30T12:00:00Z',
      openingBalanceCents: 0,
      invoicedCents: 428_000,
      paidCents: 100_000,
      closingBalanceCents: 328_000,
      aging: { current: 0, days_1_30: 328_000, days_31_60: 0, days_61_90: 0, days_over_90: 0 },
      unallocatedCreditCents: 0,
      entries: [
        { date: '2026-11-01', type: 'invoice', id: INV, reference: 'INV-1004', description: 'Invoice, project P-1001, due 2026-11-15', amountCents: 428_000, balanceCents: 428_000 },
        { date: '2026-11-20', type: 'payment', id: 'pay', reference: 'RCT-1003', description: 'Payment received, project P-1001', amountCents: -100_000, balanceCents: 328_000 },
      ],
      openInvoices: [{ id: INV, number: 1004, projectNumber: 1001, issueDate: '2026-11-01', dueDate: '2026-11-15', totalCents: 428_000, paidCents: 100_000, balanceCents: 328_000, daysOverdue: 15, bucket: 'days_1_30' }],
      projects: [],
      notes: null,
    };
    mockApi(routes('sales', { [`GET /api/customers/${CUST}/statement`]: () => jsonResponse(statement) }));
    renderApp(`/payments/statements?customer=${CUST}`);
    const section = await screen.findByRole('region', { name: 'Statement' });
    expect(within(section).getByText('Balance due').nextElementSibling).toHaveTextContent('$3,280.00');
    const activity = within(section).getByRole('table', { name: 'Statement activity' });
    expect(within(activity).getByRole('link', { name: 'INV-1004' })).toHaveAttribute('href', `/payments/invoices/${INV}`);
    expect(within(activity).getByText('RCT-1003')).toBeInTheDocument();
    expect(within(section).getByRole('link', { name: 'Open PDF' }).getAttribute('href')).toContain(`/api/customers/${CUST}/statement/pdf?from=2026-09-01&to=2026-11-30`);
  });

  it('saves payment terms, leaving them empty for due on receipt', async () => {
    let saved: unknown;
    mockApi(
      routes('bookkeeper', {
        'GET /api/billing/settings': () => jsonResponse({ defaultDueDays: null, invoiceNotes: null, statementNotes: null, updatedAt: '2026-11-30T00:00:00Z' }),
        'PUT /api/billing/settings': (body) => {
          saved = body;
          return jsonResponse({ defaultDueDays: 15, invoiceNotes: 'Checks payable to Velluto Interiors LLC.', statementNotes: null, updatedAt: '2026-11-30T01:00:00Z' });
        },
      }),
    );
    renderApp('/payments/settings');
    const form = await screen.findByRole('form', { name: 'Billing settings' });
    expect(within(form).getByLabelText('Payment terms (days)')).toHaveValue('');
    fireEvent.change(within(form).getByLabelText('Payment terms (days)'), { target: { value: '400' } });
    expect(within(form).getByRole('button', { name: 'Save settings' })).toBeDisabled();
    fireEvent.change(within(form).getByLabelText('Payment terms (days)'), { target: { value: '15' } });
    fireEvent.change(within(form).getByLabelText('Invoice notes'), { target: { value: 'Checks payable to Velluto Interiors LLC.' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(saved).toEqual({ defaultDueDays: 15, invoiceNotes: 'Checks payable to Velluto Interiors LLC.', statementNotes: '' }));
    expect(await screen.findByText('Billing settings saved.')).toBeInTheDocument();
  });
});
