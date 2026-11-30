import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  calculateEstimate,
  type CatalogItem,
  type EstimateContent,
  type EstimateDetailResponse,
  type EstimateListItem,
  type EstimateSettings,
  type EstimateVersionDetail,
  type Role,
} from '@velluto/shared';
import { jsonResponse, mockApi, renderApp, sessionFor, signedInRoutes } from '../../test/fixtures';

const EST = 'e0000000-0000-4000-8000-000000000001';
const OPP = 'o0000000-0000-4000-8000-000000000001';
const CUST = 'c0000000-0000-4000-8000-000000000001';
const ME = '00000000-0000-4000-8000-000000000001';

const line = (key: string, name: string, quantity: string, unitPriceCents: number, extra: Partial<EstimateContent['sections'][number]['lines'][number]> = {}) => ({
  key,
  kind: 'custom' as const,
  catalogItemId: null,
  name,
  description: null,
  quantity,
  unit: 'each',
  unitPriceCents,
  taxable: false,
  selected: true,
  ...extra,
});

const content = (extra: Partial<EstimateContent> = {}): EstimateContent => ({
  title: 'Kitchen renovation proposal',
  introduction: null,
  terms: 'Sample terms.',
  propertyId: null,
  validUntil: '2030-01-31',
  taxRateBp: 0,
  discount: { kind: 'none', value: 0, label: null },
  sections: [
    { key: 's1', kind: 'included', title: 'Cabinetry', description: null, lines: [line('l1', 'Walnut cabinetry', '1', 3_850_000), line('l2', 'Installation', '32', 9_800)] },
    { key: 's2', kind: 'choice', title: 'Countertops', description: null, lines: [line('q', 'Quartz', '48.5', 9_000), line('m', 'Marble', '48.5', 21_500, { selected: false })] },
    { key: 's3', kind: 'optional', title: 'Upgrades', description: null, lines: [line('u', 'Lighting', '1', 420_000, { selected: false })] },
  ],
  payments: [
    { kind: 'deposit', label: 'Deposit', due: 'On acceptance', percentBp: 3000, amountCents: null },
    { kind: 'final', label: 'Final payment', due: 'On completion', percentBp: null, amountCents: null },
  ],
  ...extra,
});

function version(v: number, status: EstimateVersionDetail['status'], extra: Partial<EstimateVersionDetail> = {}): EstimateVersionDetail {
  const c = extra.content ?? content();
  return {
    id: `v${v}`,
    estimateId: EST,
    estimateNumber: 1001,
    version: v,
    status,
    expired: false,
    content: c,
    totals: calculateEstimate(c),
    property: null,
    snapshot: null,
    issuedAt: status === 'draft' ? null : '2026-11-20T15:00:00Z',
    issuedBy: status === 'draft' ? null : { id: ME, fullName: 'Olivia Owner' },
    supersededAt: null,
    declinedAt: null,
    declineReason: null,
    acceptance: null,
    createdAt: '2026-11-20T12:00:00Z',
    updatedAt: '2026-11-20T12:00:00Z',
    ...extra,
  };
}

const listItem = (extra: Partial<EstimateListItem> = {}): EstimateListItem => ({
  id: EST,
  number: 1001,
  title: 'Kitchen renovation proposal',
  status: 'issued',
  latestVersion: 1,
  hasDraft: false,
  totalCents: 4_599_150,
  validUntil: '2030-01-31',
  customer: { id: CUST, number: 1001, name: 'Maria Santos', companyName: null },
  opportunity: { id: OPP, title: 'Kitchen, Santos' },
  createdAt: '2026-11-20T12:00:00Z',
  updatedAt: '2026-11-20T12:00:00Z',
  ...extra,
});

function detail(versions: EstimateVersionDetail[], extra: Partial<EstimateDetailResponse['estimate']> = {}): EstimateDetailResponse {
  return {
    estimate: {
      ...listItem({ latestVersion: versions[0]!.version, hasDraft: versions.some((v) => v.status === 'draft'), status: versions.some((v) => v.status === 'issued') ? 'issued' : 'draft' }),
      opportunity: { id: OPP, title: 'Kitchen, Santos', status: 'open', stageName: 'Consultation' },
      voidedAt: null,
      voidReason: null,
      createdBy: { id: ME, fullName: 'Olivia Owner' },
      ...extra,
    },
    versions: versions.map((v) => ({ id: v.id, version: v.version, status: v.status, totalCents: v.totals.totalCents, validUntil: v.content.validUntil, expired: v.expired, issuedAt: v.issuedAt, acceptedAt: null, createdAt: v.createdAt, updatedAt: v.updatedAt })),
    events: [{ id: '1', kind: 'created', version: 1, occurredAt: '2026-11-20T12:00:00Z', actor: { id: ME, fullName: 'Olivia Owner' }, details: {} }],
    projects: [],
  };
}

