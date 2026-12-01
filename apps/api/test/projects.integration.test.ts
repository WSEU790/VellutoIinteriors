import pino from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  ChangeOrderDetail,
  CustomerDetailResponse,
  EstimateDetailResponse,
  EstimateVersionDetail,
  LeadDetailResponse,
  OpportunityDetailResponse,
  ProjectDetailResponse,
  ProjectListResponse,
  ProjectReport,
  Role,
  Vendor,
} from '@velluto/shared';
import { createApp } from '../src/app.js';
import { createTestDatabase, TEST_DATABASE_URL, type TestDatabase } from './db.js';
import { dbUp, servicesFor, testConfig } from './helpers.js';

if (!TEST_DATABASE_URL) console.warn('[projects.integration.test] TEST_DATABASE_URL is not set: skipping project integration tests.');

const ORIGIN = 'http://test.local';

/** Ignores whitespace, so letter-spaced text still matches. */
const squash = (s: string) => s.replace(/\s+/g, '');

async function pdfText(buffer: Buffer): Promise<string> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(buffer), useSystemFonts: false, verbosity: 0 });
  const doc = await task.promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    pages.push(content.items.map((it) => ('str' in it ? it.str : '')).join(' '));
  }
  await task.destroy();
  return pages.join('\n');
}

// The accepted kitchen: included cabinetry and labor, marble chosen over the
// proposed quartz, lighting added, pull-outs declined. 7% tax on taxable lines.
const CABINETRY = 3_000_000;
const LABOR = 40 * 9_500;
const MARBLE = 50 * 15_000;
const LIGHTING = 400_000;
const SUBTOTAL = CABINETRY + LABOR + MARBLE + LIGHTING; // 4,530,000
const TAX = Math.round(((CABINETRY + MARBLE + LIGHTING) * 700) / 10_000); // 290,500
const TOTAL = SUBTOTAL + TAX; // 4,820,500
const DEPOSIT = Math.round((TOTAL * 3000) / 10_000);
const PROGRESS = Math.round((TOTAL * 4000) / 10_000);
const FINAL = TOTAL - DEPOSIT - PROGRESS;

