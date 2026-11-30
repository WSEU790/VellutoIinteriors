import pino from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  calculateEstimate,
  type CatalogItem,
  type CustomerDetailResponse,
  type EstimateDetailResponse,
  type EstimateListResponse,
  type EstimateSettings,
  type EstimateVersionDetail,
  type LeadDetailResponse,
  type MarketingReport,
  type OpportunityDetailResponse,
  type PipelineStage,
  type Role,
} from '@velluto/shared';
import { createApp } from '../src/app.js';
import { createTestDatabase, TEST_DATABASE_URL, type TestDatabase } from './db.js';
import { dbUp, servicesFor, testConfig } from './helpers.js';

if (!TEST_DATABASE_URL) console.warn('[estimates.integration.test] TEST_DATABASE_URL is not set: skipping estimate integration tests.');

const ORIGIN = 'http://test.local';

describe.skipIf(!TEST_DATABASE_URL)('estimates and proposals (PostgreSQL)', () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  const people: Record<string, { agent: ReturnType<typeof request.agent>; id: string }> = {};
  let stages: PipelineStage[] = [];
  const catalog: Record<string, CatalogItem> = {};

  const browser = () => request.agent(app).set('Origin', ORIGIN).set('Host', 'test.local');
  const as = (key: string) => people[key]!.agent;
  const sourceId = async (key: string) => (await db.sql<{ id: string }>('SELECT id FROM lead_sources WHERE key = $1', [key]))[0]!.id;
  const stage = (name: string) => stages.find((s) => s.name === name)!;
  const today = async () => (await db.sql<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'America/New_York')::date, 'YYYY-MM-DD') AS d`))[0]!.d;

  async function addPerson(key: string, role: Role) {
    const created = await as('owner').post('/api/users').send({ email: `${key}@velluto.test`, fullName: `${key[0]!.toUpperCase()}${key.slice(1)} Person`, role }).expect(201);
    const agent = browser();
    await agent.post('/api/auth/setup/complete').send({ token: created.body.setupLink.token, password: `${key} likes walnut cabinets` }).expect(200);
    people[key] = { agent, id: created.body.user.id };
  }

  /** A customer with a property and an open opportunity, created through a converted lead. */
  async function job(name: string, email: string) {
    const lead = (await as('sales').post('/api/leads/manual').send({ name, email, sourceId: await sourceId('referral'), service: 'Kitchen remodeling' }).expect(201)).body as LeadDetailResponse;
    const converted = (
      await as('sales')
        .post(`/api/leads/${lead.lead.id}/convert`)
        .send({ customer: { name, email }, property: { addressLine1: '12 Ocean Ave', city: 'Delray Beach', postalCode: '33483' }, opportunity: { title: `Kitchen, ${name}` } })
        .expect(200)
    ).body as LeadDetailResponse;
    return { leadId: lead.lead.id, customerId: converted.lead.customer!.id, opportunityId: converted.lead.opportunity!.id, propertyId: converted.lead.property!.id };
  }

  const line = (item: CatalogItem, quantity: string, extra: Record<string, unknown> = {}) => ({
    kind: item.kind,
    catalogItemId: item.id,
    name: item.name,
    description: item.description,
    quantity,
    unit: item.unit,
    unitPriceCents: item.unitPriceCents,
    taxable: item.taxable,
    selected: true,
    ...extra,
  });

  /** A full kitchen proposal: included work, a countertop choice and two optional upgrades. */
  function kitchenDraft(validUntil: string, extra: Record<string, unknown> = {}) {
    return {
      title: 'Kitchen renovation proposal',
      introduction: 'Thank you for inviting Velluto Interiors into your home.',
      terms: 'Sample terms.',
      validUntil,
      taxRateBp: 700,
      discount: { kind: 'percent', value: 500, label: 'Preferred client' },
      sections: [
        {
          kind: 'included',
          title: 'Design and cabinetry',
          description: null,
          lines: [
            line(catalog.design!, '1'),
            line(catalog.install!, '32'),
            { kind: 'custom', catalogItemId: null, name: 'Walnut cabinetry, 14 boxes', description: 'Inset doors, dovetailed drawers', quantity: '1', unit: 'lot', unitPriceCents: 3_850_000, taxable: true, selected: true },
          ],
        },
        {
          kind: 'choice',
          title: 'Countertops',
          description: 'Choose one surface.',
          lines: [line(catalog.quartz!, '48.5', { selected: true }), { ...line(catalog.quartz!, '48.5'), kind: 'material', catalogItemId: null, name: 'Calacatta marble', unitPriceCents: 21_500, selected: false }],
        },
        {
          kind: 'optional',
          title: 'Upgrades',
          description: null,
          lines: [
            { kind: 'custom', catalogItemId: null, name: 'Under-cabinet lighting', description: null, quantity: '1', unit: 'lot', unitPriceCents: 420_000, taxable: true, selected: true },
            { kind: 'custom', catalogItemId: null, name: 'Pantry pull-outs', description: null, quantity: '2', unit: 'each', unitPriceCents: 185_000, taxable: true, selected: false },
          ],
        },
      ],
      payments: [
        { kind: 'deposit', label: 'Deposit', due: 'On acceptance', percentBp: 3000, amountCents: null },
        { kind: 'progress', label: 'Cabinet delivery', due: 'On delivery', percentBp: 4000, amountCents: null },
        { kind: 'final', label: 'Final payment', due: 'On completion', percentBp: null, amountCents: null },
      ],
      ...extra,
    };
  }

  beforeAll(async () => {
    db = await createTestDatabase();
    const config = testConfig();
    const services = servicesFor(db.pool, config);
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
    stages = (await as('owner').get('/api/pipeline/stages').expect(200)).body.items;
  });
  afterAll(() => db?.cleanup());

  describe('catalogue and settings', () => {
    it('lets owners price the catalogue, with every change audited', async () => {
      await as('sales').post('/api/catalog').send({ kind: 'labor', name: 'Sneaky', unit: 'hour', unitPriceCents: 1, taxable: false }).expect(403);
      const add = async (body: Record<string, unknown>) => (await as('owner').post('/api/catalog').send(body).expect(201)).body as CatalogItem;
      catalog.design = await add({ kind: 'service', code: 'DES-01', name: 'Kitchen design and space planning', unit: 'project', unitPriceCents: 450_000, taxable: false, description: '3D renderings, two revisions' });
      catalog.install = await add({ kind: 'labor', code: 'LAB-INST', name: 'Cabinet installation', unit: 'hour', unitPriceCents: 9_500, taxable: false });
      catalog.quartz = await add({ kind: 'material', code: 'MAT-QTZ', name: 'Quartz countertop', unit: 'sq ft', unitPriceCents: 9_000, taxable: true });
      const dupe = await as('owner').post('/api/catalog').send({ kind: 'labor', code: 'lab-inst', name: 'Again', unit: 'hour', unitPriceCents: 1, taxable: false }).expect(422);
      expect(dupe.body.fieldErrors.code).toMatch(/already uses this code/);
      await as('owner').post('/api/catalog').send({ kind: 'labor', name: 'Bad', unit: 'hour', unitPriceCents: -5, taxable: false }).expect(422);

      const raised = (await as('owner').patch(`/api/catalog/${catalog.install.id}`).send({ unitPriceCents: 9_800 }).expect(200)).body as CatalogItem;
      expect(raised.unitPriceCents).toBe(9_800);
      catalog.install = raised;
      const old = await add({ kind: 'material', name: 'Laminate countertop', unit: 'sq ft', unitPriceCents: 2_000, taxable: true });
      await as('owner').patch(`/api/catalog/${old.id}`).send({ active: false }).expect(200);

      const list = async (q: string) => ((await as('books').get(`/api/catalog?${q}`).expect(200)).body.items as CatalogItem[]).map((i) => i.name);
      // Sorted by kind (labor, material, service), then name.
      expect(await list('')).toEqual(['Cabinet installation', 'Quartz countertop', 'Kitchen design and space planning']);
      expect(await list('includeInactive=true')).toContain('Laminate countertop');
      expect(await list('q=quartz')).toEqual(['Quartz countertop']);
      expect(await list('kind=labor')).toEqual(['Cabinet installation']);

      const audit = await db.sql<{ action: string; details: { changes?: Record<string, unknown> } }>("SELECT action, details FROM audit_events WHERE action LIKE 'catalog.%' ORDER BY id");
      expect(audit.map((a) => a.action)).toEqual(['catalog.item_created', 'catalog.item_created', 'catalog.item_created', 'catalog.item_updated', 'catalog.item_created', 'catalog.item_updated']);
      expect(audit[3]!.details.changes).toEqual({ unitPriceCents: { from: 9_500, to: 9_800 } });
    });

    it('keeps proposal settings for owners, starting without invented contact details', async () => {
      const settings = (await as('books').get('/api/estimates/settings').expect(200)).body as EstimateSettings;
      expect(settings).toMatchObject({ businessName: 'Velluto Interiors LLC', phone: null, email: null, defaultTaxRateBp: 0, defaultValidDays: 30 });
      expect(settings.defaultTerms).toMatch(/^SAMPLE TERMS/);
      await as('sales').put('/api/estimates/settings').send(settings).expect(403);
      const { updatedAt: _u, ...body } = settings;
      const bad = await as('owner').put('/api/estimates/settings').send({ ...body, defaultPaymentSchedule: body.defaultPaymentSchedule.slice(0, 2) }).expect(422);
      expect(bad.body.fieldErrors.defaultPaymentSchedule).toMatch(/final payment/);
      const saved = (await as('owner').put('/api/estimates/settings').send({ ...body, phone: '(561) 555-0100', email: 'Studio@Velluto.example', licenseNumber: 'CGC1234567' }).expect(200)).body as EstimateSettings;
      expect(saved).toMatchObject({ phone: '(561) 555-0100', email: 'studio@velluto.example', licenseNumber: 'CGC1234567' });
      const audit = await db.sql<{ details: { changed: string[] } }>("SELECT details FROM audit_events WHERE action = 'estimates.settings_updated'");
      expect(audit[0]!.details.changed.sort()).toEqual(['email', 'licenseNumber', 'phone']);
    });
  });

  describe('the life of an estimate', () => {
    let j: Awaited<ReturnType<typeof job>>;
    let estimateId: string;
    let v1: EstimateVersionDetail;
    let v2: EstimateVersionDetail;

    it('is created for an opportunity with the business defaults, by the right roles only', async () => {
      j = await job('Maria Santos', 'maria@example.com');
      await browser().get('/api/estimates').expect(401);
      await as('field').get('/api/estimates').expect(403);
      await as('pm').post('/api/estimates').send({ opportunityId: j.opportunityId }).expect(403);
      await as('books').post('/api/estimates').send({ opportunityId: j.opportunityId }).expect(403);

      const created = (await as('sales').post('/api/estimates').send({ opportunityId: j.opportunityId }).expect(201)).body as EstimateDetailResponse;
      estimateId = created.estimate.id;
      expect(created.estimate).toMatchObject({ number: 1001, title: 'Kitchen, Maria Santos', status: 'draft', latestVersion: 1, hasDraft: true, customer: { name: 'Maria Santos' } });
      expect(created.events.map((e) => e.kind)).toEqual(['created']);
      const draft = (await as('books').get(`/api/estimates/${estimateId}/versions/1`).expect(200)).body as EstimateVersionDetail;
      expect(draft).toMatchObject({ status: 'draft', property: { id: j.propertyId }, content: { taxRateBp: 0, terms: expect.stringMatching(/^SAMPLE TERMS/) } });
      expect(draft.content.payments.map((p) => p.kind)).toEqual(['deposit', 'progress', 'final']);
      expect(draft.content.sections).toEqual([expect.objectContaining({ kind: 'included', title: 'Scope of work', lines: [] })]);
      const t = await today();
      const in30 = (await db.sql<{ d: string }>(`SELECT to_char($1::date + 30, 'YYYY-MM-DD') AS d`, [t]))[0]!.d;
      expect(draft.content.validUntil).toBe(in30);
    });

    it('saves the draft and calculates exactly', async () => {
      const bad = await as('sales').put(`/api/estimates/${estimateId}/draft`).send(kitchenDraft('2030-01-31', { taxRateBp: 9000 })).expect(422);
      expect(bad.body.fieldErrors.taxRateBp).toMatch(/between 0% and 25%/);
      const badQty = kitchenDraft('2030-01-31');
      (badQty.sections[0]!.lines[0] as { quantity: string }).quantity = '1.2345';
      await as('sales').put(`/api/estimates/${estimateId}/draft`).send(badQty).expect(422);
      const other = (await as('sales').post('/api/customers').send({ name: 'Other', phone: '954-555-0100', property: { addressLine1: '1 Elsewhere', city: 'Miami' } }).expect(201)).body as CustomerDetailResponse;
      await as('sales').put(`/api/estimates/${estimateId}/draft`).send(kitchenDraft('2030-01-31', { propertyId: other.properties[0]!.id })).expect(422);

      const saved = (await as('sales').put(`/api/estimates/${estimateId}/draft`).send(kitchenDraft('2030-01-31', { propertyId: j.propertyId })).expect(200)).body as EstimateVersionDetail;
      // Design 4,500 + install 32 × 98 = 3,136 + cabinetry 38,500 + quartz 48.5 × 90 = 4,365 + lighting 4,200 = 54,701.00
      // 5% discount = 2,735.05. Taxable: cabinetry 38,500 + quartz 4,365 + lighting 4,200 = 47,065.00,
      // less its share of the discount (2,735.05 × 47,065 / 54,701 = 2,353.25) = 44,711.75; 7% = 3,129.82.
      expect(saved.totals).toMatchObject({ subtotalCents: 5_470_100, discountCents: 273_505, taxableCents: 4_706_500, taxCents: 312_982, totalCents: 5_509_577 });
      expect(saved.totals.payments.map((p) => p.amountCents)).toEqual([1_652_873, 2_203_831, 1_652_873]);
      expect(saved.totals.payments.reduce((n, p) => n + p.amountCents, 0)).toBe(saved.totals.totalCents);
      // Saved lines carry ids; the server's totals are the shared calculation's.
      expect(calculateEstimate(saved.content)).toEqual(saved.totals);
      expect(saved.content.sections[1]!.lines[0]!.quantity).toBe('48.5');
    });

    it('will not issue until the proposal is complete', async () => {
      const past = kitchenDraft('2020-01-01', { propertyId: j.propertyId });
      await as('sales').put(`/api/estimates/${estimateId}/draft`).send(past).expect(200);
      const refused = await as('sales').post(`/api/estimates/${estimateId}/issue`).send({}).expect(422);
      expect(refused.body.error).toBe('The "valid until" date has passed.');
      await as('sales').put(`/api/estimates/${estimateId}/draft`).send(kitchenDraft('2030-01-31', { propertyId: j.propertyId })).expect(200);
    });

    it('issues: freezes the version with a snapshot and moves the opportunity on', async () => {
      await as('pm').post(`/api/estimates/${estimateId}/issue`).send({}).expect(403);
      v1 = (await as('sales').post(`/api/estimates/${estimateId}/issue`).send({ moveToStageId: stage('Estimate sent').id }).expect(200)).body as EstimateVersionDetail;
      expect(v1).toMatchObject({ status: 'issued', issuedBy: { id: people.sales!.id }, totals: { totalCents: 5_509_577 } });
      expect(v1.snapshot).toMatchObject({
        client: { name: 'Maria Santos', email: 'maria@example.com', number: expect.any(Number) },
        property: { address: '12 Ocean Ave, Delray Beach, FL 33483' },
        business: { businessName: 'Velluto Interiors LLC', phone: '(561) 555-0100', licenseNumber: 'CGC1234567' },
        preparedBy: 'Sales Person',
      });
      const frozen = await db.sql<{ total_cents: string }>('SELECT total_cents FROM estimate_versions WHERE id = $1', [v1.id]);
      expect(Number(frozen[0]!.total_cents)).toBe(5_509_577);

      const opp = (await as('sales').get(`/api/opportunities/${j.opportunityId}`).expect(200)).body as OpportunityDetailResponse;
      expect(opp.opportunity).toMatchObject({ valueCents: 5_509_577, stage: { name: 'Estimate sent' } });
      expect(opp.activities[0]).toMatchObject({ kind: 'estimate_issued', details: { number: 1001, version: 1, totalCents: 5_509_577 } });
      expect(opp.estimates).toEqual([expect.objectContaining({ id: estimateId, number: 1001, status: 'issued', latestVersion: 1, totalCents: 5_509_577 })]);

      // Nothing issued can be changed: not through the API, not with SQL.
      const edit = await as('sales').put(`/api/estimates/${estimateId}/draft`).send(kitchenDraft('2030-01-31')).expect(409);
      expect(edit.body.error).toMatch(/Revise the estimate to make changes/);
      await expect(db.sql('UPDATE estimate_items SET unit_price_cents = 1 WHERE version_id = $1', [v1.id])).rejects.toThrow(/cannot be changed/);
      await expect(db.sql('UPDATE estimate_versions SET total_cents = 1 WHERE id = $1', [v1.id])).rejects.toThrow(/was issued and cannot be changed/);
      await expect(db.sql('DELETE FROM estimate_versions WHERE id = $1', [v1.id])).rejects.toThrow(/cannot be deleted/);
    });

    it('revises into a new version, keeping the issued one, and supersedes it when the revision is issued', async () => {
      v2 = (await as('sales').post(`/api/estimates/${estimateId}/revise`).send({}).expect(201)).body as EstimateVersionDetail;
      expect(v2).toMatchObject({ version: 2, status: 'draft' });
      expect(v2.content.sections.flatMap((s) => s.lines.map((l) => l.name))).toEqual(v1.content.sections.flatMap((s) => s.lines.map((l) => l.name)));
      expect(v2.content.sections[0]!.lines[0]!.key).not.toBe(v1.content.sections[0]!.lines[0]!.key);
      await as('sales').post(`/api/estimates/${estimateId}/revise`).send({}).expect(409);

      // The customer asked for 40 hours of installation.
      const draft = kitchenDraft('2030-02-28', { propertyId: j.propertyId });
      (draft.sections[0]!.lines[1] as { quantity: string }).quantity = '40';
      await as('sales').put(`/api/estimates/${estimateId}/draft`).send(draft).expect(200);
      v2 = (await as('sales').post(`/api/estimates/${estimateId}/issue`).send({}).expect(200)).body as EstimateVersionDetail;
      expect(v2.totals.totalCents).toBeGreaterThan(v1.totals.totalCents);
      const old = (await as('sales').get(`/api/estimates/${estimateId}/versions/1`).expect(200)).body as EstimateVersionDetail;
      expect(old).toMatchObject({ status: 'superseded', totals: { totalCents: 5_509_577 } });
      expect(old.supersededAt).toBeTruthy();
      const replaced = await as('sales').post(`/api/estimates/${estimateId}/accept`).send({ version: 1, signerName: 'Maria Santos', method: 'in_person', selectedLineIds: [] }).expect(409);
      expect(replaced.body.error).toMatch(/replaced by version 2/);

      // A revision draft can be discarded; the record says so.
      await as('sales').post(`/api/estimates/${estimateId}/revise`).send({}).expect(201);
      const discarded = (await as('sales').delete(`/api/estimates/${estimateId}/draft`).expect(200)).body as EstimateDetailResponse;
      expect(discarded.versions.map((v) => [v.version, v.status])).toEqual([
        [2, 'issued'],
        [1, 'superseded'],
      ]);
      expect(discarded.events.slice(0, 2).map((e) => e.kind)).toEqual(['draft_discarded', 'revised']);
    });

    it("records acceptance with the customer's choices, freezes the totals and wins the opportunity and lead", async () => {
      const choice = v2.content.sections[1]!;
      const marble = choice.lines[1]!.key;
      const upgrades = v2.content.sections[2]!.lines.map((l) => l.key);
      const bad = await as('sales')
        .post(`/api/estimates/${estimateId}/accept`)
        .send({ version: 2, signerName: 'Maria Santos', method: 'signed_proposal', selectedLineIds: [choice.lines[0]!.key, marble] })
        .expect(422);
      expect(bad.body.fieldErrors.selectedLineIds).toMatch(/exactly one alternative in "Countertops"/);
      await as('books').post(`/api/estimates/${estimateId}/accept`).send({ version: 2, signerName: 'X', method: 'email', selectedLineIds: [marble] }).expect(403);

      const accepted = (
        await as('sales')
          .post(`/api/estimates/${estimateId}/accept`)
          .send({ version: 2, signerName: 'Maria Santos', signerEmail: 'maria@example.com', method: 'signed_proposal', selectedLineIds: [marble, ...upgrades], note: 'Signed at the showroom' })
          .expect(200)
      ).body as EstimateVersionDetail;
      expect(accepted.status).toBe('accepted');
      const expected = calculateEstimate(v2.content, new Set([...v2.content.sections[0]!.lines.map((l) => l.key), marble, ...upgrades]));
      expect(accepted.acceptance).toMatchObject({
        signerName: 'Maria Santos',
        method: 'signed_proposal',
        subtotalCents: expected.subtotalCents,
        taxCents: expected.taxCents,
        totalCents: expected.totalCents,
        acceptedAfterExpiry: false,
        recordedBy: { id: people.sales!.id },
      });
      expect(accepted.acceptance!.payments.reduce((n, p) => n + p.amountCents, 0)).toBe(expected.totalCents);
      expect(accepted.acceptance!.selectedLineKeys).toHaveLength(v2.content.sections[0]!.lines.length + 3);

      // The opportunity is won at the accepted total; its lead follows, so the marketing report counts it.
      const opp = (await as('sales').get(`/api/opportunities/${j.opportunityId}`).expect(200)).body as OpportunityDetailResponse;
      expect(opp.opportunity).toMatchObject({ status: 'won', valueCents: expected.totalCents, outcomeNote: 'Accepted estimate E-1001, version 2.' });
      const lead = (await as('sales').get(`/api/leads/${j.leadId}`).expect(200)).body as LeadDetailResponse;
      expect(lead.lead).toMatchObject({ status: 'won', estimatedValueCents: expected.totalCents });
      const report = (await as('owner').get('/api/marketing/report').expect(200)).body as MarketingReport;
      expect(report.sources.find((s) => s.source.key === 'referral')).toMatchObject({ won: 1, wonValueCents: expected.totalCents });

      // Accepted is final.
      for (const call of [
        as('sales').post(`/api/estimates/${estimateId}/revise`).send({}),
        as('sales').post(`/api/estimates/${estimateId}/void`).send({ reason: 'Oops' }),
        as('sales').post(`/api/estimates/${estimateId}/decline`).send({ version: 2, reason: 'Changed mind' }),
        as('sales').post(`/api/estimates/${estimateId}/accept`).send({ version: 2, signerName: 'Again', method: 'email', selectedLineIds: [marble] }),
      ]) {
        expect((await call.expect(409)).body.error).toMatch(/accepted and is locked/);
      }
      await expect(db.sql('DELETE FROM estimate_acceptances')).rejects.toThrow(/append-only/);
    });

    it('keeps a complete trail, in the estimate, the audit log and the customer history', async () => {
      const detail = (await as('books').get(`/api/estimates/${estimateId}`).expect(200)).body as EstimateDetailResponse;
      expect(detail.estimate).toMatchObject({ status: 'accepted', totalCents: expect.any(Number), opportunity: { status: 'won' } });
      expect(detail.events.map((e) => `${e.kind}:${e.version ?? '-'}`).reverse()).toEqual([
        'created:1',
        // Three saves went through; the ones the validator refused never reached the database.
        'draft_saved:1',
        'draft_saved:1',
        'draft_saved:1',
        'issued:1',
        'revised:2',
        'draft_saved:2',
        'issued:2',
        'revised:3',
        'draft_discarded:3',
        'accepted:2',
      ]);
      expect(detail.events.every((e) => e.actor?.id === people.sales!.id)).toBe(true);
      const ips = await db.sql<{ ip: string | null }>('SELECT ip::text FROM estimate_events WHERE estimate_id = $1', [estimateId]);
      expect(ips.every((r) => r.ip)).toBe(true);
      const audit = await db.sql<{ action: string }>("SELECT action FROM audit_events WHERE action LIKE 'estimate.%' ORDER BY id");
      expect(audit.map((a) => a.action)).toEqual(['estimate.issued', 'estimate.issued', 'estimate.accepted']);
      const customer = (await as('books').get(`/api/customers/${j.customerId}`).expect(200)).body as CustomerDetailResponse;
      expect(customer.history.filter((h) => h.opportunity).map((h) => h.kind)).toEqual(expect.arrayContaining(['estimate_issued', 'estimate_accepted', 'won']));
    });
  });

  describe('proposal PDFs', () => {
    const binary = (res: request.Response, cb: (err: Error | null, body: Buffer) => void) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    };

    it('serves the PDF of any version to readers, and records each one in the trail', async () => {
      const list = (await as('books').get('/api/estimates?q=E-1001&status=all').expect(200)).body as EstimateListResponse;
      const id = list.items[0]!.id;
      await as('field').get(`/api/estimates/${id}/versions/2/pdf`).expect(403);
      const res = await as('books').get(`/api/estimates/${id}/versions/2/pdf?download=1`).buffer(true).parse(binary).expect(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['content-disposition']).toBe('attachment; filename="Velluto-Proposal-E-1001-v2-ACCEPTED.pdf"');
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect((res.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
      const superseded = await as('books').get(`/api/estimates/${id}/versions/1/pdf`).buffer(true).parse(binary).expect(200);
      expect(superseded.headers['content-disposition']).toBe('inline; filename="Velluto-Proposal-E-1001-v1.pdf"');
      await as('books').get(`/api/estimates/${id}/versions/9/pdf`).expect(404);

      const events = ((await as('books').get(`/api/estimates/${id}`).expect(200)).body as EstimateDetailResponse).events;
      expect(events.slice(0, 2).map((e) => [e.kind, e.version, e.actor?.id])).toEqual([
        ['pdf_generated', 1, people.books!.id],
        ['pdf_generated', 2, people.books!.id],
      ]);
      expect(events[1]!.details).toMatchObject({ status: 'accepted', bytes: expect.any(Number) });
    });
  });

  describe('declines, expiry and voids', () => {
    let k: Awaited<ReturnType<typeof job>>;
    const issueSimple = async (id: string, validUntil: string) => {
      const d = kitchenDraft(validUntil);
      d.sections = d.sections.slice(0, 1);
      await as('sales').put(`/api/estimates/${id}/draft`).send(d).expect(200);
      return (await as('sales').post(`/api/estimates/${id}/issue`).send({}).expect(200)).body as EstimateVersionDetail;
    };

    it('records a decline, after which the estimate can be revised', async () => {
      k = await job('Henry Ruiz', 'henry@example.com');
      const id = ((await as('sales').post('/api/estimates').send({ opportunityId: k.opportunityId, title: 'Primary bath' }).expect(201)).body as EstimateDetailResponse).estimate.id;
      await as('sales').post(`/api/estimates/${id}/decline`).send({ version: 1, reason: 'Too early' }).expect(409);
      await issueSimple(id, '2030-01-31');
      const declined = (await as('sales').post(`/api/estimates/${id}/decline`).send({ version: 1, reason: 'Over budget for this year' }).expect(200)).body as EstimateVersionDetail;
      expect(declined).toMatchObject({ status: 'declined', declineReason: 'Over budget for this year' });
      const opp = (await as('sales').get(`/api/opportunities/${k.opportunityId}`).expect(200)).body as OpportunityDetailResponse;
      expect(opp.opportunity.status).toBe('open');
      expect(opp.activities[0]).toMatchObject({ kind: 'estimate_declined', details: { reason: 'Over budget for this year' } });
      expect(((await as('sales').get(`/api/estimates/${id}`).expect(200)).body as EstimateDetailResponse).estimate.status).toBe('declined');
      const revised = (await as('sales').post(`/api/estimates/${id}/revise`).send({}).expect(201)).body as EstimateVersionDetail;
      expect(revised.version).toBe(2);
    });

    it('needs an explicit confirmation to accept after the proposal expired', async () => {
      const id = ((await as('sales').post('/api/estimates').send({ opportunityId: k.opportunityId, title: 'Laundry room' }).expect(201)).body as EstimateDetailResponse).estimate.id;
      const v = await issueSimple(id, await today());
      // Time passes: move the date back (the guard trigger is paused only to simulate this).
      await db.sql('ALTER TABLE estimate_versions DISABLE TRIGGER estimate_versions_guard');
      await db.sql(`UPDATE estimate_versions SET valid_until = valid_until - 10, issued_at = issued_at - interval '20 days' WHERE id = $1`, [v.id]);
      await db.sql('ALTER TABLE estimate_versions ENABLE TRIGGER estimate_versions_guard');

      const list = (await as('sales').get('/api/estimates?status=expired').expect(200)).body as EstimateListResponse;
      expect(list.items.map((e) => e.id)).toEqual([id]);
      const refused = await as('sales').post(`/api/estimates/${id}/accept`).send({ version: 1, signerName: 'Henry Ruiz', method: 'email', selectedLineIds: [] }).expect(409);
      expect(refused.body.error).toMatch(/expired on .* Confirm that the customer accepted it anyway/);
      const accepted = (
        await as('sales').post(`/api/estimates/${id}/accept`).send({ version: 1, signerName: 'Henry Ruiz', method: 'email', selectedLineIds: [], acceptExpired: true }).expect(200)
      ).body as EstimateVersionDetail;
      expect(accepted.acceptance).toMatchObject({ acceptedAfterExpiry: true, totalCents: v.totals.totalCents });
      const events = ((await as('sales').get(`/api/estimates/${id}`).expect(200)).body as EstimateDetailResponse).events;
      expect(events[0]).toMatchObject({ kind: 'accepted', details: { acceptedAfterExpiry: true } });
    });

    it('voids an estimate that was never accepted, keeping it on record', async () => {
      const id = ((await as('sales').post('/api/estimates').send({ opportunityId: k.opportunityId, title: 'Mistake' }).expect(201)).body as EstimateDetailResponse).estimate.id;
      const first = await as('sales').delete(`/api/estimates/${id}/draft`).expect(409);
      expect(first.body.error).toMatch(/Void the estimate instead/);
      await as('sales').post(`/api/estimates/${id}/void`).send({ reason: '' }).expect(422);
      const voided = (await as('sales').post(`/api/estimates/${id}/void`).send({ reason: 'Created for the wrong job' }).expect(200)).body as EstimateDetailResponse;
      expect(voided.estimate).toMatchObject({ status: 'void', voidReason: 'Created for the wrong job' });
      await as('sales').put(`/api/estimates/${id}/draft`).send(kitchenDraft('2030-01-31')).expect(409);
      const active = (await as('books').get('/api/estimates').expect(200)).body as EstimateListResponse;
      expect(active.items.map((e) => e.id)).not.toContain(id);
      const all = (await as('books').get('/api/estimates?status=void').expect(200)).body as EstimateListResponse;
      expect(all.items.map((e) => e.id)).toEqual([id]);
    });

    it('accepts a second estimate on the opportunity only as confirmed additional work, adding up the value', async () => {
      // The laundry room estimate above is accepted and won the opportunity.
      const first = (await as('sales').get(`/api/opportunities/${k.opportunityId}`).expect(200)).body as OpportunityDetailResponse;
      expect(first.opportunity.status).toBe('won');
      const laundry = first.estimates.find((e) => e.status === 'accepted')!;
      expect(first.opportunity.valueCents).toBe(laundry.totalCents);

      const id = ((await as('sales').post('/api/estimates').send({ opportunityId: k.opportunityId, title: 'Wine room' }).expect(201)).body as EstimateDetailResponse).estimate.id;
      const v = await issueSimple(id, '2030-01-31');
      // Issuing on a won opportunity leaves its value alone.
      expect(((await as('sales').get(`/api/opportunities/${k.opportunityId}`).expect(200)).body as OpportunityDetailResponse).opportunity.valueCents).toBe(laundry.totalCents);

      const accept = { version: 1, signerName: 'Henry Ruiz', method: 'email', selectedLineIds: [] };
      const refused = await as('sales').post(`/api/estimates/${id}/accept`).send(accept).expect(409);
      expect(refused.body.error).toMatch(new RegExp(`E-${laundry.number} has already been accepted on this opportunity. If this estimate is additional work, confirm it`));
      expect(refused.body.fieldErrors.additionalWork).toMatch(/change order/);
      expect(((await as('sales').get(`/api/estimates/${id}`).expect(200)).body as EstimateDetailResponse).estimate.status).toBe('issued');

      await as('sales').post(`/api/estimates/${id}/accept`).send({ ...accept, additionalWork: true }).expect(200);
      const after = (await as('sales').get(`/api/opportunities/${k.opportunityId}`).expect(200)).body as OpportunityDetailResponse;
      expect(after.opportunity).toMatchObject({ status: 'won', valueCents: laundry.totalCents + v.totals.totalCents });
      expect(after.activities[0]).toMatchObject({ kind: 'estimate_accepted', details: { additionalWork: true, opportunityValueCents: laundry.totalCents + v.totals.totalCents } });
      const lead = (await as('sales').get(`/api/leads/${k.leadId}`).expect(200)).body as LeadDetailResponse;
      expect(lead.lead).toMatchObject({ status: 'won', estimatedValueCents: laundry.totalCents + v.totals.totalCents });
      const events = ((await as('sales').get(`/api/estimates/${id}`).expect(200)).body as EstimateDetailResponse).events;
      expect(events[0]).toMatchObject({ kind: 'accepted', details: { additionalWork: true } });
    });

    it('refuses estimates for lost opportunities, and finds estimates by number or customer', async () => {
      const lost = await job('Lou Lost', 'lou@example.com');
      await as('sales').patch(`/api/opportunities/${lost.opportunityId}`).send({ status: 'lost', lostReason: 'price' }).expect(200);
      const refused = await as('sales').post('/api/estimates').send({ opportunityId: lost.opportunityId }).expect(409);
      expect(refused.body.error).toMatch(/Reopen it/);
      const byNumber = (await as('books').get('/api/estimates?q=E-1001&status=all').expect(200)).body as EstimateListResponse;
      expect(byNumber.items.map((e) => e.number)).toEqual([1001]);
      const byName = (await as('books').get('/api/estimates?q=henry&status=all').expect(200)).body as EstimateListResponse;
      // Saved drafts renamed the issued ones to the proposal's title.
      expect(byName.items.map((e) => e.title).sort()).toEqual(['Kitchen renovation proposal', 'Kitchen renovation proposal', 'Kitchen renovation proposal', 'Mistake']);
    });
  });
});