const CATALOG: CatalogItem[] = [{ id: 'cat-1', kind: 'material', code: 'MAT-QTZ', name: 'Quartz countertop', description: null, unit: 'sq ft', unitPriceCents: 9_000, taxable: true, active: true, updatedAt: '2026-11-01T00:00:00Z' }];

function routes(role: Role, versions: EstimateVersionDetail[], extra: Record<string, (body: unknown, url: string) => Response> = {}) {
  return {
    ...signedInRoutes(sessionFor(role)),
    'GET /api/estimates': () => jsonResponse({ items: [listItem(), listItem({ id: 'e2', number: 1002, title: 'Primary bath', status: 'draft', totalCents: 0 })], total: 2 }),
    [`GET /api/estimates/${EST}`]: () => jsonResponse(detail(versions)),
    ...Object.fromEntries(versions.map((v) => [`GET /api/estimates/${EST}/versions/${v.version}`, () => jsonResponse(v)])),
    [`GET /api/customers/${CUST}`]: () => jsonResponse({ customer: { id: CUST }, properties: [] }),
    'GET /api/catalog': () => jsonResponse({ items: CATALOG }),
    'GET /api/pipeline/stages': () =>
      jsonResponse({
        items: [
          { id: 'st-1', name: 'Consultation', position: 10, probability: 25, active: true, openCount: 1, openValueCents: 0 },
          { id: 'st-2', name: 'Estimate sent', position: 20, probability: 60, active: true, openCount: 0, openValueCents: 0 },
        ],
      }),
    [`GET /api/opportunities/${OPP}`]: () => jsonResponse({ opportunity: { id: OPP, status: 'open', stage: { id: 'st-1', name: 'Consultation', probability: 25 } }, activities: [], estimates: [] }),
    ...extra,
  };
}