describe.skipIf(!TEST_DATABASE_URL)('projects and operations (PostgreSQL)', () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  const people: Record<string, { agent: ReturnType<typeof request.agent>; id: string }> = {};

  const browser = () => request.agent(app).set('Origin', ORIGIN).set('Host', 'test.local');
  const as = (key: string) => people[key]!.agent;
  const sourceId = async (key: string) => (await db.sql<{ id: string }>('SELECT id FROM lead_sources WHERE key = $1', [key]))[0]!.id;
  const today = async () => (await db.sql<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'America/New_York')::date, 'YYYY-MM-DD') AS d`))[0]!.d;

  async function addPerson(key: string, role: Role, fullName?: string) {
    const created = await as('owner').post('/api/users').send({ email: `${key}@velluto.test`, fullName: fullName ?? `${key[0]!.toUpperCase()}${key.slice(1)} Person`, role }).expect(201);
    const agent = browser();
    await agent.post('/api/auth/setup/complete').send({ token: created.body.setupLink.token, password: `${key} likes walnut cabinets` }).expect(200);
    people[key] = { agent, id: created.body.user.id };
  }

  /** A customer with a property and an opportunity, and an estimate the customer accepted. */
  async function acceptedJob(name: string, email: string) {
    const lead = (await as('sales').post('/api/leads/manual').send({ name, email, sourceId: await sourceId('referral'), service: 'Kitchen remodeling' }).expect(201)).body as LeadDetailResponse;
    const converted = (
      await as('sales')
        .post(`/api/leads/${lead.lead.id}/convert`)
        .send({ customer: { name, email }, property: { addressLine1: '12 Ocean Ave', city: 'Delray Beach', postalCode: '33483' }, opportunity: { title: `Kitchen, ${name}` } })
        .expect(200)
    ).body as LeadDetailResponse;
    const opportunityId = converted.lead.opportunity!.id;
    const estimateId = ((await as('sales').post('/api/estimates').send({ opportunityId }).expect(201)).body as EstimateDetailResponse).estimate.id;
    const v1 = (await as('sales').get(`/api/estimates/${estimateId}/versions/1`).expect(200)).body as EstimateVersionDetail;
    const custom = (name: string, quantity: string, unit: string, unitPriceCents: number, kind: string, taxable: boolean, selected = true) => ({
      kind,
      catalogItemId: null,
      name,
      description: null,
      quantity,
      unit,
      unitPriceCents,
      taxable,
      selected,
    });
    await as('sales')
      .put(`/api/estimates/${estimateId}/draft`)
      .send({
        title: 'Kitchen renovation proposal',
        introduction: null,
        terms: 'Sample terms.',
        propertyId: v1.content.propertyId,
        validUntil: '2030-06-30',
        taxRateBp: 700,
        discount: { kind: 'none', value: 0, label: '' },
        sections: [
          {
            kind: 'included',
            title: 'Cabinetry',
            description: null,
            lines: [custom('Walnut cabinetry, 14 boxes', '1', 'lot', CABINETRY, 'material', true), custom('Cabinet installation', '40', 'hour', 9_500, 'labor', false)],
          },
          {
            kind: 'choice',
            title: 'Countertops',
            description: null,
            lines: [custom('Quartz countertop', '50', 'sq ft', 9_000, 'material', true, true), custom('Calacatta marble countertop', '50', 'sq ft', 15_000, 'material', true, false)],
          },
          {
            kind: 'optional',
            title: 'Upgrades',
            description: null,
            lines: [custom('Under-cabinet lighting', '1', 'lot', LIGHTING, 'custom', true, true), custom('Pantry pull-outs', '2', 'each', 150_000, 'custom', true, false)],
          },
        ],
        payments: [
          { kind: 'deposit', label: 'Deposit', due: 'On acceptance', percentBp: 3000, amountCents: null },
          { kind: 'progress', label: 'Cabinet delivery', due: 'On delivery', percentBp: 4000, amountCents: null },
          { kind: 'final', label: 'Final payment', due: 'On completion', percentBp: null, amountCents: null },
        ],
      })
      .expect(200);
    const issued = (await as('sales').post(`/api/estimates/${estimateId}/issue`).send({}).expect(200)).body as EstimateVersionDetail;
    const [, countertops, upgrades] = issued.content.sections;
    const marble = countertops!.lines[1]!.key;
    const lighting = upgrades!.lines[0]!.key;
    const accepted = (
      await as('sales').post(`/api/estimates/${estimateId}/accept`).send({ version: 1, signerName: name, method: 'signed_proposal', selectedLineIds: [marble, lighting] }).expect(200)
    ).body as EstimateVersionDetail;
    return { leadId: lead.lead.id, customerId: converted.lead.customer!.id, opportunityId, estimateId, accepted };
  }

  const project = (key: string, id: string) => as(key).get(`/api/projects/${id}`).expect(200).then((r) => r.body as ProjectDetailResponse);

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
    await addPerson('pm', 'project_manager', 'Pat Manager');
    await addPerson('field', 'field', 'Felix Field');
    await addPerson('field2', 'field', 'Fern Field');
    await addPerson('books', 'bookkeeper');
  });
  afterAll(() => db?.cleanup());

  let job: Awaited<ReturnType<typeof acceptedJob>>;
  let p: ProjectDetailResponse;

  describe('creating a project from an accepted estimate', () => {
    it('only starts from an accepted estimate, for people who manage projects', async () => {
      job = await acceptedJob('Ana Lopez', 'ana@example.com');
      const lead = (await as('sales').post('/api/leads/manual').send({ name: 'Ben Ortiz', email: 'ben@example.com', sourceId: await sourceId('referral') }).expect(201)).body as LeadDetailResponse;
      const converted = (await as('sales').post(`/api/leads/${lead.lead.id}/convert`).send({ customer: { name: 'Ben Ortiz', email: 'ben@example.com' }, opportunity: { title: 'Bath' } }).expect(200))
        .body as LeadDetailResponse;
      const draft = ((await as('sales').post('/api/estimates').send({ opportunityId: converted.lead.opportunity!.id }).expect(201)).body as EstimateDetailResponse).estimate.id;
      const refused = await as('pm').post('/api/projects').send({ estimateId: draft }).expect(409);
      expect(refused.body.error).toMatch(/hasn't been accepted\. Only an accepted estimate can become a project/);
      await as('sales').post('/api/projects').send({ estimateId: job.estimateId }).expect(403);
      await as('books').post('/api/projects').send({ estimateId: job.estimateId }).expect(403);
      await as('field').post('/api/projects').send({ estimateId: job.estimateId }).expect(403);
      await as('pm').post('/api/projects').send({ estimateId: job.estimateId, projectManagerUserId: people.field!.id }).expect(422);
    });

    it('copies the accepted scope, payment schedule and material lines, and freezes the original contract', async () => {
      const before = (await as('sales').get(`/api/estimates/${job.estimateId}/versions/1`).expect(200)).body as EstimateVersionDetail;
      p = (await as('pm').post('/api/projects').send({ estimateId: job.estimateId, projectManagerUserId: people.pm!.id, startOn: '2027-01-11', targetCompletionOn: '2027-03-26' }).expect(201))
        .body as ProjectDetailResponse;
      expect(p.project).toMatchObject({
        number: 1001,
        title: 'Kitchen, Ana Lopez',
        status: 'planning',
        customer: { id: job.customerId, name: 'Ana Lopez' },
        opportunity: { id: job.opportunityId },
        estimate: { id: job.estimateId, version: 1, signerName: 'Ana Lopez' },
        projectManager: { id: people.pm!.id, fullName: 'Pat Manager' },
        property: { address: expect.stringContaining('12 Ocean Ave') },
        duplicate: null,
      });
      // Included lines, the chosen alternative and the selected upgrade; nothing declined.
      expect(p.scope.map((s) => [s.sectionTitle, s.name, s.amountCents])).toEqual([
        ['Cabinetry', 'Walnut cabinetry, 14 boxes', CABINETRY],
        ['Cabinetry', 'Cabinet installation', LABOR],
        ['Countertops', 'Calacatta marble countertop', MARBLE],
        ['Upgrades', 'Under-cabinet lighting', LIGHTING],
      ]);
      expect(p.scope.every((s) => s.source === 'estimate')).toBe(true);
      expect(p.acceptedTotals).toEqual({ subtotalCents: SUBTOTAL, discountCents: 0, taxCents: TAX, totalCents: TOTAL });
      expect(p.paymentItems!.map((i) => [i.kind, i.label, i.amountCents, i.state.status])).toEqual([
        ['deposit', 'Deposit', DEPOSIT, 'due'],
        ['progress', 'Cabinet delivery', PROGRESS, 'upcoming'],
        ['final', 'Final payment', FINAL, 'upcoming'],
      ]);
      expect(p.reconciliation).toMatchObject({ originalContractCents: TOTAL, revisedContractCents: TOTAL, scheduledCents: TOTAL, paidCents: 0, outstandingCents: TOTAL, reconciles: true });
      expect(p.materials.map((m) => [m.description, m.quantity, m.unit, m.status])).toEqual([
        ['Walnut cabinetry, 14 boxes', '1', 'lot', 'to_order'],
        ['Calacatta marble countertop', '50', 'sq ft', 'to_order'],
      ]);
      expect(p.milestones.map((m) => m.title)).toEqual([
        'Initial consultation and measurements',
        'Design and scope approval',
        'Contract and deposit received',
        'Materials ordered',
        'Site preparation',
        'Materials delivered',
        'Installation in progress',
        'Final walkthrough and punch list',
        'Project completion and sign-off',
      ]);
      expect(p.members).toEqual([expect.objectContaining({ user: expect.objectContaining({ id: people.pm!.id }), role: 'project_manager' })]);
      expect(p.events!.map((e) => e.kind)).toEqual(['created']);
      expect(p.events![0]!.details).toMatchObject({ estimateNumber: p.project.estimate.number, originalContractCents: TOTAL, scopeItems: 4 });

      // The estimate itself is untouched.
      const after = (await as('sales').get(`/api/estimates/${job.estimateId}/versions/1`).expect(200)).body as EstimateVersionDetail;
      expect(after).toEqual(before);
      const frozen = await db.sql<{ n: number }>(`SELECT count(*)::int AS n FROM projects WHERE original_contract_cents = $1`, [TOTAL]);
      expect(frozen[0]!.n).toBe(1);
    });

    it('links the project from the estimate, opportunity and customer, and records it in their history', async () => {
      const est = (await as('sales').get(`/api/estimates/${job.estimateId}`).expect(200)).body as EstimateDetailResponse;
      expect(est.projects).toEqual([{ id: p.project.id, number: 1001, title: 'Kitchen, Ana Lopez', status: 'planning' }]);
      const opp = (await as('sales').get(`/api/opportunities/${job.opportunityId}`).expect(200)).body as OpportunityDetailResponse;
      expect(opp.projects.map((x) => x.number)).toEqual([1001]);
      expect(opp.activities[0]).toMatchObject({ kind: 'project_created', details: { number: 1001, title: 'Kitchen, Ana Lopez' } });
      expect(opp.opportunity.valueCents).toBe(TOTAL);
      const customer = (await as('sales').get(`/api/customers/${job.customerId}`).expect(200)).body as CustomerDetailResponse;
      expect(customer.projects.map((x) => x.number)).toEqual([1001]);
      expect(customer.history.some((h) => h.kind === 'project_created')).toBe(true);
      const list = (await as('sales').get('/api/projects').expect(200)).body as ProjectListResponse;
      expect(list.items).toEqual([expect.objectContaining({ number: 1001, revisedContractCents: TOTAL, outstandingCents: TOTAL, openTasks: 0 })]);
      const audit = await db.sql<{ action: string; ip: string | null }>(`SELECT action, host(ip) AS ip FROM audit_events WHERE action LIKE 'project.%'`);
      expect(audit).toEqual([expect.objectContaining({ action: 'project.created' })]);
    });

    it('refuses a second project from the same estimate unless an owner authorizes it with a reason', async () => {
      const again = await as('pm').post('/api/projects').send({ estimateId: job.estimateId }).expect(409);
      expect(again.body.error).toMatch(/already became P-1001\. .*change order/);
      expect(again.body.fieldErrors.authorizeDuplicate).toBeTruthy();
      await as('pm').post('/api/projects').send({ estimateId: job.estimateId, authorizeDuplicate: { reason: 'Second phase' } }).expect(403);
      await as('owner').post('/api/projects').send({ estimateId: job.estimateId, authorizeDuplicate: { reason: '' } }).expect(422);
      const second = (await as('owner').post('/api/projects').send({ estimateId: job.estimateId, title: 'Kitchen, phase 2', authorizeDuplicate: { reason: 'Phase 2 runs separately after the holidays' } }).expect(201))
        .body as ProjectDetailResponse;
      expect(second.project).toMatchObject({ number: 1002, duplicate: { reason: 'Phase 2 runs separately after the holidays', authorizedBy: { id: people.owner!.id } } });
      const audit = await db.sql<{ action: string }>(`SELECT action FROM audit_events WHERE action = 'project.created_duplicate'`);
      expect(audit).toHaveLength(1);
      // The database refuses an unauthorized duplicate even without the API.
      await expect(
        db.sql(
          `INSERT INTO projects (customer_id, opportunity_id, estimate_id, estimate_version_id, title, original_contract_cents, original_tax_cents, original_revenue_cents)
           SELECT customer_id, opportunity_id, estimate_id, estimate_version_id, 'x', original_contract_cents, original_tax_cents, original_revenue_cents FROM projects WHERE id = $1`,
          [p.project.id],
        ),
      ).rejects.toThrow(/projects_one_per_estimate/);
      await expect(db.sql(`UPDATE projects SET original_contract_cents = 1 WHERE id = $1`, [p.project.id])).rejects.toThrow(/keeps its original record/);
      // Cancel the extra project again (owners only), voiding nothing else.
      await as('pm').post(`/api/projects/${second.project.id}/cancel`).send({ reason: 'Merged into P-1001' }).expect(403);
      const cancelled = (await as('owner').post(`/api/projects/${second.project.id}/cancel`).send({ reason: 'Merged into P-1001' }).expect(200)).body as ProjectDetailResponse;
      expect(cancelled.project).toMatchObject({ status: 'cancelled', cancelReason: 'Merged into P-1001' });
    });
  });

  describe('who sees what', () => {
    it('shows field crew only the projects they are on, with no prices or money', async () => {
      expect(((await as('field').get('/api/projects').expect(200)).body as ProjectListResponse).items).toEqual([]);
      await as('field').get(`/api/projects/${p.project.id}`).expect(404);
      await as('pm').post(`/api/projects/${p.project.id}/members`).send({ userId: people.field!.id, role: 'lead_installer' }).expect(200);

      const list = (await as('field').get('/api/projects').expect(200)).body as ProjectListResponse;
      expect(list.items).toEqual([expect.objectContaining({ number: 1001, revisedContractCents: null, outstandingCents: null })]);
      const view = await project('field', p.project.id);
      expect(view.access).toMatchObject({ fieldOnly: true, money: false, write: false });
      expect(view.scope.map((s) => [s.name, s.unitPriceCents, s.amountCents])).toEqual(p.scope.map((s) => [s.name, null, null]));
      expect(view.materials.every((m) => m.expectedCostCents === null)).toBe(true);
      expect(view).toMatchObject({ changeOrders: [], acceptedTotals: null, reconciliation: null, paymentItems: null, payments: null, budgets: null, costs: null, profitability: null, events: null });
      expect(JSON.stringify(view)).not.toContain(String(CABINETRY));

      await as('field').get('/api/projects/report').expect(403);
      await as('field').get('/api/vendors').expect(403);
      await as('field').get(`/api/projects/${p.project.id}/change-orders/1`).expect(403);
      await as('field').post(`/api/projects/${p.project.id}/payments`).send({ receivedOn: await today(), amountCents: 100, method: 'cash' }).expect(403);
      await as('field').patch(`/api/projects/${p.project.id}`).send({ title: 'Mine now' }).expect(403);
      await as('field2').get(`/api/projects/${p.project.id}`).expect(404);
    });

    it('lets sales and bookkeepers read projects and payment status without managing them', async () => {
      const sales = await project('sales', p.project.id);
      expect(sales.access).toMatchObject({ money: true, financials: false, write: false });
      expect(sales.reconciliation).not.toBeNull();
      expect(sales.costs).toBeNull();
      const books = await project('books', p.project.id);
      expect(books.access).toMatchObject({ money: true, financials: true, payments: true, write: false });
      await as('books').post(`/api/projects/${p.project.id}/tasks`).send({ title: 'Measure' }).expect(403);
      await as('sales').post(`/api/projects/${p.project.id}/change-orders`).send({}).expect(403);
    });
  });

  describe('planning the work', () => {
    it('manages milestones and tasks; assigning work puts the person on the project', async () => {
      p = (await as('pm').post(`/api/projects/${p.project.id}/tasks`).send({ title: 'Final measurements', assigneeUserId: people.field2!.id, milestoneId: p.milestones[0]!.id, dueOn: '2027-01-12' }).expect(200))
        .body as ProjectDetailResponse;
      expect(p.tasks).toEqual([expect.objectContaining({ title: 'Final measurements', assignee: { id: people.field2!.id, fullName: 'Fern Field' }, status: 'open', kind: 'task' })]);
      expect(p.members.map((m) => [m.user.fullName, m.role])).toEqual(
        expect.arrayContaining([
          ['Felix Field', 'lead_installer'],
          ['Fern Field', 'installer'],
        ]),
      );
      const task = p.tasks[0]!;
      // Field crew update the status of their own tasks only.
      await as('field').patch(`/api/projects/${p.project.id}/tasks/${task.id}`).send({ status: 'done' }).expect(403);
      await as('field2').patch(`/api/projects/${p.project.id}/tasks/${task.id}`).send({ title: 'Renamed' }).expect(403);
      const done = (await as('field2').patch(`/api/projects/${p.project.id}/tasks/${task.id}`).send({ status: 'done' }).expect(200)).body as ProjectDetailResponse;
      expect(done.tasks[0]).toMatchObject({ status: 'done', completedBy: { id: people.field2!.id } });
      await as('pm').delete(`/api/projects/${p.project.id}/members/${people.pm!.id}`).expect(409);
      await as('pm').patch(`/api/projects/${p.project.id}/milestones/${p.milestones[0]!.id}`).send({ completed: true }).expect(200);
    });

    it('moves through the workflow one step at a time', async () => {
      const bad = await as('pm').post(`/api/projects/${p.project.id}/status`).send({ status: 'punch_list' }).expect(409);
      expect(bad.body.error).toMatch(/can't go from planning to punch list/);
      await as('pm').post(`/api/projects/${p.project.id}/status`).send({ status: 'completed' }).expect(409);
      p = (await as('pm').post(`/api/projects/${p.project.id}/status`).send({ status: 'scheduled' }).expect(200)).body as ProjectDetailResponse;
      expect(p.project.status).toBe('scheduled');
    });

    it('books installation visits and refuses double bookings unless confirmed', async () => {
      const visit = { title: 'Cabinet installation', startsAt: '2027-02-01T13:00:00Z', endsAt: '2027-02-01T22:00:00Z', crew: [people.field!.id, people.field2!.id] };
      p = (await as('pm').post(`/api/projects/${p.project.id}/schedule`).send(visit).expect(200)).body as ProjectDetailResponse;
      expect(p.schedule).toEqual([expect.objectContaining({ title: 'Cabinet installation', status: 'scheduled', crew: [{ id: people.field!.id, fullName: 'Felix Field' }, { id: people.field2!.id, fullName: 'Fern Field' }] })]);
      await as('pm').post(`/api/projects/${p.project.id}/schedule`).send({ ...visit, endsAt: '2027-02-01T12:00:00Z' }).expect(422);

      // Felix is booked elsewhere at the same time.
      const other = await acceptedJob('Carla Diaz', 'carla@example.com');
      const p2 = (await as('pm').post('/api/projects').send({ estimateId: other.estimateId }).expect(201)).body as ProjectDetailResponse;
      const clash = await as('pm').post(`/api/projects/${p2.project.id}/schedule`).send({ title: 'Template countertops', startsAt: '2027-02-01T20:00:00Z', endsAt: '2027-02-01T23:00:00Z', crew: [people.field!.id] }).expect(409);
      expect(clash.body.fieldErrors.crew).toMatch(/Felix Field is booked for "Cabinet installation" on P-1001/);
      const booked = (
        await as('pm').post(`/api/projects/${p2.project.id}/schedule`).send({ title: 'Template countertops', startsAt: '2027-02-01T20:00:00Z', endsAt: '2027-02-01T23:00:00Z', crew: [people.field!.id], confirmOverlap: true }).expect(200)
      ).body as ProjectDetailResponse;
      expect(booked.events![0]).toMatchObject({ kind: 'schedule_added', details: { overlapConfirmed: true } });
      // A back-to-back visit is not a clash.
      await as('pm').post(`/api/projects/${p2.project.id}/schedule`).send({ title: 'Measure', startsAt: '2027-02-01T23:00:00Z', endsAt: '2027-02-02T01:00:00Z', crew: [people.field!.id] }).expect(200);
      // Moving the first visit into the clash is refused too.
      const entry = p.schedule[0]!;
      await as('pm').patch(`/api/projects/${p.project.id}/schedule/${entry.id}`).send({ endsAt: '2027-02-02T00:30:00Z' }).expect(409);
      await as('pm').patch(`/api/projects/${p.project.id}/schedule/${entry.id}`).send({ notes: 'Bring the scribe molding' }).expect(200);
      expect(((await as('field').get('/api/projects').expect(200)).body as ProjectListResponse).items.map((x) => x.number).sort()).toEqual([1001, p2.project.number]);
    });

    it('changes the crew of a visit that is not scheduled, checking each person but not clashes', async () => {
      // Cancelled, and at the same time as the cabinet installation Felix and Fern are booked on.
      p = (await as('pm').post(`/api/projects/${p.project.id}/schedule`).send({ title: 'Appliance delivery', startsAt: '2027-02-01T14:00:00Z', endsAt: '2027-02-01T16:00:00Z' }).expect(200))
        .body as ProjectDetailResponse;
      const delivery = p.schedule.find((s) => s.title === 'Appliance delivery')!;
      const visitUrl = `/api/projects/${p.project.id}/schedule/${delivery.id}`;
      await as('pm').patch(visitUrl).send({ status: 'cancelled' }).expect(200);

      // Someone who is not an active team member is refused, and the crew is left as it was.
      const unknown = await as('pm').patch(visitUrl).send({ crew: [people.field!.id, '00000000-0000-4000-8000-000000000000'] }).expect(422);
      expect(unknown.body.fieldErrors.crew).toBe('Choose an active team member.');
      expect((await project('pm', p.project.id)).schedule.find((s) => s.id === delivery.id)!.crew).toEqual([]);

      // No clash check for a visit that is not scheduled; each person is looked up once.
      const crew = [people.field2!.id, people.pm!.id, people.field!.id, people.field2!.id];
      p = (await as('pm').patch(visitUrl).send({ crew }).expect(200)).body as ProjectDetailResponse;
      expect(p.schedule.find((s) => s.id === delivery.id)).toMatchObject({
        status: 'cancelled',
        crew: [
          { id: people.field!.id, fullName: 'Felix Field' },
          { id: people.field2!.id, fullName: 'Fern Field' },
          { id: people.pm!.id, fullName: 'Pat Manager' },
        ],
      });
      expect(p.events).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'schedule_updated', details: expect.objectContaining({ entryId: delivery.id, changes: { crew } }) })]));
    });
  });

  describe('procurement and vendors', () => {
    let vendor: Vendor;
    it('keeps vendors, unique by name among active ones', async () => {
      vendor = (await as('pm').post('/api/vendors').send({ kind: 'supplier', name: 'Coastal Stone Supply', contactName: 'Marco', email: 'Orders@CoastalStone.example' }).expect(201)).body as Vendor;
      expect(vendor).toMatchObject({ name: 'Coastal Stone Supply', email: 'orders@coastalstone.example', active: true });
      const dupe = await as('pm').post('/api/vendors').send({ kind: 'supplier', name: ' coastal stone supply' }).expect(422);
      expect(dupe.body.fieldErrors.name).toMatch(/already has this name/);
      await as('books').post('/api/vendors').send({ kind: 'supplier', name: 'Elsewhere' }).expect(403);
      expect(((await as('books').get('/api/vendors').expect(200)).body.items as Vendor[]).map((v) => v.name)).toEqual(['Coastal Stone Supply']);
    });

    it('orders and receives materials, filling in the dates', async () => {
      const marble = p.materials.find((m) => m.description.includes('marble'))!;
      p = (await as('pm').patch(`/api/projects/${p.project.id}/materials/${marble.id}`).send({ status: 'ordered', vendorId: vendor.id, poNumber: 'PO-2207', expectedOn: '2027-01-25', expectedCostCents: 410_000 }).expect(200))
        .body as ProjectDetailResponse;
      const ordered = p.materials.find((m) => m.id === marble.id)!;
      expect(ordered).toMatchObject({ status: 'ordered', vendor: { id: vendor.id, name: 'Coastal Stone Supply' }, poNumber: 'PO-2207', orderedOn: await today(), receivedOn: null });
      p = (await as('pm').post(`/api/projects/${p.project.id}/materials`).send({ description: 'Brass pulls', quantity: '28', unit: 'each', vendorId: vendor.id }).expect(200)).body as ProjectDetailResponse;
      expect(p.materials.map((m) => m.description)).toContain('Brass pulls');
      await as('pm').post(`/api/projects/${p.project.id}/materials`).send({ description: 'Bad', quantity: '0', unit: 'each' }).expect(422);
    });
  });

  describe('change orders', () => {
    let co1: ChangeOrderDetail;
    it('drafts a change order separately from the accepted estimate', async () => {
      co1 = (await as('pm').post(`/api/projects/${p.project.id}/change-orders`).send({ title: 'Pantry shelving' }).expect(201)).body as ChangeOrderDetail;
      expect(co1).toMatchObject({ number: 1, status: 'draft', content: { taxRateBp: 700, lines: [] }, problems: expect.arrayContaining(['Add at least one line.']) });
      await as('pm').post(`/api/projects/${p.project.id}/change-orders/1/send`).send({}).expect(422);
      co1 = (
        await as('pm')
          .put(`/api/projects/${p.project.id}/change-orders/1`)
          .send({
            title: 'Pantry shelving',
            reason: 'The client asked for walnut shelving in the pantry, and to drop one lighting run.',
            scheduleImpactDays: 3,
            taxRateBp: 700,
            billing: 'on_approval',
            lines: [
              { kind: 'material', name: 'Walnut shelving', description: 'Five shelves, oiled', quantity: '5', unit: 'each', unitPriceCents: 45_000, taxable: true },
              { kind: 'labor', name: 'Installation', description: null, quantity: '6', unit: 'hour', unitPriceCents: 9_500, taxable: false },
              { kind: 'custom', name: 'Remove one lighting run', description: null, quantity: '1', unit: 'lot', unitPriceCents: -60_000, taxable: true },
            ],
          })
          .expect(200)
      ).body as ChangeOrderDetail;
      // 225,000 + 57,000 − 60,000 = 222,000; tax 7% of 165,000 = 11,550.
      expect(co1.totals).toMatchObject({ subtotalCents: 222_000, taxCents: 11_550, totalCents: 233_550 });
      expect(co1.problems).toEqual([]);
    });

    it('freezes it once sent, in the API and in the database', async () => {
      co1 = (await as('pm').post(`/api/projects/${p.project.id}/change-orders/1/send`).send({}).expect(200)).body as ChangeOrderDetail;
      expect(co1).toMatchObject({ status: 'sent', sentBy: { id: people.pm!.id } });
      const edit = await as('pm').put(`/api/projects/${p.project.id}/change-orders/1`).send({ title: 'x', taxRateBp: 0, billing: 'on_approval', lines: [] }).expect(409);
      expect(edit.body.error).toMatch(/sent to the customer and can't be changed/);
      await expect(db.sql(`UPDATE change_order_lines SET unit_price_cents = 1 WHERE change_order_id = $1`, [co1.id])).rejects.toThrow(/cannot be changed/);
      await expect(db.sql(`UPDATE change_orders SET total_cents = 1 WHERE id = $1`, [co1.id])).rejects.toThrow(/was sent to the customer/);
      // Nothing changes on the project until the customer approves.
      const before = await project('pm', p.project.id);
      expect(before.reconciliation!.revisedContractCents).toBe(TOTAL);
      expect(before.completionProblems).toContain('1 change order is still in draft or awaiting the customer.');
    });

    it('records the approval, adds the scope and billing, and reconciles the revised contract', async () => {
      await as('pm').post(`/api/projects/${p.project.id}/change-orders/1/approve`).send({ signerName: '', method: 'email' }).expect(422);
      await as('pm').post(`/api/projects/${p.project.id}/change-orders/1/approve`).send({ signerName: 'Ana Lopez', method: 'email', decidedAt: '2020-01-01T00:00:00Z' }).expect(422);
      co1 = (await as('pm').post(`/api/projects/${p.project.id}/change-orders/1/approve`).send({ signerName: 'Ana Lopez', method: 'email', note: 'Approved by reply to the PDF' }).expect(200))
        .body as ChangeOrderDetail;
      expect(co1).toMatchObject({ status: 'approved', approval: { decision: 'approved', signerName: 'Ana Lopez', method: 'email', recordedBy: { id: people.pm!.id } } });
      p = await project('pm', p.project.id);
      expect(p.scope.filter((s) => s.source === 'change_order').map((s) => [s.sectionTitle, s.name, s.amountCents, s.changeOrderNumber])).toEqual([
        ['CO-1: Pantry shelving', 'Walnut shelving', 225_000, 1],
        ['CO-1: Pantry shelving', 'Installation', 57_000, 1],
        ['CO-1: Pantry shelving', 'Remove one lighting run', -60_000, 1],
      ]);
      expect(p.paymentItems!.at(-1)).toMatchObject({ kind: 'change_order', label: 'CO-1: Pantry shelving', amountCents: 233_550, changeOrderNumber: 1, state: { status: 'due' } });
      expect(p.reconciliation).toMatchObject({ originalContractCents: TOTAL, approvedChangeOrdersCents: 233_550, revisedContractCents: TOTAL + 233_550, scheduledCents: TOTAL + 233_550, reconciles: true });
      expect(p.materials.map((m) => m.description)).toContain('Walnut shelving');
      expect(p.project.targetCompletionOn).toBe('2027-03-29');
      // The project manager can override the date the change order set; the override is audited.
      await as('books').patch(`/api/projects/${p.project.id}`).send({ targetCompletionOn: '2027-04-02' }).expect(403);
      p = (await as('pm').patch(`/api/projects/${p.project.id}`).send({ targetCompletionOn: '2027-04-02' }).expect(200)).body as ProjectDetailResponse;
      expect(p.project.targetCompletionOn).toBe('2027-04-02');
      expect(p.events![0]).toMatchObject({ kind: 'updated', actor: { id: people.pm!.id }, details: { changes: { targetCompletionOn: { from: '2027-03-29', to: '2027-04-02' } } } });
      const dateAudit = await db.sql<{ actor_email: string; details: { from: string; to: string } }>(`SELECT actor_email, details FROM audit_events WHERE action = 'project.target_date_changed'`);
      expect(dateAudit).toEqual([expect.objectContaining({ actor_email: 'pm@velluto.test', details: expect.objectContaining({ from: '2027-03-29', to: '2027-04-02' }) })]);
      // The accepted estimate and the opportunity's value are unchanged.
      const acceptance = (await as('sales').get(`/api/estimates/${job.estimateId}/versions/1`).expect(200)).body as EstimateVersionDetail;
      expect(acceptance.acceptance!.totalCents).toBe(TOTAL);
      const opp = (await as('sales').get(`/api/opportunities/${job.opportunityId}`).expect(200)).body as OpportunityDetailResponse;
      expect(opp.opportunity.valueCents).toBe(TOTAL);
      expect(opp.activities[0]).toMatchObject({ kind: 'change_order_approved', details: { number: 1, totalCents: 233_550, revisedContractCents: TOTAL + 233_550 } });
      await expect(db.sql(`DELETE FROM change_order_approvals`)).rejects.toThrow(/append-only/);
      await expect(db.sql(`UPDATE project_scope_items SET amount_cents = 0 WHERE change_order_id = $1`, [co1.id])).rejects.toThrow(/append-only/);
      const voided = await as('pm').post(`/api/projects/${p.project.id}/change-orders/1/void`).send({ reason: 'Changed our minds' }).expect(409);
      expect(voided.body.error).toMatch(/approved and is part of the contract/);
    });

    it('handles credits, rejections and voids, each on record', async () => {
      await as('pm').post(`/api/projects/${p.project.id}/change-orders`).send({ title: 'Delete the island' }).expect(201);
      await as('pm')
        .put(`/api/projects/${p.project.id}/change-orders/2`)
        .send({ title: 'Delete the island', reason: 'Island removed from the design.', scheduleImpactDays: -2, taxRateBp: 700, billing: 'with_final', lines: [{ kind: 'custom', name: 'Island credit', description: null, quantity: '1', unit: 'lot', unitPriceCents: -300_000, taxable: true }] })
        .expect(200);
      await as('pm').post(`/api/projects/${p.project.id}/change-orders/2/send`).send({}).expect(200);
      const credit = (await as('pm').post(`/api/projects/${p.project.id}/change-orders/2/approve`).send({ signerName: 'Ana Lopez', method: 'signed_change_order' }).expect(200)).body as ChangeOrderDetail;
      expect(credit.totals.totalCents).toBe(-321_000);
      p = await project('pm', p.project.id);
      expect(p.paymentItems!.at(-1)).toMatchObject({ amountCents: -321_000, state: { status: 'credit' } });
      expect(p.reconciliation).toMatchObject({ revisedContractCents: TOTAL + 233_550 - 321_000, reconciles: true });
      expect(p.paymentItems!.find((i) => i.kind === 'final')!.state.netCents).toBe(FINAL - 321_000);

      await as('pm').post(`/api/projects/${p.project.id}/change-orders`).send({ title: 'Wine fridge' }).expect(201);
      await as('pm')
        .put(`/api/projects/${p.project.id}/change-orders/3`)
        .send({ title: 'Wine fridge', reason: 'Requested at site visit.', scheduleImpactDays: 0, taxRateBp: 700, billing: 'on_approval', lines: [{ kind: 'material', name: 'Wine fridge', description: null, quantity: '1', unit: 'each', unitPriceCents: 280_000, taxable: true }] })
        .expect(200);
      await as('pm').post(`/api/projects/${p.project.id}/change-orders/3/reject`).send({ reason: 'Too early' }).expect(409);
      await as('pm').post(`/api/projects/${p.project.id}/change-orders/3/send`).send({}).expect(200);
      const rejected = (await as('pm').post(`/api/projects/${p.project.id}/change-orders/3/reject`).send({ reason: 'Over budget' }).expect(200)).body as ChangeOrderDetail;
      expect(rejected).toMatchObject({ status: 'rejected', approval: { decision: 'rejected', reason: 'Over budget' } });
      await as('pm').post(`/api/projects/${p.project.id}/change-orders`).send({ title: 'Typo' }).expect(201);
      const voided = (await as('pm').post(`/api/projects/${p.project.id}/change-orders/4/void`).send({ reason: 'Created by mistake' }).expect(200)).body as ChangeOrderDetail;
      expect(voided).toMatchObject({ status: 'void', voidReason: 'Created by mistake' });
      await expect(db.sql(`DELETE FROM change_orders WHERE id = $1`, [voided.id])).rejects.toThrow(/cannot be deleted/);
      p = await project('pm', p.project.id);
      expect(p.changeOrders.map((c) => [c.number, c.status])).toEqual([
        [1, 'approved'],
        [2, 'approved'],
        [3, 'rejected'],
        [4, 'void'],
      ]);
      expect(p.reconciliation!.revisedContractCents).toBe(TOTAL + 233_550 - 321_000);
    });

    it('prints a change order for signature, reconciling to the contract', async () => {
      const res = await as('sales').get(`/api/projects/${p.project.id}/change-orders/1/pdf`).buffer(true).parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['content-disposition']).toContain('Velluto-Change-Order-P-1001-CO-1-APPROVED.pdf');
      const text = squash(await pdfText(res.body as Buffer));
      for (const phrase of ['CO-1 · Pantry shelving', 'Walnut shelving', '−$600.00', 'Change order total', '$2,335.50', 'Original contract', '$48,205.00', 'Revised contract total', 'APPROVED', 'Ana Lopez', '+3 days']) {
        expect(text, phrase).toContain(squash(phrase));
      }
      // The other approved change order counts in "to date", so the totals reconcile.
      expect(text).toContain(squash(`Approved change orders to date −$3,210.00`));
      expect(text).toContain(squash(`Revised contract total $47,330.50`));
      const events = (await project('pm', p.project.id)).events!;
      expect(events[0]).toMatchObject({ kind: 'pdf_generated', actor: { id: people.sales!.id }, details: { changeOrder: 1 } });
    });
  });

  describe('money', () => {
    it('records payments against the schedule; they are voided, never edited', async () => {
      const deposit = p.paymentItems!.find((i) => i.kind === 'deposit')!;
      await as('pm').post(`/api/projects/${p.project.id}/payments`).send({ paymentItemId: deposit.id, receivedOn: await today(), amountCents: DEPOSIT, method: 'check' }).expect(403);
      await as('books').post(`/api/projects/${p.project.id}/payments`).send({ paymentItemId: deposit.id, receivedOn: '2099-01-01', amountCents: DEPOSIT, method: 'check' }).expect(422);
      p = (await as('books').post(`/api/projects/${p.project.id}/payments`).send({ paymentItemId: deposit.id, receivedOn: await today(), amountCents: DEPOSIT, method: 'check', reference: 'Check 1042' }).expect(200))
        .body as ProjectDetailResponse;
      const revised = TOTAL + 233_550 - 321_000;
      expect(p.reconciliation).toMatchObject({ paidCents: DEPOSIT, outstandingCents: revised - DEPOSIT });
      expect(p.paymentItems!.find((i) => i.id === deposit.id)!.state.status).toBe('paid');

      const big = await as('books').post(`/api/projects/${p.project.id}/payments`).send({ receivedOn: await today(), amountCents: revised, method: 'wire' }).expect(409);
      expect(big.body.fieldErrors.amountCents).toMatch(/more than the outstanding balance/);
      p = (await as('books').post(`/api/projects/${p.project.id}/payments`).send({ receivedOn: await today(), amountCents: 50_000, method: 'card' }).expect(200)).body as ProjectDetailResponse;
      const card = p.payments!.find((x) => x.method === 'card')!;
      await as('books').post(`/api/projects/${p.project.id}/payments/${card.id}/void`).send({ reason: '' }).expect(422);
      p = (await as('books').post(`/api/projects/${p.project.id}/payments/${card.id}/void`).send({ reason: 'Card charge reversed' }).expect(200)).body as ProjectDetailResponse;
      expect(p.payments!.find((x) => x.id === card.id)).toMatchObject({ voidReason: 'Card charge reversed', voidedBy: { id: people.books!.id } });
      expect(p.reconciliation!.paidCents).toBe(DEPOSIT);
      await as('books').post(`/api/projects/${p.project.id}/payments/${card.id}/void`).send({ reason: 'Again' }).expect(409);
      await expect(db.sql(`UPDATE project_payments SET amount_cents = 1 WHERE id = $1`, [card.id])).rejects.toThrow(/already void/);
      await expect(db.sql(`DELETE FROM project_payments WHERE project_id = $1`, [p.project.id])).rejects.toThrow(/void them instead/);
      const audit = await db.sql<{ action: string }>(`SELECT action FROM audit_events WHERE action LIKE 'project.payment%' ORDER BY id`);
      expect(audit.map((a) => a.action)).toEqual(['project.payment_recorded', 'project.payment_recorded', 'project.payment_voided']);
    });

    it('makes a payment due when its milestone is completed', async () => {
      const progress = p.paymentItems!.find((i) => i.kind === 'progress')!;
      const delivered = p.milestones.find((m) => m.title === 'Materials delivered')!;
      p = (await as('pm').patch(`/api/projects/${p.project.id}/payment-items/${progress.id}`).send({ milestoneId: delivered.id }).expect(200)).body as ProjectDetailResponse;
      expect(p.paymentItems!.find((i) => i.id === progress.id)!.state.status).toBe('upcoming');
      await expect(db.sql(`UPDATE project_payment_items SET amount_cents = 1 WHERE id = $1`, [progress.id])).rejects.toThrow(/keeps its original record/);
      p = (await as('pm').patch(`/api/projects/${p.project.id}/milestones/${delivered.id}`).send({ completed: true }).expect(200)).body as ProjectDetailResponse;
      expect(p.paymentItems!.find((i) => i.id === progress.id)!.state).toMatchObject({ status: 'due', isDue: true });
    });

    it('tracks budgets and actual costs, including vendor credits, and reports profitability', async () => {
      await as('sales').put(`/api/projects/${p.project.id}/budget`).send({ budgets: [] }).expect(403);
      p = (
        await as('pm')
          .put(`/api/projects/${p.project.id}/budget`)
          .send({ budgets: [{ category: 'materials', budgetCents: 2_000_000 }, { category: 'labor', budgetCents: 600_000 }] })
          .expect(200)
      ).body as ProjectDetailResponse;
      const day = await today();
      const cost = (body: Record<string, unknown>) => as('pm').post(`/api/projects/${p.project.id}/costs`).send({ incurredOn: day, ...body }).expect(200).then((r) => r.body as ProjectDetailResponse);
      await cost({ category: 'materials', description: 'Walnut cabinet boxes', amountCents: 1_850_000 });
      await cost({ category: 'materials', description: 'Marble slab', amountCents: 410_000 });
      await cost({ category: 'materials', description: 'Slab return credit', amountCents: -40_000 });
      await cost({ category: 'labor', description: 'Install crew, week 1', amountCents: 520_000 });
      p = await cost({ category: 'other', description: 'Duplicate entry', amountCents: 99_000 });
      const dup = p.costs!.find((c) => c.description === 'Duplicate entry')!;
      p = (await as('books').post(`/api/projects/${p.project.id}/costs/${dup.id}/void`).send({ reason: 'Entered twice' }).expect(200)).body as ProjectDetailResponse;
      await expect(db.sql(`UPDATE project_costs SET amount_cents = 1 WHERE id = $1`, [dup.id])).rejects.toThrow(/already void/);
      await as('pm').post(`/api/projects/${p.project.id}/costs`).send({ incurredOn: day, category: 'other', description: 'Zero', amountCents: 0 }).expect(422);

      // Revenue before tax: the accepted subtotal plus approved change-order subtotals.
      const revenue = SUBTOTAL + 222_000 - 300_000;
      const costs = 1_850_000 + 410_000 - 40_000 + 520_000;
      expect(p.profitability).toMatchObject({ revenueCents: revenue, costCents: costs, grossProfitCents: revenue - costs, budgetCents: 2_600_000 });
      expect(p.profitability!.categories.slice(0, 2)).toEqual([
        { category: 'materials', budgetCents: 2_000_000, actualCents: 2_220_000, varianceCents: -220_000 },
        { category: 'labor', budgetCents: 600_000, actualCents: 520_000, varianceCents: 80_000 },
      ]);

      await as('sales').get('/api/projects/report').expect(403);
      const report = (await as('books').get('/api/projects/report').expect(200)).body as ProjectReport;
      const row = report.rows.find((r) => r.project.id === p.project.id)!;
      expect(row).toMatchObject({ revenueCents: revenue, costCents: costs, grossProfitCents: revenue - costs, paidCents: DEPOSIT, outstandingCents: TOTAL + 233_550 - 321_000 - DEPOSIT });
      expect(report.rows.map((r) => r.project.number)).not.toContain(1002); // cancelled
      expect(report.totals.count).toBe(report.rows.length);
    });
  });

  describe('progress and completion', () => {
    it('lets crew post progress updates with photo and document links', async () => {
      await as('field').post(`/api/projects/${p.project.id}/updates`).send({ body: 'Boxes set', references: [{ kind: 'photo', title: 'Wall A', url: 'javascript:alert(1)' }] }).expect(422);
      p = (
        await as('field')
          .post(`/api/projects/${p.project.id}/updates`)
          .send({ kind: 'site_visit', body: 'Cabinet boxes set and levelled. Scribe on the pantry wall tomorrow.', references: [{ kind: 'photo', title: 'Wall A', url: 'https://photos.example.com/a.jpg' }] })
          .expect(200)
      ).body as ProjectDetailResponse;
      expect(p.updates[0]).toMatchObject({ kind: 'site_visit', author: { id: people.field!.id }, references: [{ kind: 'photo', title: 'Wall A', url: 'https://photos.example.com/a.jpg' }] });
      await as('field2').post(`/api/projects/${p.project.id}/updates`).send({ body: 'Hello' }).expect(200);
      await expect(db.sql(`DELETE FROM project_updates`)).rejects.toThrow(/append-only/);
    });

    it('completes only when tasks, punch list and change orders are settled, with the customer sign-off', async () => {
      await as('pm').post(`/api/projects/${p.project.id}/status`).send({ status: 'in_progress' }).expect(200);
      await as('pm').post(`/api/projects/${p.project.id}/status`).send({ status: 'punch_list' }).expect(200);
      p = (await as('pm').post(`/api/projects/${p.project.id}/tasks`).send({ kind: 'punch', title: 'Touch up pantry door', location: 'Pantry', assigneeUserId: people.field!.id }).expect(200))
        .body as ProjectDetailResponse;
      await as('pm').post(`/api/projects/${p.project.id}/change-orders`).send({ title: 'Possible extra' }).expect(201);
      const signOff = { signedBy: 'Ana Lopez', signedOn: await today() };
      const blocked = await as('pm').post(`/api/projects/${p.project.id}/complete`).send(signOff).expect(409);
      expect(blocked.body.error).toMatch(/1 punch list item is still open\. 1 change order is still in draft or awaiting the customer\./);
      await as('pm').post(`/api/projects/${p.project.id}/change-orders/5/void`).send({ reason: 'Not needed' }).expect(200);
      const punch = p.tasks.find((t) => t.kind === 'punch')!;
      // The crew works on it; closing it is the project manager's call.
      await as('field').patch(`/api/projects/${p.project.id}/tasks/${punch.id}`).send({ status: 'in_progress' }).expect(200);
      const closing = await as('field').patch(`/api/projects/${p.project.id}/tasks/${punch.id}`).send({ status: 'done' }).expect(403);
      expect(closing.body.error).toMatch(/A project manager closes punch list items/);
      await as('field').patch(`/api/projects/${p.project.id}/tasks/${punch.id}`).send({ status: 'cancelled' }).expect(403);

      // Field crew submit what they find; the project manager approves or rejects it.
      await as('field').post(`/api/projects/${p.project.id}/tasks`).send({ kind: 'task', title: 'Order more hinges' }).expect(403);
      await as('field').post(`/api/projects/${p.project.id}/tasks`).send({ kind: 'punch', title: 'Gap', assigneeUserId: people.field!.id }).expect(422);
      await as('field2').post(`/api/projects/${p.project.id}/tasks`).send({ kind: 'punch', title: 'Scratch on island end panel', location: 'Island' }).expect(200);
      p = (await as('field').post(`/api/projects/${p.project.id}/tasks`).send({ kind: 'punch', title: 'Loose toe kick', location: 'Sink base' }).expect(200)).body as ProjectDetailResponse;
      const scratch = p.tasks.find((t) => t.title === 'Scratch on island end panel')!;
      const toeKick = p.tasks.find((t) => t.title === 'Loose toe kick')!;
      expect(scratch).toMatchObject({ kind: 'punch', status: 'submitted', assignee: null, createdBy: { id: people.field2!.id } });
      await as('field').patch(`/api/projects/${p.project.id}/tasks/${toeKick.id}`).send({ status: 'in_progress' }).expect(403);
      await as('pm').patch(`/api/projects/${p.project.id}/tasks/${toeKick.id}`).send({ status: 'done' }).expect(409);
      await as('field').post(`/api/projects/${p.project.id}/tasks/${toeKick.id}/review`).send({ decision: 'approve' }).expect(403);
      const waiting = await as('pm').post(`/api/projects/${p.project.id}/complete`).send(signOff).expect(409);
      expect(waiting.body.error).toMatch(/2 submitted punch items are awaiting approval\./);
      await as('pm').post(`/api/projects/${p.project.id}/tasks/${scratch.id}/review`).send({ decision: 'reject' }).expect(422);
      await as('pm').post(`/api/projects/${p.project.id}/tasks/${scratch.id}/review`).send({ decision: 'reject', reason: 'Existing mark, noted before installation' }).expect(200);
      p = (await as('pm').post(`/api/projects/${p.project.id}/tasks/${toeKick.id}/review`).send({ decision: 'approve', assigneeUserId: people.field!.id }).expect(200)).body as ProjectDetailResponse;
      expect(p.tasks.find((t) => t.id === toeKick.id)).toMatchObject({ status: 'open', assignee: { id: people.field!.id } });
      expect(p.tasks.find((t) => t.id === scratch.id)).toMatchObject({ status: 'cancelled' });
      expect(p.events!.slice(0, 2).map((e) => e.details)).toEqual([
        expect.objectContaining({ approval: 'approved', title: 'Loose toe kick', submittedBy: 'Felix Field' }),
        expect.objectContaining({ approval: 'rejected', reason: 'Existing mark, noted before installation', submittedBy: 'Fern Field' }),
      ]);
      await as('pm').post(`/api/projects/${p.project.id}/tasks/${toeKick.id}/review`).send({ decision: 'approve' }).expect(409);
      for (const t of [punch.id, toeKick.id]) await as('pm').patch(`/api/projects/${p.project.id}/tasks/${t}`).send({ status: 'done' }).expect(200);
      await as('pm').post(`/api/projects/${p.project.id}/complete`).send({ signedBy: 'Ana Lopez', signedOn: '2099-01-01' }).expect(422);
      p = (await as('pm').post(`/api/projects/${p.project.id}/complete`).send({ ...signOff, note: 'Walkthrough done, all good' }).expect(200)).body as ProjectDetailResponse;
      expect(p.project).toMatchObject({ status: 'completed', completion: { signedBy: 'Ana Lopez', signedOn: signOff.signedOn, note: 'Walkthrough done, all good' } });
      // An outstanding balance doesn't block completion; it is recorded. The final payment is now due.
      const outstanding = TOTAL + 233_550 - 321_000 - DEPOSIT;
      expect(p.events![0]).toMatchObject({ kind: 'completed', details: { outstandingCents: outstanding } });
      expect(p.paymentItems!.find((i) => i.kind === 'final')!.state.status).toBe('due');
      const opp = (await as('sales').get(`/api/opportunities/${job.opportunityId}`).expect(200)).body as OpportunityDetailResponse;
      expect(opp.activities[0]).toMatchObject({ kind: 'project_completed', details: { number: 1001, outstandingCents: outstanding } });
      // Completed work is locked; payments can still be recorded.
      await as('pm').post(`/api/projects/${p.project.id}/tasks`).send({ title: 'More' }).expect(409);
      await as('pm').post(`/api/projects/${p.project.id}/change-orders`).send({}).expect(409);
      await as('books').post(`/api/projects/${p.project.id}/payments`).send({ receivedOn: await today(), amountCents: 100_000, method: 'ach' }).expect(200);
    });

    it('lets only owners and administrators reopen, with a reason, keeping the earlier sign-off on record', async () => {
      await as('pm').post(`/api/projects/${p.project.id}/reopen`).send({ reason: 'Warranty' }).expect(403);
      p = (await as('owner').post(`/api/projects/${p.project.id}/reopen`).send({ reason: 'Hinge adjustment under warranty' }).expect(200)).body as ProjectDetailResponse;
      expect(p.project).toMatchObject({ status: 'punch_list', completion: null });
      expect(p.events![0]).toMatchObject({ kind: 'reopened', details: { reason: 'Hinge adjustment under warranty', previousSignOff: { signedBy: 'Ana Lopez' } } });
      const audit = await db.sql<{ action: string }>(`SELECT action FROM audit_events WHERE action IN ('project.completed', 'project.reopened') ORDER BY id`);
      expect(audit.map((a) => a.action)).toEqual(['project.completed', 'project.reopened']);
    });

    it('keeps a complete, append-only trail of who did what', async () => {
      const kinds = new Set(p.events!.map((e) => e.kind));
      for (const k of ['created', 'member_added', 'task_added', 'task_updated', 'schedule_added', 'material_updated', 'change_order_sent', 'change_order_approved', 'change_order_rejected', 'payment_recorded', 'payment_voided', 'cost_recorded', 'cost_voided', 'budget_updated', 'update_posted', 'completed', 'reopened']) {
        expect(kinds, k).toContain(k);
      }
      expect(p.events!.every((e) => e.actor !== null)).toBe(true);
      const raw = await db.sql<{ ip: string | null }>(`SELECT host(ip) AS ip FROM project_events WHERE project_id = $1 LIMIT 1`, [p.project.id]);
      expect(raw[0]!.ip).toBeTruthy();
      await expect(db.sql(`UPDATE project_events SET details = '{}' WHERE project_id = $1`, [p.project.id])).rejects.toThrow(/append-only/);
    });
  });
});
