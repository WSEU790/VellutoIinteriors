import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  calculateChangeOrder,
  reconcileProject,
  type ChangeOrderContent,
  type ChangeOrderDetail,
  type ProjectDetailResponse,
  type ProjectListItem,
  type Role,
} from '@velluto/shared';
import { jsonResponse, mockApi, renderApp, sessionFor, signedInRoutes } from '../../test/fixtures';

const PID = 'p0000000-0000-4000-8000-000000000001';
const EST = 'e0000000-0000-4000-8000-000000000001';
const ME = '00000000-0000-4000-8000-000000000001';
const FELIX = 'f0000000-0000-4000-8000-000000000001';
const PM = 'a0000000-0000-4000-8000-000000000001';

const items = [
  { id: 'i-dep', position: 0, kind: 'deposit' as const, amountCents: 1_446_150, dueOn: null, milestoneCompleted: null },
  { id: 'i-prog', position: 1, kind: 'progress' as const, amountCents: 1_928_200, dueOn: null, milestoneCompleted: null },
  { id: 'i-fin', position: 2, kind: 'final' as const, amountCents: 1_446_150, dueOn: null, milestoneCompleted: null },
];

function detail(role: Role, extra: Partial<ProjectDetailResponse> = {}): ProjectDetailResponse {
  const fieldOnly = role === 'field';
  const r = reconcileProject({ originalContractCents: 4_820_500, approvedChangeOrderTotals: [], items, payments: [{ amountCents: 1_446_150, paymentItemId: 'i-dep' }], today: '2026-12-01', projectCompleted: false });
  const states = new Map(r.items.map((s) => [s.id, s]));
  const money = !fieldOnly;
  return {
    project: {
      id: PID,
      number: 1001,
      title: 'Kitchen, Ana Lopez',
      status: 'in_progress',
      notes: null,
      startOn: '2027-01-11',
      targetCompletionOn: '2027-03-26',
      customer: { id: 'c1', number: 1001, name: 'Ana Lopez', email: 'ana@example.com', phone: null },
      property: { id: 'pr1', address: '12 Ocean Ave, Delray Beach, FL 33483' },
      opportunity: { id: 'o1', title: 'Kitchen, Ana Lopez' },
      estimate: { id: EST, number: 1001, version: 1, acceptedAt: '2026-11-30T15:00:00Z', signerName: 'Ana Lopez' },
      projectManager: { id: PM, fullName: 'Pat Manager' },
      duplicate: null,
      completion: null,
      cancelledAt: null,
      cancelReason: null,
      createdBy: { id: PM, fullName: 'Pat Manager' },
      createdAt: '2026-11-30T16:00:00Z',
      updatedAt: '2026-11-30T16:00:00Z',
    },
    access: {
      write: role === 'owner' || role === 'admin' || role === 'project_manager',
      money,
      financials: role === 'owner' || role === 'admin' || role === 'project_manager' || role === 'bookkeeper',
      payments: role === 'owner' || role === 'admin' || role === 'bookkeeper',
      manage: role === 'owner' || role === 'admin',
      fieldOnly,
    },
    members: [
      { user: { id: PM, fullName: 'Pat Manager', role: 'project_manager' }, role: 'project_manager', addedAt: '2026-11-30T16:00:00Z' },
      { user: { id: FELIX, fullName: 'Felix Field', role: 'field' }, role: 'lead_installer', addedAt: '2026-11-30T16:00:00Z' },
    ],
    scope: [
      { id: 's1', position: 0, source: 'estimate', changeOrderNumber: null, sectionTitle: 'Cabinetry', sectionKind: 'included', kind: 'material', name: 'Walnut cabinetry, 14 boxes', description: null, quantity: '1', unit: 'lot', taxable: true, unitPriceCents: money ? 3_000_000 : null, amountCents: money ? 3_000_000 : null },
    ],
    milestones: [{ id: 'm1', position: 0, title: 'Materials delivered', dueOn: null, completedAt: null, completedBy: null }],
    tasks: [
      { id: 't-me', kind: 'punch', milestoneId: null, title: 'Touch up pantry door', description: null, location: 'Pantry', assignee: { id: ME, fullName: 'Olivia Owner' }, dueOn: null, status: 'open', completedAt: null, completedBy: null, createdBy: null, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z' },
      { id: 't-other', kind: 'punch', milestoneId: null, title: 'Adjust hinges', description: null, location: 'Island', assignee: { id: PM, fullName: 'Pat Manager' }, dueOn: null, status: 'open', completedAt: null, completedBy: null, createdBy: null, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z' },
    ],
    schedule: [],
    materials: [],
    updates: [],
    completionProblems: ['2 punch list items are still open.'],
    changeOrders: [],
    acceptedTotals: money ? { subtotalCents: 4_530_000, discountCents: 0, taxCents: 290_500, totalCents: 4_820_500 } : null,
    reconciliation: money ? r : null,
    paymentItems: money
      ? items.map((i) => ({ ...i, label: i.kind === 'deposit' ? 'Deposit' : i.kind === 'progress' ? 'Cabinet delivery' : 'Final payment', dueText: null, source: 'estimate' as const, changeOrderNumber: null, milestoneId: null, state: states.get(i.id)!, invoicedCents: 0, invoiceNumbers: [] }))
      : null,
    payments: money ? [{ id: 'pay1', receiptNumber: 1001, allocatedCents: 0, paymentItemId: 'i-dep', receivedOn: '2026-12-01', amountCents: 1_446_150, method: 'check', reference: 'Check 1042', note: null, recordedBy: { id: 'b', fullName: 'Bea Books' }, recordedAt: '2026-12-01T12:00:00Z', voidedAt: null, voidedBy: null, voidReason: null }] : null,
    invoices: money ? [] : null,
    budgets: money ? [] : null,
    costs: money ? [] : null,
    profitability: money ? { revenueCents: 4_530_000, costCents: 0, grossProfitCents: 4_530_000, marginBp: 10_000, budgetCents: null, plannedProfitCents: null, categories: [] } : null,
    events: money ? [{ id: '1', kind: 'created', occurredAt: '2026-11-30T16:00:00Z', actor: { id: PM, fullName: 'Pat Manager' }, details: { estimateNumber: 1001, version: 1, originalContractCents: 4_820_500, scopeItems: 4 } }] : null,
    ...extra,
  };
}

const listItem = (role: Role): ProjectListItem => ({
  id: PID,
  number: 1001,
  title: 'Kitchen, Ana Lopez',
  status: 'in_progress',
  customer: { id: 'c1', number: 1001, name: 'Ana Lopez' },
  opportunity: { id: 'o1', title: 'Kitchen, Ana Lopez' },
  estimate: { id: EST, number: 1001, version: 1 },
  projectManager: { id: PM, fullName: 'Pat Manager' },
  startOn: '2027-01-11',
  targetCompletionOn: '2027-03-26',
  openTasks: 1,
  openPunchItems: 2,
  nextVisitAt: null,
  revisedContractCents: role === 'field' ? null : 4_820_500,
  outstandingCents: role === 'field' ? null : 3_374_350,
  createdAt: '2026-11-30T16:00:00Z',
  updatedAt: '2026-11-30T16:00:00Z',
});

function routes(role: Role, d: ProjectDetailResponse = detail(role), extra: Record<string, Parameters<typeof mockApi>[0][string]> = {}) {
  return {
    ...signedInRoutes(sessionFor(role)),
    'GET /api/projects': () => jsonResponse({ items: [listItem(role)], total: 1 }),
    [`GET /api/projects/${PID}`]: () => jsonResponse(d),
    'GET /api/projects/people': () =>
      jsonResponse({
        items: [
          { id: PM, fullName: 'Pat Manager', role: 'project_manager' },
          { id: FELIX, fullName: 'Felix Field', role: 'field' },
        ],
      }),
    'GET /api/vendors': () => jsonResponse({ items: [] }),
    ...extra,
  };
}

describe('project list', () => {
  it('shows each project with its revised contract and balance', async () => {
    mockApi(routes('owner'));
    renderApp('/projects');
    const row = (await screen.findByText('Kitchen, Ana Lopez')).closest('a')!;
    expect(row).toHaveAttribute('href', `/projects/${PID}`);
    expect(within(row).getByText('P-1001')).toBeInTheDocument();
    expect(within(row).getByText('In progress')).toBeInTheDocument();
    expect(within(row).getByText('$48,205.00')).toBeInTheDocument();
    expect(within(row).getByText('$33,743.50 outstanding')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Profitability' })).toBeInTheDocument();
  });

  it('gives field crew their projects only, with no money and no back-office tabs', async () => {
    mockApi(routes('field'));
    renderApp('/projects');
    const row = (await screen.findByText('Kitchen, Ana Lopez')).closest('a')!;
    expect(within(row).queryByText(/\$/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Vendors' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Profitability' })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Whose projects' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Project Management' })).toBeInTheDocument();
  });
});

