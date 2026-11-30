import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type {
  LeadDetailResponse,
  OpportunityDetailResponse,
  OpportunityListItem,
  PipelineBoard,
  PipelineResults,
  PipelineStage,
  PipelineSummary,
  Role,
} from '@velluto/shared';
import { jsonResponse, mockApi, renderApp, sessionFor, signedInRoutes } from '../../test/fixtures';

const ME = '00000000-0000-4000-8000-000000000001';
const OPP_ID = '0a000000-0000-4000-8000-000000000001';
const CUSTOMER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LEAD_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const STAGES: PipelineStage[] = [
  { id: 'st-1', name: 'Qualified', position: 10, probability: 10, active: true, openCount: 0, openValueCents: 0 },
  { id: 'st-2', name: 'Consultation', position: 20, probability: 25, active: true, openCount: 1, openValueCents: 4_500_000 },
  { id: 'st-3', name: 'Estimate sent', position: 30, probability: 60, active: true, openCount: 0, openValueCents: 0 },
  { id: 'st-old', name: 'Old stage', position: 40, probability: 50, active: false, openCount: 0, openValueCents: 0 },
];

function item(over: Partial<OpportunityListItem> = {}): OpportunityListItem {
  return {
    id: OPP_ID,
    title: 'Kitchen remodel, Santos',
    service: 'Luxury Kitchen Remodeling',
    status: 'open',
    stage: { id: 'st-2', name: 'Consultation', probability: 25 },
    valueCents: 4_500_000,
    expectedCloseOn: '2026-01-15',
    customer: { id: CUSTOMER_ID, number: 1001, name: 'Maria Santos', companyName: null },
    property: { id: 'p-1', address: '12 Ocean Ave, Delray Beach, FL 33483' },
    owner: { id: ME, fullName: 'Olivia Owner' },
    lead: { id: LEAD_ID, name: 'Maria Santos' },
    closedAt: null,
    createdAt: '2026-11-01T12:00:00Z',
    updatedAt: '2026-11-02T12:00:00Z',
    ...over,
  };
}

function detail(over: Partial<OpportunityDetailResponse['opportunity']> = {}): OpportunityDetailResponse {
  return {
    opportunity: { ...item(), source: { id: 's-web', key: 'website', name: 'Website' }, lostReason: null, outcomeNote: null, createdBy: { id: ME, fullName: 'Olivia Owner' }, ...over },
    activities: [
      { id: '2', occurredAt: '2026-11-02T12:00:00Z', kind: 'stage_changed', body: null, author: { id: ME, fullName: 'Olivia Owner' }, details: { from: { name: 'Qualified' }, to: { name: 'Consultation' } } },
      { id: '1', occurredAt: '2026-11-01T12:00:00Z', kind: 'created', body: null, author: { id: ME, fullName: 'Olivia Owner' }, details: { via: 'lead', leadId: LEAD_ID } },
    ],
    estimates: [],
    projects: [],
  };
}

const board = (stageId = 'st-2'): PipelineBoard => ({
  columns: STAGES.filter((s) => s.active).map((stage) => {
    const items = stage.id === stageId ? [item({ stage: { id: stage.id, name: stage.name, probability: stage.probability } })] : [];
    return { stage, items, count: items.length, valueCents: items.length ? 4_500_000 : 0, weightedCents: items.length ? 1_125_000 : 0 };
  }),
  totals: { count: 1, valueCents: 4_500_000, weightedCents: 1_125_000 },
});

const SUMMARY: PipelineSummary = { count: 1, valueCents: 4_500_000, weightedCents: 1_125_000, closingThisMonth: { count: 0, valueCents: 0 }, overdue: 1, mine: 1 };

function routes(role: Role = 'owner') {
  return {
    ...signedInRoutes(sessionFor(role)),
    'GET /api/pipeline/stages': () => jsonResponse({ items: STAGES }),
    'GET /api/opportunities/board': () => jsonResponse(board()),
    'GET /api/opportunities/summary': () => jsonResponse(SUMMARY),
    'GET /api/opportunities/owners': () => jsonResponse({ items: [{ id: ME, fullName: 'Olivia Owner', role: 'owner' }] }),
    'GET /api/opportunities': () => jsonResponse({ items: [item()], total: 1, totals: { count: 1, valueCents: 4_500_000, weightedCents: 1_125_000 } }),
    [`GET /api/opportunities/${OPP_ID}`]: () => jsonResponse(detail()),
    'GET /api/leads/summary': () => jsonResponse({ new: 0, unassigned: 0, followUpsDue: 0, mine: 0, open: 0 }),
  };
}

