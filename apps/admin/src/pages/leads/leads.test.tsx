import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { CampaignInfo, LeadDetailResponse, LeadListItem, LeadListResponse, LeadSourceInfo, MarketingReport, Role } from '@velluto/shared';
import { jsonResponse, mockApi, renderApp, sessionFor, signedInRoutes } from '../../test/fixtures';

const SOURCES: LeadSourceInfo[] = [
  { id: 's-web', key: 'website', name: 'Website', active: true, sortOrder: 10, leadCount: 4 },
  { id: 's-ig', key: 'instagram', name: 'Instagram', active: true, sortOrder: 60, leadCount: 2 },
  { id: 's-show', key: 'showroom', name: 'Showroom / walk-in', active: true, sortOrder: 100, leadCount: 1 },
];
const CAMPAIGNS: CampaignInfo[] = [
  { id: 'c-1', source: { id: 's-ig', key: 'instagram', name: 'Instagram' }, name: 'Spring Kitchens', code: 'spring-kitchens', startsOn: null, endsOn: null, spendCents: 150_000, notes: null, active: true, leadCount: 2 },
];
const LEAD_ID = '11111111-1111-4111-8111-111111111111';

function item(over: Partial<LeadListItem> = {}): LeadListItem {
  return {
    id: LEAD_ID,
    createdAt: new Date().toISOString(),
    status: 'new',
    name: 'Ana Lopez',
    email: 'ana@example.com',
    phone: '(561) 555-0101',
    location: 'Boca Raton',
    service: 'Luxury Kitchen Remodeling',
    budget: '$50,000 – $100,000',
    source: { id: 's-web', key: 'website', name: 'Website' },
    campaign: null,
    owner: null,
    nextFollowUpAt: null,
    attachmentCount: 1,
    viaWebsite: true,
    opportunity: null,
    ...over,
  };
}

function detail(over: Partial<LeadDetailResponse['lead']> = {}): LeadDetailResponse {
  return {
    lead: {
      ...item(),
      updatedAt: new Date().toISOString(),
      timeline: '3 – 6 months',
      description: 'Full kitchen with walnut cabinetry.',
      consentAt: new Date().toISOString(),
      consultationAt: null,
      estimatedValueCents: null,
      lostReason: null,
      attachments: [{ id: '22222222-2222-4222-8222-222222222222', originalName: 'kitchen.jpg', mimeType: 'image/jpeg', size: 1000 }],
      attribution: { utm_source: 'google', landing_page: '/services' },
      createdBy: null,
      customer: null,
      property: null,
      ...over,
    },
    activities: [
      { id: '2', occurredAt: new Date().toISOString(), kind: 'status_changed', body: null, author: { id: 'u1', fullName: 'Olivia Owner' }, details: { from: 'new', to: 'contacted' } },
      { id: '1', occurredAt: new Date().toISOString(), kind: 'created', body: null, author: null, details: { via: 'website' } },
    ],
    possibleDuplicates: [{ id: '33333333-3333-4333-8333-333333333333', name: 'Ana L.', status: 'lost', createdAt: '2026-01-05T12:00:00Z' }],
  };
}

const counts = { new: 3, contacted: 1, consultation_scheduled: 0, estimate_sent: 0, won: 2, lost: 1, archived: 0 };
const list = (items: LeadListItem[]): LeadListResponse => ({ items, total: items.length, counts });

function leadRoutes(role: Role = 'owner') {
  return {
    ...signedInRoutes(sessionFor(role)),
    'GET /api/leads': () => jsonResponse(list([item(), item({ id: '44444444-4444-4444-8444-444444444444', name: 'Ben Ortiz', status: 'contacted', owner: { id: 'u1', fullName: 'Olivia Owner' }, opportunity: { id: 'o1', status: 'open', stageName: 'Consultation' } })])),
    'GET /api/marketing/sources': () => jsonResponse({ items: SOURCES }),
    'GET /api/marketing/campaigns': () => jsonResponse({ items: CAMPAIGNS }),
    'GET /api/leads/assignees': () => jsonResponse({ items: [{ id: '00000000-0000-4000-8000-000000000001', fullName: 'Olivia Owner', role: 'owner' }] }),
    [`GET /api/leads/${LEAD_ID}`]: () => jsonResponse(detail()),
    'GET /api/leads/summary': () => jsonResponse({ new: 3, unassigned: 2, followUpsDue: 1, mine: 4, open: 6 }),
  };
}

const requested = (api: ReturnType<typeof mockApi>, prefix: string) =>
  api.mock.calls.map(([url, init]) => `${init?.method ?? 'GET'} ${String(url)}`).filter((u) => u.includes(prefix));