describe('project page', () => {
  it('reconciles the accepted estimate, change orders and payments on the overview', async () => {
    mockApi(routes('owner'));
    renderApp(`/projects/${PID}`);
    const contract = await screen.findByRole('region', { name: 'Contract' });
    expect(within(contract).getByText('Accepted estimate E-1001')).toBeInTheDocument();
    expect(within(contract).getByText('Revised contract').nextElementSibling).toHaveTextContent('$48,205.00');
    expect(within(contract).getByText('Outstanding').nextElementSibling).toHaveTextContent('$33,743.50');
    expect(within(contract).getByText('Billing schedule matches the contract')).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Project sections' });
    for (const tab of ['Change orders', 'Payments', 'Costs & profit', 'History']) expect(within(nav).getByRole('button', { name: tab })).toBeInTheDocument();
  });

  it('shows field crew the work without prices, and lets them update only their own punch items', async () => {
    let patched: { url: string; body: unknown } | undefined;
    const d = detail('field');
    mockApi(
      routes('field', d, {
        [`PATCH /api/projects/${PID}/tasks/t-me`]: (body, url) => {
          patched = { url, body };
          return jsonResponse({ ...d, tasks: d.tasks.map((t) => (t.id === 't-me' ? { ...t, status: 'in_progress' as const } : t)) });
        },
      }),
    );
    renderApp(`/projects/${PID}?tab=punch`);
    const nav = await screen.findByRole('navigation', { name: 'Project sections' });
    for (const tab of ['Change orders', 'Payments', 'Costs & profit', 'History']) expect(within(nav).queryByRole('button', { name: tab })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Contract' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Status of Adjust hinges')).not.toBeInTheDocument();
    // Closing a punch item is the project manager's call: crew can only work on it.
    const status = screen.getByLabelText('Status of Touch up pantry door');
    expect([...status.querySelectorAll('option')].map((o) => o.value)).toEqual(['open', 'in_progress']);
    fireEvent.change(status, { target: { value: 'in_progress' } });
    await waitFor(() => expect(patched?.body).toEqual({ status: 'in_progress' }));
    expect(await screen.findByText('"Touch up pantry door" is in progress.')).toBeInTheDocument();
    fireEvent.click(within(nav).getByRole('button', { name: 'Scope' }));
    expect(await screen.findByText('Walnut cabinetry, 14 boxes')).toBeInTheDocument();
    expect(screen.queryByText('$30,000.00')).not.toBeInTheDocument();
  });

  it('lets crew submit punch items, which the project manager approves onto the punch list', async () => {
    let submitted: unknown;
    const d = detail('field');
    mockApi(
      routes('field', d, {
        [`POST /api/projects/${PID}/tasks`]: (body) => {
          submitted = body;
          return jsonResponse(d);
        },
      }),
    );
    const { unmount } = renderApp(`/projects/${PID}?tab=punch`);
    const form = await screen.findByRole('form', { name: 'Submit a punch item' });
    fireEvent.change(within(form).getByLabelText('What needs attention'), { target: { value: 'Loose toe kick' } });
    fireEvent.change(within(form).getByLabelText('Location'), { target: { value: 'Sink base' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Submit for approval' }));
    await waitFor(() => expect(submitted).toEqual({ kind: 'punch', title: 'Loose toe kick', location: 'Sink base', description: null }));
    expect(await screen.findByText('Punch item submitted. The project manager will review it.')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'New punch item' })).not.toBeInTheDocument();
    unmount();

    // The project manager sees it waiting, and approves it with an assignee.
    let reviewed: unknown;
    const waiting = detail('project_manager', {
      tasks: [{ ...d.tasks[0]!, id: 't-sub', title: 'Loose toe kick', status: 'submitted', assignee: null, createdBy: { id: FELIX, fullName: 'Felix Field' } }],
    });
    mockApi(
      routes('project_manager', waiting, {
        [`POST /api/projects/${PID}/tasks/t-sub/review`]: (body) => {
          reviewed = body;
          return jsonResponse({ ...waiting, tasks: [{ ...waiting.tasks[0]!, status: 'open' as const, assignee: { id: FELIX, fullName: 'Felix Field' } }] });
        },
      }),
    );
    renderApp(`/projects/${PID}?tab=punch`);
    const item = (await screen.findByText('Loose toe kick')).closest('li')!;
    expect(within(item).getByText(/submitted by Felix Field/)).toBeInTheDocument();
    expect(within(item).queryByLabelText('Status of Loose toe kick')).not.toBeInTheDocument();
    await waitFor(() => expect(within(item).getByRole('option', { name: 'Felix Field' })).toBeInTheDocument());
    fireEvent.change(within(item).getByLabelText('Assign to'), { target: { value: FELIX } });
    fireEvent.click(within(item).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(reviewed).toEqual({ decision: 'approve', assigneeUserId: FELIX }));
    expect(await screen.findByText('"Loose toe kick" approved for the punch list.')).toBeInTheDocument();
  });

  it('blocks completion until the punch list is clear, then records the sign-off', async () => {
    let completed: unknown;
    const ready = detail('owner', { completionProblems: [], tasks: [] });
    mockApi(
      routes('owner', ready, {
        [`POST /api/projects/${PID}/complete`]: (body) => {
          completed = body;
          return jsonResponse({ ...ready, project: { ...ready.project, status: 'completed', completion: { completedAt: '2026-12-01T12:00:00Z', signedBy: 'Ana Lopez', signedOn: '2026-12-01', note: null } } });
        },
      }),
    );
    renderApp(`/projects/${PID}?tab=punch`);
    fireEvent.click(await screen.findByRole('button', { name: 'Complete project' }));
    const dialog = screen.getByRole('dialog', { name: 'Complete P-1001' });
    expect(within(dialog).getByLabelText('Signed off by')).toHaveValue('Ana Lopez');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Complete project' }));
    await waitFor(() => expect(completed).toMatchObject({ signedBy: 'Ana Lopez', note: null }));
    expect(await screen.findByText('Project completed.')).toBeInTheDocument();
  });

  it('keeps a refused visit in the form and books it once the overlap is confirmed', async () => {
    const sent: Record<string, unknown>[] = [];
    mockApi(
      routes('project_manager', detail('project_manager'), {
        [`POST /api/projects/${PID}/schedule`]: (body) => {
          sent.push(body as Record<string, unknown>);
          if (!(body as { confirmOverlap?: boolean }).confirmOverlap) {
            const crew = 'Felix Field is booked for "Measure" on P-1002, Feb 1, 3:00 PM to Feb 1, 6:00 PM';
            return jsonResponse({ error: `Double booking: ${crew}. Change the time or crew, or confirm the overlap.`, fieldErrors: { crew } }, 409);
          }
          return jsonResponse(detail('project_manager'));
        },
      }),
    );
    renderApp(`/projects/${PID}?tab=work`);
    const form = await screen.findByRole('form', { name: 'Book a visit' });
    fireEvent.change(within(form).getByLabelText('Visit'), { target: { value: 'Cabinet installation' } });
    fireEvent.change(within(form).getByLabelText('Starts'), { target: { value: '2027-02-01T08:00' } });
    fireEvent.change(within(form).getByLabelText('Ends'), { target: { value: '2027-02-01T17:00' } });
    fireEvent.click(await within(form).findByLabelText('Felix Field'));
    fireEvent.click(within(form).getByRole('button', { name: 'Book visit' }));
    expect(await within(form).findByText(/Double booking: Felix Field is booked for "Measure" on P-1002/)).toBeInTheDocument();
    expect(within(form).getByLabelText('Visit')).toHaveValue('Cabinet installation');
    fireEvent.click(within(form).getByLabelText(/Book it anyway/));
    fireEvent.click(within(form).getByRole('button', { name: 'Book visit' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ title: 'Cabinet installation', crew: [FELIX], confirmOverlap: true });
    expect(await screen.findByText('Visit booked.')).toBeInTheDocument();
    expect(within(form).getByLabelText('Visit')).toHaveValue('');
  });

  it('keeps the complete button off while work remains', async () => {
    mockApi(routes('owner'));
    renderApp(`/projects/${PID}?tab=punch`);
    expect(await screen.findByRole('button', { name: 'Complete project' })).toBeDisabled();
    expect(screen.getAllByText('2 punch list items are still open.').length).toBeGreaterThan(0);
  });
});

describe('change orders', () => {
  it('drafts a change order with a credit line, then saves and sends it', async () => {
    const calls: { key: string; body: unknown }[] = [];
    const content: ChangeOrderContent = { title: 'Change order', reason: '', scheduleImpactDays: 0, taxRateBp: 700, billing: 'on_approval', lines: [] };
    const co = (status: ChangeOrderDetail['status'], c = content): ChangeOrderDetail => ({
      id: 'co1',
      number: 1,
      status,
      title: c.title,
      totalCents: calculateChangeOrder(c).totalCents,
      scheduleImpactDays: c.scheduleImpactDays,
      sentAt: status === 'sent' ? '2026-12-01T12:00:00Z' : null,
      decidedAt: null,
      updatedAt: '2026-12-01T12:00:00Z',
      projectId: PID,
      projectNumber: 1001,
      content: c,
      totals: calculateChangeOrder(c),
      problems: [],
      sentBy: null,
      approval: null,
      voidedAt: null,
      voidReason: null,
      createdBy: null,
      createdAt: '2026-12-01T12:00:00Z',
    });
    let current = co('draft');
    mockApi(
      routes('project_manager', detail('project_manager'), {
        [`POST /api/projects/${PID}/change-orders`]: (body) => (calls.push({ key: 'create', body }), jsonResponse(current, 201)),
        [`GET /api/projects/${PID}/change-orders/1`]: () => jsonResponse(current),
        [`PUT /api/projects/${PID}/change-orders/1`]: (body) => {
          calls.push({ key: 'save', body });
          const b = body as Omit<ChangeOrderContent, 'lines'> & { reason: string | null; lines: (Omit<ChangeOrderContent['lines'][number], 'key' | 'description'> & { description: string | null })[] };
          current = co('draft', { ...b, reason: b.reason ?? '', lines: b.lines.map((l, i) => ({ ...l, key: `l${i}`, description: l.description ?? '' })) });
          return jsonResponse(current);
        },
        [`POST /api/projects/${PID}/change-orders/1/send`]: () => {
          calls.push({ key: 'send', body: null });
          current = { ...current, status: 'sent', sentAt: '2026-12-01T12:00:00Z' };
          return jsonResponse(current);
        },
      }),
    );
    renderApp(`/projects/${PID}?tab=change-orders`);
    fireEvent.click(await screen.findByRole('button', { name: 'New change order' }));
    const editor = await screen.findByRole('region', { name: 'Change order editor' });
    fireEvent.change(within(editor).getByLabelText('Title'), { target: { value: 'Pantry shelving' } });
    fireEvent.change(within(editor).getByLabelText('Reason for the change'), { target: { value: 'Client asked for shelving.' } });
    fireEvent.click(within(editor).getByRole('button', { name: 'Add line' }));
    fireEvent.change(within(editor).getByLabelText('Line 1 description'), { target: { value: 'Walnut shelving' } });
    fireEvent.change(within(editor).getByLabelText('Qty'), { target: { value: '5' } });
    fireEvent.change(within(editor).getByLabelText('Unit price'), { target: { value: '450' } });
    fireEvent.click(within(editor).getByRole('button', { name: 'Add line' }));
    const line2 = within(editor).getByRole('group', { name: 'Line 2' });
    fireEvent.change(within(line2).getByLabelText('Line 2 description'), { target: { value: 'Remove one lighting run' } });
    fireEvent.change(within(line2).getByLabelText('Unit price'), { target: { value: '-600' } });
    // 2,250 − 600 = 1,650; no taxable lines yet.
    expect(within(editor).getByLabelText('Change order totals')).toHaveTextContent('$1,650.00');
    fireEvent.click(within(editor).getByRole('button', { name: 'Save and send' }));
    await waitFor(() => expect(calls.map((c) => c.key)).toEqual(['create', 'save', 'send']));
    expect(calls[1]!.body).toMatchObject({
      title: 'Pantry shelving',
      reason: 'Client asked for shelving.',
      taxRateBp: 700,
      lines: [
        { kind: 'custom', name: 'Walnut shelving', quantity: '5', unit: 'each', unitPriceCents: 45_000, taxable: false, description: null },
        { name: 'Remove one lighting run', unitPriceCents: -60_000 },
      ],
    });
    expect(await screen.findByText(/CO-1 sent\. It is now frozen/)).toBeInTheDocument();
  });
});

describe('payments', () => {
  it('applies a payment to the oldest open invoice by default, and links receipts', async () => {
    let sent: Record<string, unknown> | undefined;
    const open = {
      id: 'inv-1', number: 1002, kind: 'progress' as const, status: 'issued' as const,
      project: { id: PID, number: 1001, title: 'Kitchen, Ana Lopez', status: 'in_progress' as const },
      customer: { id: 'c1', number: 1001, name: 'Ana Lopez' },
      issueDate: '2026-11-20', dueDate: '2026-11-20', totalCents: 1_928_200,
      balance: { state: 'open' as const, paidCents: 0, balanceCents: 1_928_200, daysOverdue: 0 },
      createdAt: '2026-11-20T12:00:00Z', updatedAt: '2026-11-20T12:00:00Z',
    };
    const d = detail('bookkeeper', { invoices: [open] });
    mockApi(
      routes('bookkeeper', d, {
        [`POST /api/projects/${PID}/payments`]: (body) => {
          sent = body as Record<string, unknown>;
          return jsonResponse(d);
        },
      }),
    );
    renderApp(`/projects/${PID}?tab=payments`);
    const invoices = await screen.findByRole('region', { name: 'Invoices' });
    expect(within(invoices).getByRole('link', { name: 'INV-1002 · Progress invoice' })).toHaveAttribute('href', '/payments/invoices/inv-1');
    expect(screen.getByRole('link', { name: 'Receipt' }).getAttribute('href')).toContain('/api/payments/pay1/receipt');
    const form = screen.getByRole('form', { name: 'Record a payment' });
    expect(within(form).getByLabelText('Apply to')).toHaveValue('inv-1');
    expect(within(form).getByLabelText('Amount')).toHaveValue('19282');
    fireEvent.click(within(form).getByRole('button', { name: 'Record payment' }));
    await waitFor(() => expect(sent).toMatchObject({ invoiceId: 'inv-1', paymentItemId: null, amountCents: 1_928_200 }));
  });

  it('records a payment, asking for confirmation when it is more than the balance', async () => {
    const sent: Record<string, unknown>[] = [];
    mockApi(
      routes('bookkeeper', detail('bookkeeper'), {
        [`POST /api/projects/${PID}/payments`]: (body) => {
          sent.push(body as Record<string, unknown>);
          if (!(body as { confirmOverpayment?: boolean }).confirmOverpayment) return jsonResponse({ error: 'More than outstanding', fieldErrors: { amountCents: 'This is $10.00 more than the outstanding balance of $33,743.50. Confirm to record it anyway.' } }, 409);
          return jsonResponse(detail('bookkeeper'));
        },
      }),
    );
    renderApp(`/projects/${PID}?tab=payments`);
    const form = await screen.findByRole('form', { name: 'Record a payment' });
    // Suggests the next open item and its balance.
    expect(within(form).getByLabelText('For')).toHaveValue('i-prog');
    expect(within(form).getByLabelText('Amount')).toHaveValue('19282');
    fireEvent.change(within(form).getByLabelText('Amount'), { target: { value: '33,753.50' } });
    fireEvent.change(within(form).getByLabelText('Reference'), { target: { value: 'Wire 77' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Record payment' }));
    expect(await within(form).findByText(/This is \$10\.00 more than the outstanding balance/)).toBeInTheDocument();
    fireEvent.click(within(form).getByLabelText(/Record it anyway/));
    fireEvent.click(within(form).getByRole('button', { name: 'Record payment' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ paymentItemId: 'i-prog', amountCents: 3_375_350, method: 'check', reference: 'Wire 77', confirmOverpayment: true });
    expect(await screen.findByText('Payment of $33,753.50 recorded.')).toBeInTheDocument();
  });
});