describe('estimates list', () => {
  it('lists estimates with number, status and total, and filters by status', async () => {
    const api = mockApi(routes('owner', [version(1, 'issued')]));
    renderApp('/estimates');
    const row = (await screen.findByText('Kitchen renovation proposal')).closest('a')!;
    expect(row).toHaveAttribute('href', `/estimates/${EST}`);
    expect(within(row).getByText('E-1001')).toBeInTheDocument();
    expect(within(row).getByText('Issued')).toBeInTheDocument();
    expect(within(row).getByText('$45,991.50')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Accepted' }));
    await waitFor(() => expect(api.mock.calls.some(([u]) => String(u).includes('/api/estimates?status=accepted'))).toBe(true));
  });

  it('lets project managers read but not create, and keeps field crew out', async () => {
    mockApi(routes('project_manager', [version(1, 'issued')]));
    const { unmount } = renderApp('/estimates');
    await screen.findByText('Kitchen renovation proposal');
    expect(screen.queryByRole('button', { name: 'New estimate' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Proposal settings' })).not.toBeInTheDocument();
    unmount();
    mockApi(routes('field', [version(1, 'issued')]));
    renderApp('/estimates');
    expect(await screen.findByText(/You don't have access to this page/)).toBeInTheDocument();
    expect(within(screen.getByRole('navigation', { name: 'Main' })).queryByRole('link', { name: 'Estimates & Proposals' })).not.toBeInTheDocument();
  });
});

/** The Total figure of the totals panel (the subtotal can show the same amount). */
const totalIn = (region: HTMLElement) => within(region).getByText('Total').nextElementSibling?.textContent;

describe('draft editor', () => {
  it('recalculates live, adds catalogue items, and saves the whole draft', async () => {
    let saved: Record<string, unknown> | undefined;
    const draft = version(1, 'draft');
    mockApi(
      routes('sales', [draft], {
        [`PUT /api/estimates/${EST}/draft`]: (body) => {
          saved = body as Record<string, unknown>;
          return jsonResponse({ ...draft, updatedAt: '2026-11-21T00:00:00Z' });
        },
      }),
    );
    renderApp(`/estimates/${EST}`);
    const totals = await screen.findByRole('region', { name: 'Totals' });
    // 38,500 + 3,136 + quartz 4,365 = 46,001.00
    expect(totalIn(totals)).toBe('$46,001.00');
    expect(within(screen.getByRole('region', { name: 'Before issuing' })).getByText('Ready to issue.')).toBeInTheDocument();

    const cabinetry = screen.getByRole('region', { name: 'Section 1: Cabinetry' });
    fireEvent.change(within(cabinetry).getByLabelText('Line 2 quantity'), { target: { value: '40' } });
    expect(totalIn(totals)).toBe('$46,785.00');
    fireEvent.change(within(cabinetry).getByLabelText('Line 2 quantity'), { target: { value: '4.0001' } });
    expect(within(screen.getByRole('region', { name: 'Before issuing' })).getByText('Check the quantity of "Installation" in "Cabinetry".')).toBeInTheDocument();
    fireEvent.change(within(cabinetry).getByLabelText('Line 2 quantity'), { target: { value: '40' } });

    // Choose the marble alternative as proposed, and add a 5% discount and 7% tax.
    const tops = screen.getByRole('region', { name: 'Section 2: Countertops' });
    fireEvent.click(within(tops).getByLabelText('Propose Marble'));
    expect(totalIn(totals)).toBe('$52,847.50');
    fireEvent.change(screen.getByLabelText('Discount'), { target: { value: 'percent' } });
    fireEvent.change(screen.getByLabelText('Discount (%)'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Tax rate (%)'), { target: { value: '7' } });
    within(cabinetry).getAllByLabelText(/is taxable/).forEach((box) => fireEvent.click(box));

    // From the catalogue into the upgrades.
    const upgrades = screen.getByRole('region', { name: 'Section 3: Upgrades' });
    fireEvent.click(within(upgrades).getByRole('button', { name: 'Add from catalogue' }));
    const picker = screen.getByRole('dialog', { name: 'Add from catalogue' });
    fireEvent.click(await within(picker).findByRole('checkbox'));
    fireEvent.click(within(picker).getByRole('button', { name: 'Add 1 item' }));
    expect(within(upgrades).getByDisplayValue('Quartz countertop')).toBeInTheDocument();

    fireEvent.click(within(totals).getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(saved).toBeDefined());
    expect(saved).toMatchObject({ taxRateBp: 700, discount: { kind: 'percent', value: 500 } });
    const sections = saved!.sections as { kind: string; lines: { name: string; quantity: string; selected: boolean; taxable: boolean; catalogItemId: string | null; unitPriceCents: number }[] }[];
    expect(sections[0]!.lines.map((l) => [l.quantity, l.taxable])).toEqual([
      ['1', true],
      ['40', true],
    ]);
    expect(sections[1]!.lines.map((l) => l.selected)).toEqual([false, true]);
    expect(sections[2]!.lines.at(-1)).toMatchObject({ name: 'Quartz countertop', catalogItemId: 'cat-1', unitPriceCents: 9_000, selected: false, taxable: true });
    expect(sections[0]!.lines[0]).not.toHaveProperty('key');
    expect(await screen.findByText('Draft saved.')).toBeInTheDocument();
  });

  it('issues after saving, proposing the "Estimate sent" stage', async () => {
    let issued: unknown;
    const draft = version(1, 'draft');
    mockApi(
      routes('sales', [draft], {
        [`POST /api/estimates/${EST}/issue`]: (body) => {
          issued = body;
          return jsonResponse(version(1, 'issued'));
        },
      }),
    );
    renderApp(`/estimates/${EST}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Issue…' }));
    const dialog = screen.getByRole('dialog', { name: 'Issue version 1' });
    expect(within(dialog).getByText(/Issuing freezes version 1 at/)).toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByLabelText('Move the opportunity to')).toHaveValue('st-2'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Issue proposal' }));
    await waitFor(() => expect(issued).toEqual({ moveToStageId: 'st-2' }));
    expect(await screen.findByText(/Version 1 issued/)).toBeInTheDocument();
  });
});

describe('issued versions', () => {
  it('offers the PDF, and records acceptance with the customer’s choices and a live total', async () => {
    let accepted: Record<string, unknown> | undefined;
    const issued = version(1, 'issued');
    mockApi(
      routes('sales', [issued], {
        [`POST /api/estimates/${EST}/accept`]: (body) => {
          accepted = body as Record<string, unknown>;
          const sel = new Set(['l1', 'l2', 'm', 'u']);
          const t = calculateEstimate(issued.content, sel);
          return jsonResponse({
            ...issued,
            status: 'accepted',
            acceptance: { acceptedAt: new Date().toISOString(), signerName: 'Maria Santos', signerEmail: null, method: 'signed_proposal', selectedLineKeys: [...sel], ...t, acceptedAfterExpiry: false, note: null, recordedBy: { id: ME, fullName: 'Olivia Owner' }, recordedAt: new Date().toISOString() },
          });
        },
      }),
    );
    renderApp(`/estimates/${EST}`);
    expect(await screen.findByRole('link', { name: 'Download PDF' })).toHaveAttribute('href', `/api/estimates/${EST}/versions/1/pdf?download=1`);
    expect(screen.getByRole('link', { name: 'Open PDF' })).toHaveAttribute('target', '_blank');
    fireEvent.click(screen.getByRole('button', { name: 'Record acceptance' }));
    const dialog = screen.getByRole('dialog', { name: 'Record acceptance of version 1' });
    expect(within(dialog).getByText('$46,001.00')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('radio', { name: /Marble/ }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Lighting/ }));
    // 46,001 − 4,365 + 10,427.50 + 4,200 = 56,263.50
    expect(within(dialog).getByText('$56,263.50')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Accepted by')).toHaveValue('Maria Santos');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record acceptance' }));
    await waitFor(() => expect(accepted).toBeDefined());
    expect(accepted).toMatchObject({ version: 1, signerName: 'Maria Santos', method: 'signed_proposal' });
    expect((accepted!.selectedLineIds as string[]).sort()).toEqual(['m', 'u']);
    expect(await screen.findByText(/Accepted. The opportunity is won at \$56,263.50/)).toBeInTheDocument();
  });

  it('asks for confirmation before accepting an expired proposal', async () => {
    mockApi(routes('sales', [version(1, 'issued', { expired: true })]));
    renderApp(`/estimates/${EST}`);
    expect(await screen.findByText(/This proposal expired on/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Record acceptance' }));
    const dialog = screen.getByRole('dialog', { name: 'Record acceptance of version 1' });
    const submit = within(dialog).getByRole('button', { name: 'Record acceptance' });
    expect(submit).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /accepted it anyway/ }));
    expect(submit).toBeEnabled();
  });

  it('revises into a new draft, and is read-only for bookkeepers', async () => {
    let revised = false;
    mockApi(
      routes('sales', [version(1, 'issued')], {
        [`POST /api/estimates/${EST}/revise`]: () => {
          revised = true;
          return jsonResponse(version(2, 'draft'), 201);
        },
        [`GET /api/estimates/${EST}/versions/2`]: () => jsonResponse(version(2, 'draft')),
      }),
    );
    const { unmount } = renderApp(`/estimates/${EST}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Revise' }));
    await waitFor(() => expect(revised).toBe(true));
    expect(await screen.findByText('Version 2 started as a draft.')).toBeInTheDocument();
    unmount();

    mockApi(routes('bookkeeper', [version(1, 'issued')]));
    renderApp(`/estimates/${EST}`);
    await screen.findByRole('link', { name: 'Download PDF' });
    for (const name of ['Record acceptance', 'Record decline', 'Revise', 'Void estimate']) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
  });
});

describe('catalogue and settings', () => {
  it('lets owners add priced items; others only look', async () => {
    let created: unknown;
    mockApi(
      routes('owner', [version(1, 'issued')], {
        'POST /api/catalog': (body) => {
          created = body;
          return jsonResponse(CATALOG[0], 201);
        },
      }),
    );
    const { unmount } = renderApp('/estimates/catalog');
    expect(await screen.findByText('Quartz countertop')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
    const dialog = screen.getByRole('dialog', { name: 'Add catalogue item' });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Cabinet installation' } });
    fireEvent.change(within(dialog).getByLabelText('Unit price ($)'), { target: { value: '98' } });
    fireEvent.change(within(dialog).getByLabelText('Unit'), { target: { value: 'hour' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(created).toMatchObject({ kind: 'labor', name: 'Cabinet installation', unit: 'hour', unitPriceCents: 9_800, taxable: false }));
    unmount();

    mockApi(routes('sales', [version(1, 'issued')]));
    renderApp('/estimates/catalog');
    await screen.findByText('Quartz countertop');
    expect(screen.queryByRole('button', { name: 'Add item' })).not.toBeInTheDocument();
  });

  it('saves proposal settings for owners', async () => {
    const settings: EstimateSettings = {
      businessName: 'Velluto Interiors LLC',
      tagline: 'Where Craftsmanship Meets Distinction.',
      address: null,
      phone: null,
      email: null,
      website: null,
      licenseNumber: null,
      defaultTaxRateBp: 0,
      defaultValidDays: 30,
      defaultTerms: 'SAMPLE TERMS',
      defaultPaymentSchedule: content().payments,
      updatedAt: '2026-11-30T00:00:00Z',
    };
    let put: Record<string, unknown> | undefined;
    mockApi(
      routes('owner', [version(1, 'issued')], {
        'GET /api/estimates/settings': () => jsonResponse(settings),
        'PUT /api/estimates/settings': (body) => {
          put = body as Record<string, unknown>;
          return jsonResponse({ ...settings, ...(body as object) });
        },
      }),
    );
    renderApp('/estimates/settings');
    fireEvent.change(await screen.findByLabelText('Phone'), { target: { value: '(561) 555-0100' } });
    fireEvent.change(screen.getByLabelText('License number'), { target: { value: 'CGC1234567' } });
    fireEvent.change(screen.getByLabelText('Tax rate (%)'), { target: { value: '6.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(put).toMatchObject({ phone: '(561) 555-0100', licenseNumber: 'CGC1234567', defaultTaxRateBp: 650, defaultValidDays: 30 }));
    expect(await screen.findByText(/Settings saved/)).toBeInTheDocument();
  });
});