describe('lead inbox', () => {
  it('lists leads with status, source and owner, and counts per status', async () => {
    mockApi(leadRoutes());
    renderApp('/leads');
    expect(await screen.findByText('Ana Lopez')).toBeInTheDocument();
    const row = screen.getByText('Ben Ortiz').closest('a')!;
    expect(row).toHaveAttribute('href', '/leads/44444444-4444-4444-8444-444444444444');
    expect(within(row).getByText('Contacted')).toBeInTheDocument();
    expect(within(row).getByText('Pipeline: Consultation')).toBeInTheDocument();
    expect(within(screen.getByText('Ana Lopez').closest('a')!).getByText('Unassigned')).toBeInTheDocument();
    const tabs = screen.getByRole('navigation', { name: 'Lead status' });
    expect(within(tabs).getByRole('button', { name: 'Open, 4 leads' })).toHaveAttribute('aria-current', 'page');
    expect(within(tabs).getByRole('button', { name: 'Won, 2 leads' })).toBeInTheDocument();
  });

  it('sends filters and search to the API', async () => {
    const api = mockApi(leadRoutes());
    renderApp('/leads');
    await screen.findByText('Ana Lopez');
    fireEvent.click(screen.getByRole('button', { name: 'Mine' }));
    fireEvent.click(screen.getByLabelText('Follow-up due'));
    fireEvent.change(screen.getByLabelText('Source'), { target: { value: 's-ig' } });
    fireEvent.change(screen.getByLabelText('Search leads'), { target: { value: 'walnut' } });
    await waitFor(() => expect(requested(api, '/api/leads?').at(-1)).toMatch(/owner=me.*due=true.*source=s-ig.*q=walnut|q=walnut/), { timeout: 2000 });
    const last = requested(api, '/api/leads?').at(-1)!;
    for (const part of ['owner=me', 'due=true', 'source=s-ig', 'q=walnut']) expect(last).toContain(part);
  });

  it('hides the New lead button from people who can only read leads', async () => {
    mockApi(leadRoutes('project_manager'));
    renderApp('/leads');
    await screen.findByText('Ana Lopez');
    expect(screen.queryByRole('button', { name: 'New lead' })).not.toBeInTheDocument();
  });

  it('keeps field crew out, and out of the navigation', async () => {
    mockApi(leadRoutes('field'));
    renderApp('/leads');
    expect(await screen.findByText(/You don't have access to this page/)).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).queryByRole('link', { name: 'Lead Management' })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Marketing & Lead Sources' })).not.toBeInTheDocument();
  });
});

