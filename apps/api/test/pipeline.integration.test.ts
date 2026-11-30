import pino from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  CustomerDetailResponse,
  LeadDetailResponse,
  MarketingReport,
  OpportunityDetailResponse,
  OpportunityListResponse,
  PipelineBoard,
  PipelineResults,
  PipelineStage,
  PipelineSummary,
  Role,
} from '@velluto/shared';
import { createApp } from '../src/app.js';
import { createTestDatabase, TEST_DATABASE_URL, type TestDatabase } from './db.js';
import { dbUp, servicesFor, testConfig } from './helpers.js';

if (!TEST_DATABASE_URL) console.warn('[pipeline.integration.test] TEST_DATABASE_URL is not set: skipping pipeline integration tests.');

const ORIGIN = 'http://test.local';

describe.skipIf(!TEST_DATABASE_URL)('sales pipeline (PostgreSQL)', () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  const people: Record<string, { agent: ReturnType<typeof request.agent>; id: string }> = {};
  let stages: PipelineStage[] = [];

  const browser = () => request.agent(app).set('Origin', ORIGIN).set('Host', 'test.local');
  const as = (key: string) => people[key]!.agent;
  const sourceId = async (key: string) => (await db.sql<{ id: string }>('SELECT id FROM lead_sources WHERE key = $1', [key]))[0]!.id;
  const stage = (name: string) => stages.find((s) => s.name === name)!;
  const loadStages = async () => (stages = (await as('owner').get('/api/pipeline/stages').expect(200)).body.items);

  async function addPerson(key: string, role: Role) {
    const created = await as('owner').post('/api/users').send({ email: `${key}@velluto.test`, fullName: `${key[0]!.toUpperCase()}${key.slice(1)} Person`, role }).expect(201);
    const agent = browser();
    await agent.post('/api/auth/setup/complete').send({ token: created.body.setupLink.token, password: `${key} likes walnut cabinets` }).expect(200);
    people[key] = { agent, id: created.body.user.id };
  }

  async function newCustomer(name: string, extra: Record<string, unknown> = {}) {
    const res = await as('sales').post('/api/customers').send({ name, phone: `561-555-${String(Math.floor(Math.random() * 9000) + 1000)}`, ...extra }).expect(201);
    return res.body as CustomerDetailResponse;
  }

  async function newLead(fields: Record<string, unknown>) {
    const res = await as('sales').post('/api/leads/manual').send({ sourceId: await sourceId('referral'), ...fields }).expect(201);
    return (res.body as LeadDetailResponse).lead;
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
    await loadStages();
  });
  afterAll(() => db?.cleanup());

  describe('access', () => {
    it('lets the right roles read, work and configure the pipeline', async () => {
      await browser().get('/api/opportunities/board').expect(401);
      await as('field').get('/api/opportunities/board').expect(403);
      await as('books').get('/api/opportunities/board').expect(200);
      await as('pm').get('/api/opportunities/summary').expect(200);
      const customer = await newCustomer('Access Check');
      await as('pm').post('/api/opportunities').send({ customerId: customer.customer.id, title: 'Kitchen' }).expect(403);
      await as('books').post('/api/opportunities').send({ customerId: customer.customer.id, title: 'Kitchen' }).expect(403);
      await as('sales').post('/api/pipeline/stages').send({ name: 'Sneaky', probability: 50 }).expect(403);
      await as('books').get('/api/pipeline/stages').expect(200);
    });
  });

  describe('stages', () => {
    it('starts with five stages in order, with probabilities', () => {
      expect(stages.map((s) => [s.name, s.probability, s.active])).toEqual([
        ['Qualified', 10, true],
        ['Consultation', 25, true],
        ['Design & measure', 40, true],
        ['Estimate sent', 60, true],
        ['Negotiation', 80, true],
      ]);
    });

    it('adds, renames and reorders stages, keeping names unique and recording each change', async () => {
      const added = (await as('owner').post('/api/pipeline/stages').send({ name: 'Contract review', probability: 90 }).expect(201)).body as PipelineStage;
      await loadStages();
      expect(stages.filter((s) => s.active).at(-1)!.name).toBe('Contract review');
      const dupe = await as('owner').post('/api/pipeline/stages').send({ name: ' contract REVIEW', probability: 50 }).expect(422);
      expect(dupe.body.fieldErrors.name).toMatch(/already has this name/);
      await as('owner').post('/api/pipeline/stages').send({ name: 'Bad', probability: 120 }).expect(422);

      const renamed = (await as('owner').patch(`/api/pipeline/stages/${added.id}`).send({ name: 'Contract', probability: 85 }).expect(200)).body as PipelineStage;
      expect(renamed).toMatchObject({ name: 'Contract', probability: 85 });

      const active = stages.filter((s) => s.active).map((s) => s.id);
      await as('owner').put('/api/pipeline/stages/order').send({ stageIds: active.slice(1) }).expect(422);
      const swapped = [active[1]!, active[0]!, ...active.slice(2)];
      const reordered = (await as('owner').put('/api/pipeline/stages/order').send({ stageIds: swapped }).expect(200)).body.items as PipelineStage[];
      expect(reordered.slice(0, 2).map((s) => s.name)).toEqual(['Consultation', 'Qualified']);
      await as('owner').put('/api/pipeline/stages/order').send({ stageIds: active }).expect(200);
      await loadStages();

      const audit = await db.sql<{ action: string }>("SELECT action FROM audit_events WHERE action LIKE 'pipeline.%' ORDER BY id");
      expect(audit.map((a) => a.action)).toEqual(['pipeline.stage_created', 'pipeline.stage_updated', 'pipeline.stages_reordered', 'pipeline.stages_reordered']);
    });
  });

  describe('opportunities for a customer', () => {
    let customer: CustomerDetailResponse;
    let oppId: string;

    it('creates with sensible defaults and checks the property belongs to the customer', async () => {
      customer = await newCustomer('Grace Harper', { sourceId: await sourceId('houzz'), property: { addressLine1: '12 Ocean Ave', city: 'Delray Beach' } });
      const other = await newCustomer('Otto Other', { property: { addressLine1: '1 Elsewhere St', city: 'Miami' } });
      const wrong = await as('sales')
        .post('/api/opportunities')
        .send({ customerId: customer.customer.id, title: 'Pantry', propertyId: other.properties[0]!.id })
        .expect(422);
      expect(wrong.body.fieldErrors.propertyId).toBeTruthy();
      await as('sales').post('/api/opportunities').send({ customerId: customer.customer.id, title: '' }).expect(422);

      const res = await as('sales')
        .post('/api/opportunities')
        .send({ customerId: customer.customer.id, title: 'Pantry and laundry', service: 'Pantry & laundry', propertyId: customer.properties[0]!.id, valueCents: 1_800_000, note: 'Wants it before the holidays' })
        .expect(201);
      const body = res.body as OpportunityDetailResponse;
      oppId = body.opportunity.id;
      expect(body.opportunity).toMatchObject({
        title: 'Pantry and laundry',
        status: 'open',
        stage: { name: 'Qualified', probability: 10 },
        valueCents: 1_800_000,
        owner: { id: people.sales!.id },
        source: { key: 'houzz' },
        customer: { id: customer.customer.id, number: customer.customer.number },
        property: { address: '12 Ocean Ave, Delray Beach, FL' },
        lead: null,
        closedAt: null,
      });
      expect(body.activities.map((a) => a.kind).sort()).toEqual(['created', 'note']);
    });

    it('moves between stages and shows on the board with weighted values', async () => {
      const moved = (await as('sales').patch(`/api/opportunities/${oppId}`).send({ stageId: stage('Estimate sent').id, expectedCloseOn: '2026-12-15' }).expect(200)).body as OpportunityDetailResponse;
      expect(moved.opportunity.stage.name).toBe('Estimate sent');
      expect(moved.activities.find((a) => a.kind === 'stage_changed')!.details).toMatchObject({ from: { name: 'Qualified' }, to: { name: 'Estimate sent' } });
      await as('sales').patch(`/api/opportunities/${oppId}`).send({ stageId: '00000000-0000-4000-8000-000000000000' }).expect(422);

      const board = (await as('books').get('/api/opportunities/board').expect(200)).body as PipelineBoard;
      const column = board.columns.find((c) => c.stage.name === 'Estimate sent')!;
      expect(column).toMatchObject({ count: 1, valueCents: 1_800_000, weightedCents: 1_080_000 });
      expect(column.items[0]).toMatchObject({ id: oppId, customer: { name: 'Grace Harper' } });
      expect(board.columns.map((c) => c.stage.name)).toEqual(['Qualified', 'Consultation', 'Design & measure', 'Estimate sent', 'Negotiation', 'Contract']);
      expect(board.totals).toMatchObject({ count: 1, valueCents: 1_800_000, weightedCents: 1_080_000 });
    });

    it('will not deactivate a stage that still holds open work', async () => {
      const res = await as('owner').patch(`/api/pipeline/stages/${stage('Estimate sent').id}`).send({ active: false }).expect(409);
      expect(res.body.error).toMatch(/Move the 1 open opportunity out of "Estimate sent" first/);
    });

    it('requires a reason to lose, keeps the stage when closed, and reopens', async () => {
      const noReason = await as('sales').patch(`/api/opportunities/${oppId}`).send({ status: 'lost' }).expect(422);
      expect(noReason.body.fieldErrors.lostReason).toBeTruthy();
      const lost = (await as('sales').patch(`/api/opportunities/${oppId}`).send({ status: 'lost', lostReason: 'price', outcomeNote: 'Went with a cheaper quote' }).expect(200))
        .body as OpportunityDetailResponse;
      expect(lost.opportunity).toMatchObject({ status: 'lost', lostReason: 'price', outcomeNote: 'Went with a cheaper quote', stage: { name: 'Estimate sent' } });
      expect(lost.opportunity.closedAt).toBeTruthy();
      expect(lost.activities[0]).toMatchObject({ kind: 'lost', details: { reason: 'price', stage: 'Estimate sent', note: 'Went with a cheaper quote' } });
      await as('sales').patch(`/api/opportunities/${oppId}`).send({ stageId: stage('Negotiation').id }).expect(422);

      const reopened = (await as('sales').patch(`/api/opportunities/${oppId}`).send({ status: 'open', stageId: stage('Negotiation').id }).expect(200)).body as OpportunityDetailResponse;
      expect(reopened.opportunity).toMatchObject({ status: 'open', lostReason: null, closedAt: null, stage: { name: 'Negotiation' } });
      expect(reopened.activities.slice(0, 2).map((a) => a.kind).sort()).toEqual(['reopened', 'stage_changed']);
    });

    it('wins, and lets the final value be corrected afterwards', async () => {
      const won = (await as('sales').patch(`/api/opportunities/${oppId}`).send({ status: 'won', valueCents: 2_000_000 }).expect(200)).body as OpportunityDetailResponse;
      expect(won.opportunity).toMatchObject({ status: 'won', valueCents: 2_000_000, lostReason: null });
      expect(won.activities.find((a) => a.kind === 'won')!.details).toMatchObject({ stage: 'Negotiation', valueCents: 2_000_000, previousValueCents: 1_800_000 });
      // The final value is part of the win, not a separate edit.
      expect(won.activities.filter((a) => a.occurredAt === won.activities[0]!.occurredAt).map((a) => a.kind)).toEqual(['won']);
      const corrected = (await as('sales').patch(`/api/opportunities/${oppId}`).send({ valueCents: 2_150_000 }).expect(200)).body as OpportunityDetailResponse;
      expect(corrected.opportunity.valueCents).toBe(2_150_000);
      await as('sales').patch(`/api/opportunities/${oppId}`).send({ lostReason: 'price' }).expect(422);
    });

    it('logs activities, but not in the future, and keeps the timeline append-only', async () => {
      const logged = (await as('sales').post(`/api/opportunities/${oppId}/activities`).send({ kind: 'meeting', body: 'Signed at the showroom' }).expect(201)).body as OpportunityDetailResponse;
      expect(logged.activities[0]).toMatchObject({ kind: 'meeting', body: 'Signed at the showroom', author: { id: people.sales!.id } });
      await as('sales').post(`/api/opportunities/${oppId}/activities`).send({ kind: 'note', body: 'Later', occurredAt: new Date(Date.now() + 86_400_000).toISOString() }).expect(422);
      await expect(db.sql("UPDATE opportunity_activities SET body = 'edited'")).rejects.toThrow(/append-only/);
    });

    it('shows opportunities on the customer page and in its combined history', async () => {
      const page = (await as('books').get(`/api/customers/${customer.customer.id}`).expect(200)).body as CustomerDetailResponse;
      expect(page.opportunities).toEqual([expect.objectContaining({ id: oppId, title: 'Pantry and laundry', status: 'won', stageName: 'Negotiation', valueCents: 2_150_000 })]);
      const fromOpp = page.history.filter((h) => h.opportunity?.id === oppId);
      expect(fromOpp.map((h) => h.kind)).toEqual(expect.arrayContaining(['created', 'stage_changed', 'lost', 'reopened', 'won', 'meeting']));
      expect(fromOpp.every((h) => h.opportunity!.title === 'Pantry and laundry' && h.lead === null)).toBe(true);
    });
  });

  describe('leads in the pipeline', () => {
    it('converts a lead straight into the pipeline, then locks its status to the opportunity', async () => {
      const lead = await newLead({ name: 'Henry Ruiz', email: 'henry@example.com', service: 'Kitchen remodeling', estimatedValueCents: 4_000_000 });
      await as('sales').patch(`/api/leads/${lead.id}`).send({ status: 'contacted' }).expect(200);
      const converted = (
        await as('sales')
          .post(`/api/leads/${lead.id}/convert`)
          .send({
            customer: { name: 'Henry Ruiz', email: 'henry@example.com' },
            property: { addressLine1: '88 Alhambra Cir', city: 'Coral Gables' },
            opportunity: { title: 'Kitchen remodel', stageId: stage('Consultation').id, expectedCloseOn: '2027-01-31' },
          })
          .expect(200)
      ).body as LeadDetailResponse;
      expect(converted.lead.opportunity).toMatchObject({ status: 'open', stageName: 'Consultation' });
      const opp = ((await as('sales').get(`/api/opportunities/${converted.lead.opportunity!.id}`).expect(200)).body as OpportunityDetailResponse).opportunity;
      expect(opp).toMatchObject({
        title: 'Kitchen remodel',
        service: 'Kitchen remodeling',
        valueCents: 4_000_000,
        lead: { id: lead.id, name: 'Henry Ruiz' },
        property: { address: '88 Alhambra Cir, Coral Gables, FL' },
        source: { key: 'referral' },
        owner: { id: people.sales!.id },
      });

      const locked = await as('sales').patch(`/api/leads/${lead.id}`).send({ status: 'won' }).expect(409);
      expect(locked.body.error).toMatch(/follows the opportunity/);
      // Other lead details can still be edited.
      await as('sales').patch(`/api/leads/${lead.id}`).send({ budget: '$40,000 – $60,000' }).expect(200);
      const list = (await as('sales').get('/api/leads?status=all&q=Henry').expect(200)).body;
      expect(list.items[0].opportunity).toMatchObject({ status: 'open', stageName: 'Consultation' });

      // Won: the lead follows, with the final value, so the marketing report counts it.
      await as('sales').patch(`/api/opportunities/${opp.id}`).send({ status: 'won', valueCents: 4_600_000 }).expect(200);
      let leadNow = (await as('sales').get(`/api/leads/${lead.id}`).expect(200)).body as LeadDetailResponse;
      expect(leadNow.lead).toMatchObject({ status: 'won', estimatedValueCents: 4_600_000, opportunity: { status: 'won' } });
      expect(leadNow.activities.find((a) => a.kind === 'status_changed')!.details).toMatchObject({ from: 'contacted', to: 'won', via: 'pipeline', opportunityId: opp.id });
      const report = (await as('owner').get('/api/marketing/report').expect(200)).body as MarketingReport;
      expect(report.sources.find((s) => s.source.key === 'referral')).toMatchObject({ won: 1, wonValueCents: 4_600_000 });

      // A corrected value follows too.
      await as('sales').patch(`/api/opportunities/${opp.id}`).send({ valueCents: 4_700_000 }).expect(200);
      leadNow = (await as('sales').get(`/api/leads/${lead.id}`).expect(200)).body as LeadDetailResponse;
      expect(leadNow.lead.estimatedValueCents).toBe(4_700_000);

      // Reopened: back to where the lead was. Lost: same reason.
      await as('sales').patch(`/api/opportunities/${opp.id}`).send({ status: 'open' }).expect(200);
      leadNow = (await as('sales').get(`/api/leads/${lead.id}`).expect(200)).body as LeadDetailResponse;
      expect(leadNow.lead.status).toBe('contacted');
      await as('sales').patch(`/api/opportunities/${opp.id}`).send({ status: 'lost', lostReason: 'timing' }).expect(200);
      leadNow = (await as('sales').get(`/api/leads/${lead.id}`).expect(200)).body as LeadDetailResponse;
      expect(leadNow.lead).toMatchObject({ status: 'lost', lostReason: 'timing' });

      // The customer's history shows the opportunity's entries, not the automatic lead copies.
      const customer = (await as('sales').get(`/api/customers/${converted.lead.customer!.id}`).expect(200)).body as CustomerDetailResponse;
      expect(customer.history.some((h) => h.lead && h.kind === 'status_changed' && h.details.via === 'pipeline')).toBe(false);
      expect(customer.history.filter((h) => h.opportunity).map((h) => h.kind)).toEqual(expect.arrayContaining(['won', 'reopened', 'lost']));
    });

    it('adds an already-converted lead with defaults from the lead, once', async () => {
      const lead = await newLead({ name: 'Ivy Chen', email: 'ivy@example.com', service: 'Custom closets', estimatedValueCents: 1_200_000 });
      const converted = (await as('sales').post(`/api/leads/${lead.id}/convert`).send({ customer: { name: 'Ivy Chen', email: 'ivy@example.com' } }).expect(200)).body as LeadDetailResponse;
      const customerId = converted.lead.customer!.id;
      const someoneElse = await newCustomer('Not Ivy');
      await as('sales').post('/api/opportunities').send({ customerId: someoneElse.customer.id, leadId: lead.id, title: 'Closet' }).expect(422);

      const created = (await as('sales').post('/api/opportunities').send({ customerId, leadId: lead.id, title: 'Walk-in closet' }).expect(201)).body as OpportunityDetailResponse;
      expect(created.opportunity).toMatchObject({ service: 'Custom closets', valueCents: 1_200_000, status: 'open', stage: { name: 'Qualified' }, lead: { id: lead.id } });
      const again = await as('sales').post('/api/opportunities').send({ customerId, leadId: lead.id, title: 'Again' }).expect(409);
      expect(again.body.error).toMatch(/already in the pipeline/);
    });

    it('adds a won lead as a won opportunity, and refuses a lost one without saving anything', async () => {
      const won = await newLead({ name: 'Walt Won', phone: '772-555-0150', estimatedValueCents: 900_000 });
      await as('sales').patch(`/api/leads/${won.id}`).send({ status: 'won' }).expect(200);
      const converted = (
        await as('sales').post(`/api/leads/${won.id}/convert`).send({ customer: { name: 'Walt Won', phone: '772-555-0150' }, opportunity: { title: 'Vanity' } }).expect(200)
      ).body as LeadDetailResponse;
      expect(converted.lead.opportunity).toMatchObject({ status: 'won', stageName: 'Contract' });

      const lost = await newLead({ name: 'Lou Lost', phone: '772-555-0151' });
      await as('sales').patch(`/api/leads/${lost.id}`).send({ status: 'lost', lostReason: 'no_response' }).expect(200);
      const before = (await db.sql<{ n: number }>('SELECT count(*)::int AS n FROM customers'))[0]!.n;
      const refused = await as('sales')
        .post(`/api/leads/${lost.id}/convert`)
        .send({ customer: { name: 'Lou Lost', phone: '772-555-0151' }, opportunity: { title: 'Bathroom' } })
        .expect(422);
      expect(refused.body.fieldErrors.leadId).toMatch(/Reopen it/);
      expect((await db.sql<{ n: number }>('SELECT count(*)::int AS n FROM customers'))[0]!.n).toBe(before);
    });
  });

  describe('lists and reports', () => {
    it('filters, searches and totals the list', async () => {
      const customer = await newCustomer('Fiona Late');
      await as('owner').post('/api/opportunities').send({ customerId: customer.customer.id, title: 'Overdue bathroom', valueCents: 1_000_000, expectedCloseOn: '2026-01-15', stageId: stage('Negotiation').id }).expect(201);
      const get = async (query: string) => (await as('books').get(`/api/opportunities?${query}`).expect(200)).body as OpportunityListResponse;

      const overdue = await get('closing=overdue');
      expect(overdue.items.map((o) => o.title)).toEqual(['Overdue bathroom']);
      expect(overdue.totals).toEqual({ count: 1, valueCents: 1_000_000, weightedCents: 800_000 });
      expect((await get('q=fiona&status=all')).items.map((o) => o.title)).toEqual(['Overdue bathroom']);
      const closed = await get('status=closed&sort=value');
      expect(closed.items.map((o) => o.status).every((s) => s !== 'open')).toBe(true);
      expect((await get('owner=me')).items.every((o) => o.owner?.id === people.books!.id)).toBe(true);
      await as('books').get('/api/opportunities?status=nope').expect(422);
    });

    it('summarises the open pipeline for the dashboard home', async () => {
      const summary = (await as('sales').get('/api/opportunities/summary').expect(200)).body as PipelineSummary;
      expect(summary.count).toBeGreaterThanOrEqual(2);
      expect(summary.overdue).toBeGreaterThanOrEqual(1);
      expect(summary.mine).toBeGreaterThanOrEqual(1);
      expect(summary.weightedCents).toBeLessThanOrEqual(summary.valueCents);
    });

    it('reports wins, losses, reasons and where jobs closed', async () => {
      const results = (await as('books').get('/api/opportunities/results').expect(200)).body as PipelineResults;
      expect(results.won).toEqual({ count: 2, valueCents: 2_150_000 + 900_000 });
      expect(results.lost).toEqual({ count: 1, valueCents: 4_700_000 });
      expect(results.winRate).toBeCloseTo(2 / 3);
      expect(results.lostByReason).toEqual([{ reason: 'timing', count: 1, valueCents: 4_700_000 }]);
      expect(results.byStage).toEqual(
        expect.arrayContaining([
          { stage: expect.objectContaining({ name: 'Negotiation' }), won: 1, lost: 0 },
          { stage: expect.objectContaining({ name: 'Consultation' }), won: 0, lost: 1 },
        ]),
      );
      expect(results.averageDaysToWin).toBe(0);
      await as('books').get('/api/opportunities/results?from=2026-12-01&to=2026-11-01').expect(422);
    });
  });

  describe('stage housekeeping', () => {
    it('deactivates empty stages but always keeps one active', async () => {
      // Move the open work to the last stage, then switch the rest off.
      await db.sql(`UPDATE opportunities SET stage_id = $1 WHERE status = 'open'`, [stage('Contract').id]);
      for (const s of stages.filter((x) => x.active && x.name !== 'Contract')) {
        await as('owner').patch(`/api/pipeline/stages/${s.id}`).send({ active: false }).expect(200);
      }
      await db.sql(`UPDATE opportunities SET status = 'lost', lost_reason = 'other', closed_at = now() WHERE status = 'open'`);
      const last = await as('owner').patch(`/api/pipeline/stages/${stage('Contract').id}`).send({ active: false }).expect(409);
      expect(last.body.error).toMatch(/at least one active stage/);
      const back = (await as('owner').patch(`/api/pipeline/stages/${stage('Qualified').id}`).send({ active: true }).expect(200)).body as PipelineStage;
      expect(back.active).toBe(true);
      await loadStages();
      expect(stages.filter((s) => s.active).map((s) => s.name)).toEqual(['Contract', 'Qualified']);
    });
  });
});