const requested = (api: ReturnType<typeof mockApi>, prefix: string) =>
  api.mock.calls.map(([url, init]) => `${init?.method ?? 'GET'} ${String(url)}`).filter((u) => u.includes(prefix));

/** A stand-in for the browser's DataTransfer during drag and drop. */
function dataTransfer() {
  const data: Record<string, string> = {};
  return { setData: (k: string, v: string) => void (data[k] = v), getData: (k: string) => data[k] ?? '', effectAllowed: '', dropEffect: '' };
}

describe('pipeline board', () => {
  it('shows headline figures and a column per stage with totals and cards', async () => {
    mockApi(routes());
    renderApp('/pipeline');
    const column = await screen.findByRole('region', { name: 'Consultation, 1 opportunity' });
    expect(within(column).getByText('25%')).toBeInTheDocument();
    expect(within(column).getByText('1 · $45,000 · weighted $11,250')).toBeInTheDocument();
    const card = within(column).getByRole('link', { name: /Kitchen remodel, Santos/ });
    expect(card).toHaveAttribute('href', `/pipeline/${OPP_ID}`);
    expect(within(card).getByText('Maria Santos')).toBeInTheDocument();
    expect(within(card).getByText(/Overdue/)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Qualified, 0 opportunities' })).toBeInTheDocument();
    expect(screen.getByText('Weighted forecast').closest('div')).toHaveTextContent('$11,250');
  });

  it('moves a card to another stage by dragging it', async () => {
    let patched: unknown;
    mockApi({
      ...routes(),
      // After the move, the server's board has the card in its new column.
      'GET /api/opportunities/board': () => jsonResponse(board(patched ? 'st-3' : 'st-2')),
      [`PATCH /api/opportunities/${OPP_ID}`]: (body) => {
        patched = body;
        return jsonResponse(detail({ stage: { id: 'st-3', name: 'Estimate sent', probability: 60 } }));
      },
    });
    renderApp('/pipeline');
    const card = (await screen.findByRole('link', { name: /Kitchen remodel, Santos/ })).closest('li')!;
    const target = screen.getByRole('region', { name: 'Estimate sent, 0 opportunities' });
    const dt = dataTransfer();
    fireEvent.dragStart(card, { dataTransfer: dt });
    fireEvent.dragOver(target, { dataTransfer: dt });
    fireEvent.drop(target, { dataTransfer: dt });
    await waitFor(() => expect(patched).toEqual({ stageId: 'st-3' }));
    expect(await within(screen.getByRole('region', { name: /^Estimate sent/ })).findByText('Kitchen remodel, Santos')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Consultation, 0 opportunities' })).toBeInTheDocument();
  });

  it('puts a card back and explains when the move is refused', async () => {
    mockApi({ ...routes(), [`PATCH /api/opportunities/${OPP_ID}`]: () => jsonResponse({ error: 'Choose an active stage.', fieldErrors: { stageId: 'Choose an active stage.' } }, 422) });
    renderApp('/pipeline');
    const card = (await screen.findByRole('link', { name: /Kitchen remodel, Santos/ })).closest('li')!;
    const target = screen.getByRole('region', { name: 'Estimate sent, 0 opportunities' });
    const dt = dataTransfer();
    fireEvent.dragStart(card, { dataTransfer: dt });
    fireEvent.drop(target, { dataTransfer: dt });
    expect(await screen.findByText('Choose an active stage.')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: /^Consultation/ })).getByText('Kitchen remodel, Santos')).toBeInTheDocument();
  });

  it('is read-only for bookkeepers and hidden from field crew', async () => {
    mockApi(routes('bookkeeper'));
    const { unmount } = renderApp('/pipeline');
    await screen.findByRole('region', { name: /^Consultation/ });
    expect(screen.queryByRole('button', { name: 'New opportunity' })).not.toBeInTheDocument();
    expect((await screen.findByRole('link', { name: /Kitchen remodel/ })).closest('li')).toHaveAttribute('draggable', 'false');
    unmount();

    mockApi(routes('field'));
    renderApp('/pipeline');
    expect(await screen.findByText(/You don't have access to this page/)).toBeInTheDocument();
    expect(within(screen.getByRole('navigation', { name: 'Main' })).queryByRole('link', { name: 'Sales Pipeline' })).not.toBeInTheDocument();
  });
});

describe('pipeline list and results', () => {
  it('sends outcome, close-date and search filters to the API', async () => {
    const api = mockApi(routes());
    renderApp('/pipeline/list');
    await screen.findByText('Kitchen remodel, Santos');
    fireEvent.click(screen.getByRole('button', { name: 'Won' }));
    fireEvent.change(screen.getByLabelText('Expected close'), { target: { value: 'this_month' } });
    fireEvent.change(screen.getByLabelText('Search opportunities'), { target: { value: 'santos' } });
    await waitFor(() => expect(requested(api, '/api/opportunities?').at(-1)).toContain('q=santos'), { timeout: 2000 });
    const last = requested(api, '/api/opportunities?').at(-1)!;
    for (const part of ['status=won', 'closing=this_month', 'q=santos']) expect(last).toContain(part);
  });

  it('reports wins, losses and why jobs were lost', async () => {
    const results: PipelineResults = {
      from: '2026-09-01',
      to: '2026-11-29',
      won: { count: 3, valueCents: 12_000_000 },
      lost: { count: 1, valueCents: 2_000_000 },
      winRate: 0.75,
      averageDaysToWin: 34.5,
      lostByReason: [{ reason: 'price', count: 1, valueCents: 2_000_000 }],
      byStage: [{ stage: { id: 'st-3', name: 'Estimate sent' }, won: 3, lost: 1 }],
    };
    mockApi({ ...routes(), 'GET /api/opportunities/results': () => jsonResponse(results) });
    renderApp('/pipeline/results');
    expect(await screen.findByText('75%')).toBeInTheDocument();
    expect(screen.getByText('Win rate').closest('div')).toHaveTextContent('75%');
    expect(screen.getByText('Days to win').closest('div')).toHaveTextContent('35');
    const reasons = screen.getByRole('region', { name: 'Why jobs were lost' });
    expect(within(reasons).getByText('Price')).toBeInTheDocument();
    expect(within(screen.getByRole('rowheader', { name: 'Estimate sent' }).closest('tr')!).getByText('3')).toBeInTheDocument();
  });
});

describe('opportunity page', () => {
  it('moves stages from the stage bar and shows a readable timeline', async () => {
    let patched: unknown;
    mockApi({
      ...routes(),
      [`PATCH /api/opportunities/${OPP_ID}`]: (body) => {
        patched = body;
        return jsonResponse(detail({ stage: { id: 'st-3', name: 'Estimate sent', probability: 60 } }));
      },
    });
    renderApp(`/pipeline/${OPP_ID}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Kitchen remodel, Santos' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'C-1001 Maria Santos' })).toHaveAttribute('href', `/customers/${CUSTOMER_ID}`);
    expect(screen.getByText('Moved: Qualified → Consultation')).toBeInTheDocument();
    expect(screen.getByText('Added to the pipeline from a lead')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Old stage/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Consultation/ })).toHaveAttribute('aria-current', 'step');
    fireEvent.click(screen.getByRole('button', { name: /Estimate sent/ }));
    await waitFor(() => expect(patched).toEqual({ stageId: 'st-3' }));
    expect(await screen.findByText('Moved to Estimate sent.')).toBeInTheDocument();
  });

  it('asks for a reason before marking lost, and offers to reopen afterwards', async () => {
    let patched: unknown;
    mockApi({
      ...routes(),
      [`PATCH /api/opportunities/${OPP_ID}`]: (body) => {
        patched = body;
        return jsonResponse(detail({ status: 'lost', lostReason: 'competitor', closedAt: '2026-11-29T12:00:00Z' }));
      },
    });
    renderApp(`/pipeline/${OPP_ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Mark lost' }));
    const dialog = screen.getByRole('dialog', { name: 'Mark as lost' });
    fireEvent.change(within(dialog).getByLabelText("Why didn't it go ahead?"), { target: { value: 'competitor' } });
    fireEvent.change(within(dialog).getByLabelText('Anything to add? (optional)'), { target: { value: 'Chose a big-box store' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mark as lost' }));
    await waitFor(() => expect(patched).toEqual({ status: 'lost', lostReason: 'competitor', outcomeNote: 'Chose a big-box store' }));
    expect(await screen.findByText(/Lost \(Chose a competitor\)/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reopen' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark won' })).not.toBeInTheDocument();
  });

  it('records the final value when won', async () => {
    let patched: unknown;
    mockApi({
      ...routes(),
      [`PATCH /api/opportunities/${OPP_ID}`]: (body) => {
        patched = body;
        return jsonResponse(detail({ status: 'won', valueCents: 4_800_000, closedAt: '2026-11-29T12:00:00Z' }));
      },
    });
    renderApp(`/pipeline/${OPP_ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Mark won' }));
    const dialog = screen.getByRole('dialog', { name: 'Mark as won' });
    expect(within(dialog).getByText(/The lead takes this value/)).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('Final value ($)'), { target: { value: '48,000' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mark as won' }));
    await waitFor(() => expect(patched).toEqual({ status: 'won', valueCents: 4_800_000, outcomeNote: '' }));
    expect(await screen.findByText('Marked as won.')).toBeInTheDocument();
  });

  it('is read-only for project managers', async () => {
    mockApi(routes('project_manager'));
    renderApp(`/pipeline/${OPP_ID}`);
    await screen.findByRole('heading', { level: 1, name: 'Kitchen remodel, Santos' });
    expect(screen.queryByRole('button', { name: 'Mark won' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Estimate sent/ })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Add to timeline' })).not.toBeInTheDocument();
  });
});

describe('new opportunity', () => {
  it('finds a customer, defaults to their primary property, and creates the opportunity', async () => {
    let created: Record<string, unknown> | undefined;
    mockApi({
      ...routes(),
      'GET /api/customers': () =>
        jsonResponse({
          items: [{ id: CUSTOMER_ID, number: 1001, name: 'Maria Santos', kind: 'individual', companyName: null, email: null, phone: null, status: 'active', owner: null, primaryAddress: '12 Ocean Ave', propertyCount: 1, openLeadCount: 0, onMaintenancePlan: false, createdAt: '2026-11-01T12:00:00Z' }],
          total: 1,
        }),
      [`GET /api/customers/${CUSTOMER_ID}`]: () =>
        jsonResponse({
          customer: { id: CUSTOMER_ID },
          properties: [
            { id: 'p-2', label: 'Condo', addressLine1: '400 Atlantic Blvd', addressLine2: null, city: 'Boca Raton', state: 'FL', postalCode: null, isPrimary: false, archived: false },
            { id: 'p-1', label: 'Home', addressLine1: '12 Ocean Ave', addressLine2: null, city: 'Delray Beach', state: 'FL', postalCode: null, isPrimary: true, archived: false },
          ],
        }),
      'POST /api/opportunities': (body) => {
        created = body as Record<string, unknown>;
        return jsonResponse(detail(), 201);
      },
    });
    renderApp('/pipeline');
    fireEvent.click(await screen.findByRole('button', { name: 'New opportunity' }));
    const dialog = screen.getByRole('dialog', { name: 'New opportunity' });
    fireEvent.change(within(dialog).getByLabelText('Customer'), { target: { value: 'santos' } });
    fireEvent.click(await within(dialog).findByRole('button', { name: /C-1001 Maria Santos/ }));
    await waitFor(() => expect(within(dialog).getByLabelText('Property')).toHaveValue('p-1'));
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Butler pantry' } });
    fireEvent.change(within(dialog).getByLabelText('Value ($)'), { target: { value: '18500' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create opportunity' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Kitchen remodel, Santos' })).toBeInTheDocument();
    expect(created).toMatchObject({ customerId: CUSTOMER_ID, title: 'Butler pantry', propertyId: 'p-1', valueCents: 1_850_000, ownerUserId: ME, expectedCloseOn: null });
  });
});

describe('pipeline stages settings', () => {
  it('reorders stages and explains why a stage with open work cannot be switched off', async () => {
    let order: unknown;
    mockApi({
      ...routes(),
      'PUT /api/pipeline/stages/order': (body) => {
        order = body;
        return jsonResponse({ items: STAGES });
      },
      'PATCH /api/pipeline/stages/st-2': () => jsonResponse({ error: 'Move the 1 open opportunity out of "Consultation" first.' }, 409),
    });
    renderApp('/settings/pipeline');
    expect(await screen.findByText('25% · 1 open · $45,000')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Pipeline stages' })).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByRole('button', { name: 'Move Consultation earlier' }));
    await waitFor(() => expect(order).toEqual({ stageIds: ['st-2', 'st-1', 'st-3'] }));
    fireEvent.click(screen.getByRole('button', { name: 'Deactivate Consultation' }));
    expect(await screen.findByText('Move the 1 open opportunity out of "Consultation" first.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reactivate' })).toBeInTheDocument();
  });

  it('is only for owners and administrators', async () => {
    mockApi(routes('sales'));
    renderApp('/settings/pipeline');
    expect(await screen.findByText(/You don't have access to this page/)).toBeInTheDocument();
  });
});

describe('leads and the home page', () => {
  const lead = (over: Partial<LeadDetailResponse['lead']>): LeadDetailResponse => ({
    lead: {
      id: LEAD_ID,
      createdAt: '2026-11-20T12:00:00Z',
      updatedAt: '2026-11-20T12:00:00Z',
      status: 'contacted',
      name: 'Maria Santos',
      email: 'maria@example.com',
      phone: null,
      location: null,
      service: 'Luxury Kitchen Remodeling',
      budget: null,
      source: { id: 's-web', key: 'website', name: 'Website' },
      campaign: null,
      owner: null,
      nextFollowUpAt: null,
      attachmentCount: 0,
      viaWebsite: true,
      customer: { id: CUSTOMER_ID, number: 1001, name: 'Maria Santos' },
      property: null,
      opportunity: null,
      timeline: null,
      description: null,
      consentAt: null,
      consultationAt: null,
      estimatedValueCents: 4_500_000,
      lostReason: null,
      attachments: [],
      attribution: {},
      createdBy: null,
      ...over,
    },
    activities: [],
    possibleDuplicates: [],
  });
  const leadRoutes = (body: LeadDetailResponse) => ({
    ...routes(),
    [`GET /api/leads/${LEAD_ID}`]: () => jsonResponse(body),
    'GET /api/leads/assignees': () => jsonResponse({ items: [] }),
    'GET /api/marketing/sources': () => jsonResponse({ items: [] }),
    'GET /api/marketing/campaigns': () => jsonResponse({ items: [] }),
    [`GET /api/customers/${CUSTOMER_ID}`]: () => jsonResponse({ customer: { id: CUSTOMER_ID }, properties: [] }),
  });

  it('shows a lead in the pipeline with its opportunity instead of the status control', async () => {
    mockApi(leadRoutes(lead({ opportunity: { id: OPP_ID, status: 'open', stageName: 'Consultation' } })));
    renderApp(`/leads/${LEAD_ID}`);
    expect(await screen.findByText('Follows its opportunity in the sales pipeline.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Status')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the opportunity' })).toHaveAttribute('href', `/pipeline/${OPP_ID}`);
  });

  it('adds a converted lead to the pipeline with a title and value from the lead', async () => {
    let created: Record<string, unknown> | undefined;
    mockApi({
      ...leadRoutes(lead({})),
      'POST /api/opportunities': (body) => {
        created = body as Record<string, unknown>;
        return jsonResponse(detail(), 201);
      },
    });
    renderApp(`/leads/${LEAD_ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Add to the sales pipeline' }));
    const dialog = screen.getByRole('dialog', { name: 'Add to the sales pipeline' });
    expect(within(dialog).getByLabelText('Title')).toHaveValue('Luxury Kitchen Remodeling, Santos');
    expect(within(dialog).getByLabelText('Value ($)')).toHaveValue('45000');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create opportunity' }));
    await waitFor(() => expect(created).toMatchObject({ customerId: CUSTOMER_ID, leadId: LEAD_ID, valueCents: 4_500_000 }));
  });

  it('summarises the pipeline on the dashboard home', async () => {
    mockApi(routes());
    renderApp('/');
    const card = await screen.findByRole('region', { name: 'Sales pipeline' });
    expect(within(card).getByRole('link', { name: /\$45,000\s*Open value/ })).toHaveAttribute('href', '/pipeline');
    expect(within(card).getByRole('link', { name: /1\s*Past close date/ })).toHaveAttribute('href', '/pipeline/list?closing=overdue');
  });
});
