import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { CustomerDetailResponse, CustomerListItem, CustomerMatch, LeadDetailResponse, Role } from '@velluto/shared';
import { propertyFromLocation } from '../../components/customers';
import { jsonResponse, mockApi, renderApp, sessionFor, signedInRoutes } from '../../test/fixtures';

const CUSTOMER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const HOME_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CONDO_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const LEAD_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ME = '00000000-0000-4000-8000-000000000001';

function listItem(over: Partial<CustomerListItem> = {}): CustomerListItem {
  return {
    id: CUSTOMER_ID,
    number: 1001,
    name: 'Grace Harper',
    kind: 'individual',
    companyName: null,
    email: 'grace@example.com',
    phone: '(561) 555-0123',
    status: 'active',
    owner: { id: ME, fullName: 'Olivia Owner' },
    primaryAddress: '12 Ocean Ave, Delray Beach, FL 33483',
    propertyCount: 2,
    openLeadCount: 1,
    onMaintenancePlan: true,
    createdAt: '2026-10-01T12:00:00Z',
    ...over,
  };
}

function customerDetail(): CustomerDetailResponse {
  return {
    customer: {
      ...listItem(),
      secondaryPhone: null,
      preferredContact: 'text',
      billingAddress: null,
      source: { id: 's-ref', key: 'referral', name: 'Referral' },
      createdBy: { id: ME, fullName: 'Olivia Owner' },
      updatedAt: '2026-11-01T12:00:00Z',
    },
    properties: [
      {
        id: HOME_ID,
        label: 'Home',
        addressLine1: '12 Ocean Ave',
        addressLine2: null,
        city: 'Delray Beach',
        state: 'FL',
        postalCode: '33483',
        accessNotes: 'Gate code 4321',
        maintenancePlan: 'annual',
        maintenanceSince: '2026-01-15',
        isPrimary: true,
        archived: false,
        createdAt: '2026-10-01T12:00:00Z',
      },
      {
        id: CONDO_ID,
        label: 'Condo',
        addressLine1: '400 Atlantic Blvd',
        addressLine2: 'Unit 9',
        city: 'Boca Raton',
        state: 'FL',
        postalCode: '33432',
        accessNotes: null,
        maintenancePlan: 'none',
        maintenanceSince: null,
        isPrimary: false,
        archived: false,
        createdAt: '2026-10-02T12:00:00Z',
      },
    ],
    opportunities: [],
    leads: [{ id: LEAD_ID, name: 'Grace Harper', status: 'won', service: 'Luxury Kitchen Remodeling', createdAt: '2026-09-20T12:00:00Z', estimatedValueCents: 4_500_000 }],
    history: [
      {
        id: 'l9',
        occurredAt: '2026-11-02T12:00:00Z',
        kind: 'status_changed',
        body: null,
        author: { id: ME, fullName: 'Olivia Owner' },
        details: { from: 'estimate_sent', to: 'won' },
        lead: { id: LEAD_ID, name: 'Grace Harper' },
        opportunity: null,
      },
      {
        id: 'c3',
        occurredAt: '2026-10-02T12:00:00Z',
        kind: 'property_added',
        body: null,
        author: { id: ME, fullName: 'Olivia Owner' },
        details: { address: '400 Atlantic Blvd, Unit 9, Boca Raton, FL 33432', label: 'Condo', maintenancePlan: 'none' },
        lead: null,
        opportunity: null,
      },
      { id: 'c2', occurredAt: '2026-10-01T12:05:00Z', kind: 'lead_linked', body: null, author: { id: ME, fullName: 'Olivia Owner' }, details: { leadName: 'Grace Harper', service: 'Luxury Kitchen Remodeling' }, lead: null, opportunity: null },
      { id: 'c1', occurredAt: '2026-10-01T12:00:00Z', kind: 'created', body: null, author: { id: ME, fullName: 'Olivia Owner' }, details: { via: 'lead' }, lead: null, opportunity: null },
    ],
    projects: [],
    possibleDuplicates: [{ id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', number: 1004, name: 'G. Harper', matchedOn: ['phone'] }],
  };
}

const MATCH: CustomerMatch = {
  id: CUSTOMER_ID,
  number: 1001,
  name: 'Grace Harper',
  companyName: null,
  email: 'grace@example.com',
  phone: '(561) 555-0123',
  status: 'active',
  matchedOn: ['email'],
  properties: [
    { id: CONDO_ID, address: '400 Atlantic Blvd, Unit 9, Boca Raton, FL 33432', isPrimary: false },
    { id: HOME_ID, address: '12 Ocean Ave, Delray Beach, FL 33483', isPrimary: true },
  ],
};

function leadDetail(over: Partial<LeadDetailResponse['lead']> = {}): LeadDetailResponse {
  return {
    lead: {
      id: LEAD_ID,
      createdAt: '2026-11-20T12:00:00Z',
      updatedAt: '2026-11-20T12:00:00Z',
      status: 'won',
      name: 'Grace Harper',
      email: 'grace@example.com',
      phone: null,
      location: 'Delray Beach',
      service: 'Bathroom Remodeling',
      budget: null,
      source: { id: 's-ref', key: 'referral', name: 'Referral' },
      campaign: null,
      owner: null,
      nextFollowUpAt: null,
      attachmentCount: 0,
      viaWebsite: false,
      customer: null,
      property: null,
      opportunity: null,
      timeline: null,
      description: null,
      consentAt: null,
      consultationAt: null,
      estimatedValueCents: null,
      lostReason: null,
      attachments: [],
      attribution: {},
      createdBy: { id: ME, fullName: 'Olivia Owner' },
      ...over,
    },
    activities: [{ id: '1', occurredAt: '2026-11-20T12:00:00Z', kind: 'created', body: null, author: { id: ME, fullName: 'Olivia Owner' }, details: { via: 'staff' } }],
    possibleDuplicates: [],
  };
}

function routes(role: Role = 'owner') {
  return {
    ...signedInRoutes(sessionFor(role)),
    'GET /api/customers': () => jsonResponse({ items: [listItem(), listItem({ id: 'f0000000-0000-4000-8000-000000000000', number: 1002, name: 'Pat Lane', kind: 'business', companyName: 'Seaside Rentals LLC', openLeadCount: 0, onMaintenancePlan: false, propertyCount: 0, primaryAddress: null })], total: 2 }),
    'GET /api/customers/owners': () => jsonResponse({ items: [{ id: ME, fullName: 'Olivia Owner', role: 'owner' }] }),
    'GET /api/customers/matches': () => jsonResponse({ items: [] }),
    [`GET /api/customers/${CUSTOMER_ID}`]: () => jsonResponse(customerDetail()),
    'GET /api/marketing/sources': () => jsonResponse({ items: [] }),
    'GET /api/marketing/campaigns': () => jsonResponse({ items: [] }),
    'GET /api/leads/assignees': () => jsonResponse({ items: [] }),
    [`GET /api/leads/${LEAD_ID}`]: () => jsonResponse(leadDetail()),
  };
}

const requested = (api: ReturnType<typeof mockApi>, prefix: string) =>
  api.mock.calls.map(([url, init]) => `${init?.method ?? 'GET'} ${String(url)}`).filter((u) => u.includes(prefix));

describe('customer list', () => {
  it('shows each customer with number, address, plan and open leads', async () => {
    mockApi(routes());
    renderApp('/customers');
    const row = (await screen.findByText('Grace Harper')).closest('a')!;
    expect(row).toHaveAttribute('href', `/customers/${CUSTOMER_ID}`);
    expect(within(row).getByText('C-1001')).toBeInTheDocument();
    expect(within(row).getByText('12 Ocean Ave, Delray Beach, FL 33483')).toBeInTheDocument();
    expect(within(row).getByText('+1 more property')).toBeInTheDocument();
    expect(within(row).getByText('Maintenance')).toBeInTheDocument();
    expect(within(row).getByText('1 open lead')).toBeInTheDocument();
    // Businesses are listed by company name, with the contact underneath.
    const business = screen.getByText('Seaside Rentals LLC').closest('a')!;
    expect(within(business).getByText(/Pat Lane/)).toBeInTheDocument();
    expect(within(business).getByText('No property yet')).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Customer Management' })).toHaveClass('nav-link-active');
    expect(within(nav).getByRole('link', { name: 'Lead Management' })).not.toHaveClass('nav-link-active');
  });

  it('sends search and filters to the API', async () => {
    const api = mockApi(routes());
    renderApp('/customers');
    await screen.findByText('Grace Harper');
    fireEvent.click(screen.getByRole('button', { name: 'Archived' }));
    fireEvent.change(screen.getByLabelText('Maintenance plan'), { target: { value: 'any' } });
    fireEvent.change(screen.getByLabelText('Search customers'), { target: { value: 'ocean' } });
    await waitFor(() => expect(requested(api, '/api/customers?').at(-1)).toContain('q=ocean'), { timeout: 2000 });
    const last = requested(api, '/api/customers?').at(-1)!;
    for (const part of ['status=archived', 'plan=any', 'q=ocean']) expect(last).toContain(part);
  });

  it('lets bookkeepers look but not add, and keeps field crew out', async () => {
    mockApi(routes('bookkeeper'));
    const { unmount } = renderApp('/customers');
    await screen.findByText('Grace Harper');
    expect(screen.queryByRole('button', { name: 'New customer' })).not.toBeInTheDocument();
    unmount();

    mockApi(routes('field'));
    renderApp('/customers');
    expect(await screen.findByText(/You don't have access to this page/)).toBeInTheDocument();
    expect(within(screen.getByRole('navigation', { name: 'Main' })).queryByRole('link', { name: 'Customer Management' })).not.toBeInTheDocument();
  });
});

describe('new customer', () => {
  it('warns about an existing customer with the same email, then creates with a property', async () => {
    let created: Record<string, unknown> | undefined;
    mockApi({
      ...routes(),
      'GET /api/customers/matches': (_b, url) => jsonResponse({ items: url.includes('email=grace%40example.com') ? [MATCH] : [] }),
      'POST /api/customers': (body) => {
        created = body as Record<string, unknown>;
        return jsonResponse(customerDetail(), 201);
      },
    });
    renderApp('/customers');
    fireEvent.click(await screen.findByRole('button', { name: 'New customer' }));
    const dialog = screen.getByRole('dialog', { name: 'New customer' });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Grace Harper' } });
    fireEvent.change(within(dialog).getByLabelText('Email'), { target: { value: 'grace@example.com' } });
    expect(await within(dialog).findByText('This may be an existing customer:')).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'C-1001 Grace Harper' })).toHaveAttribute('href', `/customers/${CUSTOMER_ID}`);

    fireEvent.change(within(dialog).getByLabelText('Street address'), { target: { value: '9 Coral Way' } });
    fireEvent.change(within(dialog).getByLabelText('City'), { target: { value: 'Miami' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create customer' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Grace Harper' })).toBeInTheDocument();
    expect(created).toMatchObject({
      kind: 'individual',
      name: 'Grace Harper',
      email: 'grace@example.com',
      companyName: null,
      ownerUserId: ME,
      property: { addressLine1: '9 Coral Way', city: 'Miami', state: 'FL', maintenancePlan: 'none', maintenanceSince: null },
    });
  });

  it('shows nested address errors next to the field', async () => {
    mockApi({
      ...routes(),
      'POST /api/customers': () => jsonResponse({ error: 'Please review the highlighted fields.', fieldErrors: { 'property.postalCode': 'Enter a 5-digit ZIP code.' } }, 422),
    });
    renderApp('/customers');
    fireEvent.click(await screen.findByRole('button', { name: 'New customer' }));
    const dialog = screen.getByRole('dialog', { name: 'New customer' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create customer' }));
    expect(await within(dialog).findByText('Enter a 5-digit ZIP code.')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('ZIP')).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('customer page', () => {
  it('shows contact actions, properties, leads, duplicates and one combined history', async () => {
    mockApi(routes());
    renderApp(`/customers/${CUSTOMER_ID}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Grace Harper' })).toBeInTheDocument();
    expect(screen.getByText('C-1001')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Call \(561\) 555-0123/ })).toHaveAttribute('href', 'tel:5615550123');
    const properties = screen.getByRole('region', { name: 'Properties (2)' });
    expect(within(properties).getByRole('link', { name: /12 Ocean Ave, Delray Beach, FL 33483/ })).toHaveAttribute('href', expect.stringContaining('google.com/maps/search'));
    expect(within(properties).getByText('Annual maintenance')).toBeInTheDocument();
    expect(within(properties).getByText('Access: Gate code 4321')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Luxury Kitchen Remodeling' })).toHaveAttribute('href', `/leads/${LEAD_ID}`);
    expect(screen.getByRole('link', { name: 'C-1004 G. Harper' })).toBeInTheDocument();

    const history = screen.getByRole('region', { name: 'History' });
    expect(within(history).getByText('Status: Estimate sent → Won')).toBeInTheDocument();
    expect(within(history).getByRole('link', { name: 'Lead: Grace Harper' })).toHaveAttribute('href', `/leads/${LEAD_ID}`);
    expect(within(history).getByText('Lead linked: Grace Harper')).toBeInTheDocument();
    expect(within(history).getByText('Condo: 400 Atlantic Blvd, Unit 9, Boca Raton, FL 33432')).toBeInTheDocument();
    expect(within(history).getByText('Customer created from a lead by Olivia Owner')).toBeInTheDocument();
  });

  it('makes another property the primary one', async () => {
    let patched: unknown;
    mockApi({
      ...routes(),
      [`PATCH /api/customers/${CUSTOMER_ID}/properties/${CONDO_ID}`]: (body) => {
        patched = body;
        return jsonResponse(customerDetail());
      },
    });
    renderApp(`/customers/${CUSTOMER_ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Make primary' }));
    await waitFor(() => expect(patched).toEqual({ isPrimary: true }));
    expect(await screen.findByText('Primary property changed.')).toBeInTheDocument();
  });

  it('is read-only for bookkeepers', async () => {
    mockApi(routes('bookkeeper'));
    renderApp(`/customers/${CUSTOMER_ID}`);
    await screen.findByRole('heading', { level: 1, name: 'Grace Harper' });
    expect(screen.queryByRole('button', { name: 'Add property' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add to timeline' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Archive customer' })).not.toBeInTheDocument();
  });
});

describe('converting a lead', () => {
  it('suggests linking a won lead to the matching customer and their primary property', async () => {
    let converted: unknown;
    mockApi({
      ...routes(),
      'GET /api/customers/matches': () => jsonResponse({ items: [MATCH] }),
      [`POST /api/leads/${LEAD_ID}/convert`]: (body) => {
        converted = body;
        return jsonResponse(leadDetail({ customer: { id: CUSTOMER_ID, number: 1001, name: 'Grace Harper' }, property: { id: HOME_ID, address: '12 Ocean Ave, Delray Beach, FL 33483' } }));
      },
    });
    renderApp(`/leads/${LEAD_ID}`);
    expect(await screen.findByText(/This lead is won/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Convert to customer' }));
    const dialog = screen.getByRole('dialog', { name: 'Convert to customer' });
    expect(await within(dialog).findByRole('radio', { name: /C-1001 Grace Harper/ })).toBeChecked();
    expect(within(dialog).getByRole('radio', { name: /12 Ocean Ave/ })).toBeChecked();
    // A won lead goes into the pipeline as a won opportunity, titled from the lead.
    expect(within(dialog).getByRole('checkbox', { name: 'Add to the sales pipeline' })).toBeChecked();
    expect(within(dialog).getByLabelText('Opportunity title')).toHaveValue('Bathroom Remodeling, Harper');
    expect(within(dialog).getByText(/already won, so it goes in as a won opportunity/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Link to C-1001' }));
    await waitFor(() =>
      expect(converted).toEqual({ customerId: CUSTOMER_ID, propertyId: HOME_ID, opportunity: { title: 'Bathroom Remodeling, Harper', expectedCloseOn: null } }),
    );
    expect(await screen.findByText('Linked to customer C-1001.')).toBeInTheDocument();
    const card = screen.getByRole('region', { name: 'Customer' });
    expect(within(card).getByRole('link', { name: 'C-1001 Grace Harper' })).toHaveAttribute('href', `/customers/${CUSTOMER_ID}`);
    expect(within(card).getByText('12 Ocean Ave, Delray Beach, FL 33483')).toBeInTheDocument();
  });

  it('creates a new customer prefilled from the lead when there is no match', async () => {
    let converted: Record<string, unknown> | undefined;
    mockApi({
      ...routes(),
      [`POST /api/leads/${LEAD_ID}/convert`]: (body) => {
        converted = body as Record<string, unknown>;
        return jsonResponse(leadDetail({ customer: { id: CUSTOMER_ID, number: 1007, name: 'Grace Harper' } }));
      },
    });
    renderApp(`/leads/${LEAD_ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Convert to customer' }));
    const dialog = screen.getByRole('dialog', { name: 'Convert to customer' });
    expect(await within(dialog).findByRole('radio', { name: 'Create a new customer' })).toBeChecked();
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Grace Harper');
    expect(within(dialog).getByLabelText('City')).toHaveValue('Delray Beach');
    fireEvent.change(within(dialog).getByLabelText('Street address'), { target: { value: '7 Swinton Ave' } });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Add to the sales pipeline' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create customer' }));
    await waitFor(() => expect(converted).toBeDefined());
    expect(converted).toMatchObject({
      customer: { kind: 'individual', name: 'Grace Harper', email: 'grace@example.com', companyName: null },
      property: { addressLine1: '7 Swinton Ave', city: 'Delray Beach', state: 'FL' },
    });
    // Unticked: the lead stays out of the pipeline.
    expect(converted).not.toHaveProperty('opportunity');
    expect(await screen.findByText('Linked to customer C-1007.')).toBeInTheDocument();
  });

  it('reads city, state and ZIP out of the lead location where it can', () => {
    expect(propertyFromLocation('Delray Beach, FL 33483')).toEqual({ city: 'Delray Beach', state: 'FL', postalCode: '33483' });
    expect(propertyFromLocation('Naples, fl')).toEqual({ city: 'Naples', state: 'FL', postalCode: '' });
    expect(propertyFromLocation('Boca Raton 33432')).toEqual({ city: 'Boca Raton', postalCode: '33432' });
    expect(propertyFromLocation('33483')).toEqual({ postalCode: '33483' });
    expect(propertyFromLocation('Jupiter')).toEqual({ city: 'Jupiter' });
    expect(propertyFromLocation(null)).toEqual({});
  });

  it('only offers conversion to people who can work leads and customers', async () => {
    mockApi(routes('project_manager'));
    renderApp(`/leads/${LEAD_ID}`);
    await screen.findByRole('heading', { level: 1, name: 'Grace Harper' });
    expect(screen.queryByRole('button', { name: 'Convert to customer' })).not.toBeInTheDocument();
    expect(screen.getByText('Not linked to a customer yet.')).toBeInTheDocument();
  });
});
