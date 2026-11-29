import pino from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CustomerDetailResponse, CustomerListResponse, CustomerMatchesResponse, LeadDetailResponse, Role } from '@velluto/shared';
import { createApp } from '../src/app.js';
import { createTestDatabase, TEST_DATABASE_URL, type TestDatabase } from './db.js';
import { dbUp, servicesFor, testConfig } from './helpers.js';

if (!TEST_DATABASE_URL) console.warn('[customers.integration.test] TEST_DATABASE_URL is not set: skipping customer integration tests.');

const ORIGIN = 'http://test.local';

const HOME = { label: 'Home', addressLine1: '12 Ocean Ave', city: 'Delray Beach', postalCode: '33483' };
const CONDO = { label: 'Condo', addressLine1: '400 Atlantic Blvd', addressLine2: 'Unit 9', city: 'Boca Raton', state: 'fl', postalCode: '33432' };

describe.skipIf(!TEST_DATABASE_URL)('customers and lead conversion (PostgreSQL)', () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let services: ReturnType<typeof servicesFor>;
  const people: Record<string, { agent: ReturnType<typeof request.agent>; id: string }> = {};

  const browser = () => request.agent(app).set('Origin', ORIGIN).set('Host', 'test.local');
  const as = (key: string) => people[key]!.agent;
  const sourceId = async (key: string) => (await db.sql<{ id: string }>('SELECT id FROM lead_sources WHERE key = $1', [key]))[0]!.id;

  async function addPerson(key: string, role: Role) {
    const created = await as('owner').post('/api/users').send({ email: `${key}@velluto.test`, fullName: `${key[0]!.toUpperCase()}${key.slice(1)} Person`, role }).expect(201);
    const agent = browser();
    await agent.post('/api/auth/setup/complete').send({ token: created.body.setupLink.token, password: `${key} likes walnut cabinets` }).expect(200);
    people[key] = { agent, id: created.body.user.id };
  }

  async function newLead(fields: Record<string, unknown>) {
    const res = await as('sales').post('/api/leads/manual').send({ sourceId: await sourceId('referral'), ...fields }).expect(201);
    return (res.body as LeadDetailResponse).lead;
  }

  beforeAll(async () => {
    db = await createTestDatabase();
    const config = testConfig();
    services = servicesFor(db.pool, config);
    app = createApp({
      config,
      logger: pino({ level: 'silent' }),
      probeDatabase: dbUp,
      notifiers: [],
      ...services,
      authRateLimits: { login: 1000, setup: 1000, password: 1000 },
      version: 'test',
    });
    const { setupLink, user } = await services.identity.createOwnerFromCli('owner@velluto.test', 'Olivia Owner');
    const owner = browser();
    await owner.post('/api/auth/setup/complete').send({ token: setupLink.token, password: 'owner likes walnut cabinets' }).expect(200);
    people.owner = { agent: owner, id: user.id };
    await addPerson('sales', 'sales');
    await addPerson('pm', 'project_manager');
    await addPerson('field', 'field');
    await addPerson('books', 'bookkeeper');
  });
  afterAll(() => db?.cleanup());

  describe('access', () => {
    it('requires a session and the customer permissions', async () => {
      await browser().get('/api/customers').expect(401);
      await as('field').get('/api/customers').expect(403);
      await as('books').get('/api/customers').expect(200);
      await as('books').post('/api/customers').send({ name: 'Bea Books', email: 'bea@example.com' }).expect(403);
      // A cross-site form post is refused before anything else.
      await request(app).post('/api/customers').set('Origin', 'https://evil.example').send({ name: 'X', email: 'x@example.com' }).expect(403);
    });
  });

  describe('creating and editing', () => {
    let customerId: string;
    let homeId: string;

    it('validates contact details, business names and addresses', async () => {
      const noContact = await as('sales').post('/api/customers').send({ name: 'Nora Nocontact' }).expect(422);
      expect(noContact.body.fieldErrors.email).toMatch(/email address or a phone/);
      const business = await as('sales').post('/api/customers').send({ kind: 'business', name: 'Pat Manager', phone: '561-555-0100' }).expect(422);
      expect(business.body.fieldErrors.companyName).toMatch(/business name/);
      const zip = await as('sales').post('/api/customers').send({ name: 'Zed Zip', phone: '561-555-0101', property: { ...HOME, postalCode: '334' } }).expect(422);
      expect(zip.body.fieldErrors['property.postalCode']).toMatch(/ZIP/);
      const extra = await as('sales').post('/api/customers').send({ name: 'Extra Field', phone: '561-555-0102', number: 1 }).expect(422);
      expect(extra.body.error).toBeTruthy();
    });

    it('creates a customer with a first property and a note, numbered from C-1001', async () => {
      const res = await as('sales')
        .post('/api/customers')
        .send({ name: 'Grace Harper', email: 'Grace@Example.com', phone: '(561) 555-0123', preferredContact: 'text', property: HOME, note: 'Met at the showroom' })
        .expect(201);
      const body = res.body as CustomerDetailResponse;
      customerId = body.customer.id;
      homeId = body.properties[0]!.id;
      expect(body.customer).toMatchObject({
        number: 1001,
        name: 'Grace Harper',
        email: 'grace@example.com',
        kind: 'individual',
        status: 'active',
        owner: { id: people.sales!.id },
        createdBy: { id: people.sales!.id },
        primaryAddress: '12 Ocean Ave, Delray Beach, FL 33483',
        propertyCount: 1,
        openLeadCount: 0,
        onMaintenancePlan: false,
      });
      expect(body.properties[0]).toMatchObject({ isPrimary: true, state: 'FL', maintenancePlan: 'none', archived: false });
      expect(body.history.map((h) => h.kind).sort()).toEqual(['created', 'note', 'property_added']);
      expect(body.history.every((h) => h.lead === null)).toBe(true);
    });

    it('records changes on the timeline and keeps a way to reach the customer', async () => {
      const res = await as('pm').patch(`/api/customers/${customerId}`).send({ name: 'Grace Harper-Lee', secondaryPhone: '561 555 0999' }).expect(200);
      const body = res.body as CustomerDetailResponse;
      expect(body.customer).toMatchObject({ name: 'Grace Harper-Lee', secondaryPhone: '561 555 0999' });
      const updated = body.history.find((h) => h.kind === 'updated')!;
      expect(updated.author).toMatchObject({ id: people.pm!.id });
      expect(updated.details.changes).toMatchObject({ name: { from: 'Grace Harper', to: 'Grace Harper-Lee' } });

      const bare = await as('pm').patch(`/api/customers/${customerId}`).send({ email: '', phone: '' }).expect(422);
      expect(bare.body.fieldErrors.email).toMatch(/Keep an email/);
      const toBusiness = await as('pm').patch(`/api/customers/${customerId}`).send({ kind: 'business' }).expect(422);
      expect(toBusiness.body.fieldErrors.companyName).toBeTruthy();

      // Saving the same values again records nothing.
      const before = body.history.length;
      const same = (await as('pm').patch(`/api/customers/${customerId}`).send({ name: 'Grace Harper-Lee' }).expect(200)).body as CustomerDetailResponse;
      expect(same.history).toHaveLength(before);
    });

    it('only lets people who work with customers own them', async () => {
      const bad = await as('owner').patch(`/api/customers/${customerId}`).send({ ownerUserId: people.field!.id }).expect(422);
      expect(bad.body.fieldErrors.ownerUserId).toBeTruthy();
      const owners = (await as('books').get('/api/customers/owners').expect(200)).body.items as { id: string; role: string }[];
      expect(owners.map((o) => o.role).sort()).toEqual(['owner', 'project_manager', 'sales']);
      const ok = (await as('owner').patch(`/api/customers/${customerId}`).send({ ownerUserId: people.pm!.id }).expect(200)).body as CustomerDetailResponse;
      expect(ok.customer.owner).toMatchObject({ id: people.pm!.id, fullName: 'Pm Person' });
      expect(ok.history.find((h) => h.kind === 'updated' && 'owner' in (h.details.changes as object))?.details.changes).toMatchObject({
        owner: { from: 'Sales Person', to: 'Pm Person' },
      });
    });

    it('keeps one primary property and hands it on when the primary is archived', async () => {
      const added = (await as('sales').post(`/api/customers/${customerId}/properties`).send({ ...CONDO, isPrimary: true, maintenancePlan: 'quarterly', maintenanceSince: '2026-01-15' }).expect(201))
        .body as CustomerDetailResponse;
      const condo = added.properties.find((p) => p.label === 'Condo')!;
      expect(condo).toMatchObject({ isPrimary: true, state: 'FL', addressLine2: 'Unit 9', maintenancePlan: 'quarterly', maintenanceSince: '2026-01-15' });
      expect(added.properties.find((p) => p.id === homeId)!.isPrimary).toBe(false);
      expect(added.customer).toMatchObject({ propertyCount: 2, onMaintenancePlan: true, primaryAddress: '400 Atlantic Blvd, Unit 9, Boca Raton, FL 33432' });

      const archived = (await as('sales').patch(`/api/customers/${customerId}/properties/${condo.id}`).send({ archived: true }).expect(200)).body as CustomerDetailResponse;
      expect(archived.properties.find((p) => p.id === condo.id)).toMatchObject({ archived: true, isPrimary: false });
      expect(archived.properties.find((p) => p.id === homeId)!.isPrimary).toBe(true);
      expect(archived.customer).toMatchObject({ propertyCount: 1, onMaintenancePlan: false });
      const entry = archived.history.find((h) => h.kind === 'property_updated')!;
      expect(entry.details).toMatchObject({ propertyId: condo.id, changes: { archived: { from: false, to: true } } });

      await as('sales').patch(`/api/customers/${customerId}/properties/${condo.id}`).send({ isPrimary: true }).expect(422);
      const plan = (await as('sales').patch(`/api/customers/${customerId}/properties/${homeId}`).send({ maintenancePlan: 'annual', accessNotes: 'Gate code 4321' }).expect(200))
        .body as CustomerDetailResponse;
      expect(plan.properties.find((p) => p.id === homeId)).toMatchObject({ maintenancePlan: 'annual', accessNotes: 'Gate code 4321' });

      // A property can only be changed through its own customer.
      const other = (await as('sales').post('/api/customers').send({ name: 'Otto Other', phone: '954-555-0177' }).expect(201)).body as CustomerDetailResponse;
      await as('sales').patch(`/api/customers/${other.customer.id}/properties/${homeId}`).send({ label: 'Mine now' }).expect(404);
      await as('sales').patch(`/api/customers/${customerId}/properties/not-a-uuid`).send({ label: 'x' }).expect(404);
    });

    it('logs calls and notes, but not in the future', async () => {
      const res = (await as('sales').post(`/api/customers/${customerId}/activities`).send({ kind: 'call', body: 'Asked about a pantry' }).expect(201)).body as CustomerDetailResponse;
      expect(res.history[0]).toMatchObject({ kind: 'call', body: 'Asked about a pantry', author: { id: people.sales!.id }, lead: null });
      const future = new Date(Date.now() + 86_400_000).toISOString();
      await as('sales').post(`/api/customers/${customerId}/activities`).send({ kind: 'note', body: 'Later', occurredAt: future }).expect(422);
      await as('sales').post(`/api/customers/${customerId}/activities`).send({ kind: 'lead_linked', body: 'Sneaky' }).expect(422);
    });

    it('keeps the customer timeline append-only', async () => {
      await expect(db.sql("UPDATE customer_activities SET body = 'edited'")).rejects.toThrow(/append-only|not allowed|cannot/i);
    });

    it('searches by name, phone, address and number, and filters by plan and status', async () => {
      const list = async (query: string) => ((await as('books').get(`/api/customers?${query}`).expect(200)).body as CustomerListResponse).items.map((c) => c.name);
      expect(await list('q=harper')).toEqual(['Grace Harper-Lee']);
      expect(await list('q=5550123')).toEqual(['Grace Harper-Lee']);
      expect(await list('q=delray')).toEqual(['Grace Harper-Lee']);
      expect(await list('q=C-1001')).toEqual(['Grace Harper-Lee']);
      expect(await list('q=100%25')).toEqual([]);
      expect(await list('plan=any')).toEqual(['Grace Harper-Lee']);
      expect(await list('plan=quarterly')).toEqual([]);
      expect(await list('plan=annual')).toEqual(['Grace Harper-Lee']);

      await as('sales').patch(`/api/customers/${customerId}`).send({ status: 'archived' }).expect(200);
      expect(await list('q=harper')).toEqual([]);
      expect(await list('q=harper&status=archived')).toEqual(['Grace Harper-Lee']);
      expect(await list('q=harper&status=all')).toEqual(['Grace Harper-Lee']);
      await as('sales').patch(`/api/customers/${customerId}`).send({ status: 'active' }).expect(200);

      const paged = (await as('books').get('/api/customers?limit=1&sort=recent').expect(200)).body as CustomerListResponse;
      expect(paged.items).toHaveLength(1);
      expect(paged.total).toBeGreaterThanOrEqual(2);
      await as('books').get('/api/customers?limit=0').expect(422);
    });

    it('finds existing customers by email or phone, whatever the formatting', async () => {
      const match = async (query: string) => ((await as('books').get(`/api/customers/matches?${query}`).expect(200)).body as CustomerMatchesResponse).items;
      const byEmail = await match('email=GRACE@example.com');
      expect(byEmail).toHaveLength(1);
      expect(byEmail[0]).toMatchObject({ number: 1001, matchedOn: ['email'] });
      expect(byEmail[0]!.properties).toEqual([expect.objectContaining({ id: homeId, isPrimary: true, address: '12 Ocean Ave, Delray Beach, FL 33483' })]);
      expect(await match('phone=%2B1%20561.555.0123')).toEqual([expect.objectContaining({ id: customerId, matchedOn: ['phone'] })]);
      expect(await match('email=grace@example.com&phone=5615550123')).toEqual([expect.objectContaining({ matchedOn: ['email', 'phone'] })]);
      expect(await match(`email=grace@example.com&exclude=${customerId}`)).toEqual([]);
      expect(await match('phone=0123')).toEqual([]);
      expect(await match('')).toEqual([]);
    });

    it('flags possible duplicates on the customer page', async () => {
      const dup = (await as('sales').post('/api/customers').send({ name: 'G. Harper', phone: '+1 561-555-0123' }).expect(201)).body as CustomerDetailResponse;
      expect(dup.possibleDuplicates).toEqual([expect.objectContaining({ id: customerId, number: 1001, matchedOn: ['phone'] })]);
      const original = (await as('sales').get(`/api/customers/${customerId}`).expect(200)).body as CustomerDetailResponse;
      expect(original.possibleDuplicates.map((d) => d.id)).toEqual([dup.customer.id]);
      await as('sales').get('/api/customers/00000000-0000-4000-8000-000000000000').expect(404);
    });
  });

  describe('converting leads', () => {
    it('creates a customer and property from a lead, defaulting to its source and owner', async () => {
      const lead = await newLead({ name: 'Henry Ruiz', email: 'henry@example.com', phone: '305-555-0144', location: 'Coral Gables', service: 'Kitchen remodeling' });
      expect(lead.customer).toBeNull();

      // Project managers can create customers but cannot work leads.
      await as('pm').post(`/api/leads/${lead.id}/convert`).send({ customer: { name: 'Henry Ruiz', email: 'henry@example.com' } }).expect(403);
      await as('sales').post(`/api/leads/${lead.id}/convert`).send({}).expect(422);

      const res = await as('sales')
        .post(`/api/leads/${lead.id}/convert`)
        .send({
          customer: { name: 'Henry Ruiz', email: 'henry@example.com', phone: '305-555-0144' },
          property: { addressLine1: '88 Alhambra Cir', city: 'Coral Gables', postalCode: '33134' },
        })
        .expect(200);
      const converted = res.body as LeadDetailResponse;
      expect(converted.lead.customer).toMatchObject({ name: 'Henry Ruiz' });
      expect(converted.lead.property).toMatchObject({ address: '88 Alhambra Cir, Coral Gables, FL 33134' });
      const entry = converted.activities.find((a) => a.kind === 'converted')!;
      expect(entry.details).toMatchObject({ customerNumber: converted.lead.customer!.number, newCustomer: true });

      const customer = (await as('sales').get(`/api/customers/${converted.lead.customer!.id}`).expect(200)).body as CustomerDetailResponse;
      expect(customer.customer).toMatchObject({ source: { key: 'referral' }, owner: { id: people.sales!.id }, openLeadCount: 1 });
      expect(customer.leads).toEqual([expect.objectContaining({ id: lead.id, status: 'new', service: 'Kitchen remodeling' })]);
      expect(customer.properties[0]).toMatchObject({ isPrimary: true });
      // One history: the customer's own entries and the lead's, labelled with the lead.
      const kinds = customer.history.map((h) => `${h.lead ? 'lead' : 'customer'}:${h.kind}`);
      expect(kinds).toEqual(expect.arrayContaining(['customer:created', 'customer:property_added', 'customer:lead_linked', 'lead:created', 'lead:converted']));
      expect(customer.history.find((h) => h.kind === 'converted')!.lead).toEqual({ id: lead.id, name: 'Henry Ruiz' });
      expect(customer.history.find((h) => h.kind === 'created' && !h.lead)!.details).toMatchObject({ via: 'lead', leadId: lead.id });

      const again = await as('sales').post(`/api/leads/${lead.id}/convert`).send({ customerId: customer.customer.id }).expect(409);
      expect(again.body.error).toMatch(/already linked to customer C-\d+/);
    });

    it('links a returning client to their existing customer and property', async () => {
      const first = await newLead({ name: 'Ivy Chen', email: 'ivy@example.com', service: 'Custom closets' });
      const created = (
        await as('sales')
          .post(`/api/leads/${first.id}/convert`)
          .send({ customer: { name: 'Ivy Chen', email: 'ivy@example.com' }, property: { addressLine1: '5 Palm Way', city: 'Jupiter' } })
          .expect(200)
      ).body as LeadDetailResponse;
      const customerId = created.lead.customer!.id;
      const propertyId = created.lead.property!.id;
      await as('sales').patch(`/api/leads/${first.id}`).send({ status: 'won' }).expect(200);

      const second = await newLead({ name: 'Ivy Chen', email: 'IVY@example.com', service: 'Bathroom remodeling' });
      const matches = ((await as('sales').get(`/api/customers/matches?email=${encodeURIComponent(second.email!)}`).expect(200)).body as CustomerMatchesResponse).items;
      expect(matches.map((m) => m.id)).toEqual([customerId]);

      // Both a chosen and a new customer, or a property from another customer, are refused.
      await as('sales').post(`/api/leads/${second.id}/convert`).send({ customerId, customer: { name: 'Ivy', email: 'ivy@example.com' } }).expect(422);
      const otherCustomer = (await as('sales').get('/api/customers?q=delray').expect(200)).body as CustomerListResponse;
      const otherDetail = (await as('sales').get(`/api/customers/${otherCustomer.items[0]!.id}`).expect(200)).body as CustomerDetailResponse;
      const wrong = await as('sales').post(`/api/leads/${second.id}/convert`).send({ customerId, propertyId: otherDetail.properties[0]!.id }).expect(422);
      expect(wrong.body.fieldErrors.propertyId).toBeTruthy();

      const linked = (await as('sales').post(`/api/leads/${second.id}/convert`).send({ customerId, propertyId }).expect(200)).body as LeadDetailResponse;
      expect(linked.lead.customer!.id).toBe(customerId);
      expect(linked.lead.property!.id).toBe(propertyId);
      expect(linked.activities.find((a) => a.kind === 'converted')!.details).toMatchObject({ newCustomer: false, propertyId });

      const customer = (await as('sales').get(`/api/customers/${customerId}`).expect(200)).body as CustomerDetailResponse;
      expect(customer.leads.map((l) => [l.service, l.status])).toEqual([
        ['Bathroom remodeling', 'new'],
        ['Custom closets', 'won'],
      ]);
      expect(customer.customer.openLeadCount).toBe(1);
      expect(customer.properties).toHaveLength(1);
      expect(customer.history.filter((h) => h.kind === 'lead_linked')).toHaveLength(2);
      // The lead's later status change shows up in the combined history.
      expect(customer.history.some((h) => h.kind === 'status_changed' && h.lead?.id === first.id)).toBe(true);
    });

    it('will not link a lead to an archived customer', async () => {
      const c = (await as('sales').post('/api/customers').send({ name: 'Arch Ived', email: 'arch@example.com' }).expect(201)).body as CustomerDetailResponse;
      await as('sales').patch(`/api/customers/${c.customer.id}`).send({ status: 'archived' }).expect(200);
      const lead = await newLead({ name: 'Arch Ived', email: 'arch@example.com' });
      const res = await as('sales').post(`/api/leads/${lead.id}/convert`).send({ customerId: c.customer.id }).expect(422);
      expect(res.body.fieldErrors.customerId).toMatch(/archived/);
      await as('sales').post('/api/leads/00000000-0000-4000-8000-000000000000/convert').send({ customerId: c.customer.id }).expect(404);
    });

    it('rolls back everything when part of a conversion fails', async () => {
      const lead = await newLead({ name: 'Rollback Rita', phone: '772-555-0161' });
      const before = (await db.sql<{ n: number }>('SELECT count(*)::int AS n FROM customers'))[0]!.n;
      // The new customer is written before the (someone else's) property is checked and refused.
      const someoneElses = (await db.sql<{ id: string }>('SELECT id FROM properties LIMIT 1'))[0]!.id;
      const res = await as('sales')
        .post(`/api/leads/${lead.id}/convert`)
        .send({ customer: { name: 'Rollback Rita', phone: '772-555-0161' }, propertyId: someoneElses })
        .expect(422);
      expect(res.body.fieldErrors.propertyId).toBeTruthy();
      expect((await db.sql<{ n: number }>('SELECT count(*)::int AS n FROM customers'))[0]!.n).toBe(before);
      const detail = (await as('sales').get(`/api/leads/${lead.id}`).expect(200)).body as LeadDetailResponse;
      expect(detail.lead.customer).toBeNull();
    });
  });
});