describe('lead page', () => {
  it('shows contact actions, photos, attribution, duplicates and a readable timeline', async () => {
    mockApi(leadRoutes());
    renderApp(`/leads/${LEAD_ID}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Ana Lopez' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Call \(561\) 555-0101/ })).toHaveAttribute('href', 'tel:5615550101');
    expect(screen.getByRole('img', { name: /kitchen\.jpg/ })).toHaveAttribute('src', `/api/leads/${LEAD_ID}/attachments/22222222-2222-4222-8222-222222222222`);
    expect(screen.getByText('Enquiry received from the website form')).toBeInTheDocument();
    expect(screen.getByText('Status: New → Contacted')).toBeInTheDocument();
    expect(screen.getByText('/services')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ana L.' })).toHaveAttribute('href', '/leads/33333333-3333-4333-8333-333333333333');
  });

  it('asks why before marking a lead lost', async () => {
    let patched: unknown;
    mockApi({
      ...leadRoutes(),
      [`PATCH /api/leads/${LEAD_ID}`]: (body) => {
        patched = body;
        return jsonResponse(detail({ status: 'lost', lostReason: 'price' }));
      },
    });
    renderApp(`/leads/${LEAD_ID}`);
    await screen.findByRole('heading', { level: 1, name: 'Ana Lopez' });
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'lost' } });
    const dialog = screen.getByRole('dialog', { name: 'Mark as lost' });
    expect(patched).toBeUndefined();
    fireEvent.change(within(dialog).getByLabelText("Why didn't it go ahead?"), { target: { value: 'price' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mark as lost' }));
    await waitFor(() => expect(patched).toEqual({ status: 'lost', lostReason: 'price' }));
    expect(await screen.findByText('Marked as lost.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('logs a call on the timeline', async () => {
    let logged: unknown;
    mockApi({
      ...leadRoutes(),
      [`POST /api/leads/${LEAD_ID}/activities`]: (body) => {
        logged = body;
        const d = detail();
        d.activities.unshift({ id: '3', occurredAt: new Date().toISOString(), kind: 'call', body: 'Booked a site visit', author: { id: 'u1', fullName: 'Olivia Owner' }, details: {} });
        return jsonResponse(d, 201);
      },
    });
    renderApp(`/leads/${LEAD_ID}`);
    await screen.findByRole('heading', { level: 1, name: 'Ana Lopez' });
    fireEvent.click(screen.getByRole('button', { name: 'Call' }));
    fireEvent.change(screen.getByLabelText('Call details'), { target: { value: 'Booked a site visit' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to timeline' }));
    expect(await screen.findByText('Booked a site visit')).toBeInTheDocument();
    expect(logged).toEqual({ kind: 'call', body: 'Booked a site visit' });
  });

  it('is read-only for project managers', async () => {
    mockApi(leadRoutes('project_manager'));
    renderApp(`/leads/${LEAD_ID}`);
    await screen.findByRole('heading', { level: 1, name: 'Ana Lopez' });
    expect(screen.queryByLabelText('Status')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add to timeline' })).not.toBeInTheDocument();
    expect(screen.getByText('Unassigned')).toBeInTheDocument();
  });
});

describe('new lead', () => {
  it('requires a source, then creates the lead and opens it', async () => {
    let created: Record<string, unknown> | undefined;
    const NEW_ID = '55555555-5555-4555-8555-555555555555';
    const walter = detail({ id: NEW_ID, name: 'Walter Walkin', viaWebsite: false });
    mockApi({
      ...leadRoutes(),
      'POST /api/leads/manual': (body) => {
        created = body as Record<string, unknown>;
        return jsonResponse(walter, 201);
      },
      [`GET /api/leads/${NEW_ID}`]: () => jsonResponse(walter),
    });
    renderApp('/leads');
    fireEvent.click(await screen.findByRole('button', { name: 'New lead' }));
    const dialog = screen.getByRole('dialog', { name: 'New lead' });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Walter Walkin' } });
    fireEvent.change(within(dialog).getByLabelText('Phone'), { target: { value: '561-555-0199' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create lead' }));
    expect(await within(dialog).findByText('Choose where this lead came from.')).toBeInTheDocument();
    expect(created).toBeUndefined();

    fireEvent.change(within(dialog).getByLabelText('Source'), { target: { value: 's-show' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create lead' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Walter Walkin' })).toBeInTheDocument();
    expect(created).toMatchObject({ name: 'Walter Walkin', phone: '561-555-0199', sourceId: 's-show', campaignId: null, ownerUserId: '00000000-0000-4000-8000-000000000001' });
  });
});

describe('dashboard home and marketing', () => {
  it('summarises the inbox with links to filtered views', async () => {
    mockApi(leadRoutes());
    renderApp('/');
    const due = await screen.findByRole('link', { name: /1\s*Follow-ups due/ });
    expect(due).toHaveAttribute('href', '/leads?due=true&sort=follow_up');
    expect(screen.getByRole('link', { name: /3\s*New/ })).toHaveAttribute('href', '/leads?status=new');
  });

  it('reports results by source and return by campaign', async () => {
    const report: MarketingReport = {
      from: '2026-09-01',
      to: '2026-11-29',
      sources: [{ source: { id: 's-ig', key: 'instagram', name: 'Instagram' }, leads: 2, won: 1, lost: 1, winRate: 0.5, wonValueCents: 3_000_000 }],
      campaigns: [
        {
          campaign: { id: 'c-1', name: 'Spring Kitchens', code: 'spring-kitchens', active: true },
          source: { id: 's-ig', key: 'instagram', name: 'Instagram' },
          spendCents: 150_000,
          leads: 2,
          won: 1,
          lost: 0,
          winRate: 1,
          wonValueCents: 3_000_000,
          costPerLeadCents: 75_000,
          returnOnSpend: 20,
        },
      ],
    };
    mockApi({ ...leadRoutes(), 'GET /api/marketing/report': () => jsonResponse(report) });
    renderApp('/marketing');
    const sourceRow = (await screen.findByRole('rowheader', { name: 'Instagram' })).closest('tr')!;
    expect(within(sourceRow).getByText('50%')).toBeInTheDocument();
    expect(within(sourceRow).getByText('$30,000')).toBeInTheDocument();
    const campaignRow = screen.getByText('Spring Kitchens').closest('tr')!;
    expect(within(campaignRow).getByText('$750')).toBeInTheDocument();
    expect(within(campaignRow).getByText('20.0×')).toBeInTheDocument();
  });

  it('gives each campaign a tracking link for the website', async () => {
    mockApi(leadRoutes());
    renderApp('/marketing/campaigns');
    fireEvent.click(await screen.findByRole('button', { name: 'Link' }));
    expect(screen.getByLabelText('Tracking link for the website')).toHaveValue(`${window.location.origin}/?utm_source=instagram&utm_campaign=spring-kitchens`);
  });
});
