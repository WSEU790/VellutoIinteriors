import { existsSync } from 'node:fs';
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pino from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LeadDetailResponse, LeadListResponse, MarketingReport, Role } from '@velluto/shared';
import { createApp } from '../src/app.js';
import { importJsonLeads } from '../src/leads/importJson.js';
import { createTestDatabase, TEST_DATABASE_URL, type TestDatabase } from './db.js';
import { dbUp, recordingNotifier, servicesFor, testConfig } from './helpers.js';
import { validLead } from './leads.test.js';

if (!TEST_DATABASE_URL) console.warn('[leads.integration.test] TEST_DATABASE_URL is not set: skipping lead integration tests.');

const ORIGIN = 'http://test.local';
/** Smallest byte sequence the intake recognises as a JPEG. */
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]), Buffer.alloc(64, 7)]);

describe.skipIf(!TEST_DATABASE_URL)('leads and marketing (PostgreSQL)', () => {
  let db: TestDatabase;
  let storageDir: string;
  let app: ReturnType<typeof createApp>;
  let sent: ReturnType<typeof recordingNotifier>['sent'];
  let services: ReturnType<typeof servicesFor>;
  const people: Record<string, { agent: ReturnType<typeof request.agent>; id: string }> = {};

  const browser = () => request.agent(app).set('Origin', ORIGIN).set('Host', 'test.local');
  const sourceId = async (key: string) => (await db.sql<{ id: string }>('SELECT id FROM lead_sources WHERE key = $1', [key]))[0]!.id;

  function submitWebsiteLead(fields: Record<string, string>, opts: { attribution?: object; photo?: boolean } = {}) {
    const req = request(app).post('/api/leads');
    for (const [k, v] of Object.entries(fields)) req.field(k, v);
    if (opts.attribution) req.field('attribution', JSON.stringify(opts.attribution));
    if (opts.photo) req.attach('images', JPEG, { filename: 'kitchen-now.jpg', contentType: 'image/jpeg' });
    return req;
  }

  async function addPerson(key: string, role: Role) {
    const owner = people.owner!.agent;
    const created = await owner.post('/api/users').send({ email: `${key}@velluto.test`, fullName: `${key[0]!.toUpperCase()}${key.slice(1)} Person`, role }).expect(201);
    const agent = browser();
    await agent.post('/api/auth/setup/complete').send({ token: created.body.setupLink.token, password: `${key} likes walnut cabinets` }).expect(200);
    people[key] = { agent, id: created.body.user.id };
  }

  beforeAll(async () => {
    db = await createTestDatabase();
    storageDir = await mkdtemp(path.join(tmpdir(), 'velluto-storage-'));
    const config = testConfig({}, { storageDir });
    services = servicesFor(db.pool, config);
    const recorder = recordingNotifier();
    sent = recorder.sent;
    app = createApp({
      config,
      logger: pino({ level: 'silent' }),
      probeDatabase: dbUp,
      notifiers: [recorder.notifier],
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
  afterAll(async () => {
    await db?.cleanup();
    if (storageDir) await rm(storageDir, { recursive: true, force: true });
  });

  describe('website intake', () => {
    it('stores the lead with its photo, attribution and a timeline entry, and notifies', async () => {
      const res = await submitWebsiteLead(validLead, { photo: true, attribution: { utm_source: 'Instagram', utm_medium: 'social', landing_page: '/services' } }).expect(201);
      const { lead, activities } = (await people.owner!.agent.get(`/api/leads/${res.body.id}`).expect(200)).body as LeadDetailResponse;

      expect(lead).toMatchObject({ status: 'new', email: 'jane@example.com', service: validLead.renovationType, viaWebsite: true, owner: null, campaign: null });
      expect(lead.source.key).toBe('instagram'); // utm_source matched a source key
      expect(lead.attribution).toEqual({ utm_source: 'Instagram', utm_medium: 'social', landing_page: '/services' });
      expect(lead.attachments).toHaveLength(1);
      expect(activities.map((a) => [a.kind, a.details.via])).toEqual([['created', 'website']]);

      // The webhook payload keeps the original field names.
      const payload = sent.find((p) => p.id === res.body.id)!;
      expect(payload).toMatchObject({ source: 'instagram', renovationType: validLead.renovationType, estimateAmount: null, notes: [] });
      expect(payload.attachments[0]).not.toHaveProperty('storedName');
    });

    it('attributes leads to an active campaign by its code, and ignores unknown codes', async () => {
      const owner = people.owner!.agent;
      const fb = await sourceId('facebook');
      const campaign = await owner.post('/api/marketing/campaigns').send({ sourceId: fb, name: 'Spring Kitchens', spendCents: 150_000 }).expect(201);
      expect(campaign.body.code).toBe('spring-kitchens'); // generated from the name

      const matched = await submitWebsiteLead({ ...validLead, email: 'spring@example.com' }, { attribution: { utm_campaign: 'Spring-Kitchens', utm_source: 'instagram' } }).expect(201);
      const { lead } = (await owner.get(`/api/leads/${matched.body.id}`)).body as LeadDetailResponse;
      expect(lead.campaign?.name).toBe('Spring Kitchens');
      expect(lead.source.key).toBe('facebook'); // the campaign's source wins over utm_source

      const unknown = await submitWebsiteLead({ ...validLead, email: 'plain@example.com' }, { attribution: { utm_campaign: 'nope', utm_source: 'tiktok' } }).expect(201);
      const plain = (await owner.get(`/api/leads/${unknown.body.id}`)).body as LeadDetailResponse;
      expect(plain.lead.source.key).toBe('website');
      expect(plain.lead.campaign).toBeNull();
    });

    it('flags possible duplicates by email or phone', async () => {
      const again = await submitWebsiteLead({ ...validLead, email: 'JANE@example.com', phone: '561.555.0142' }).expect(201);
      const { possibleDuplicates } = (await people.owner!.agent.get(`/api/leads/${again.body.id}`)).body as LeadDetailResponse;
      expect(possibleDuplicates.map((d) => d.name)).toContain('Jane Homeowner');
    });
  });

  describe('photos', () => {
    it('are served only to staff who can read leads, as private images', async () => {
      const { items } = (await people.owner!.agent.get('/api/leads?status=all&q=jane%40example.com')).body as LeadListResponse;
      const withPhoto = items.find((l) => l.attachmentCount > 0)!;
      const { lead } = (await people.owner!.agent.get(`/api/leads/${withPhoto.id}`)).body as LeadDetailResponse;
      const url = `/api/leads/${lead.id}/attachments/${lead.attachments[0]!.id}`;

      const res = await people.pm!.agent.get(url).expect(200);
      expect(res.headers['content-type']).toBe('image/jpeg');
      expect(res.headers['cache-control']).toBe('private, max-age=300');
      expect(res.headers['content-disposition']).toContain('kitchen-now.jpg');
      expect(Buffer.compare(res.body as Buffer, JPEG)).toBe(0);

      await people.field!.agent.get(url).expect(403);
      await request(app).get(url).expect(401);
      await people.owner!.agent.get(`/api/leads/${lead.id}/attachments/${crypto.randomUUID()}`).expect(404);

      await unlink(path.join(storageDir, 'uploads', lead.id, (await db.sql<{ attachments: { storedName: string }[] }>('SELECT attachments FROM leads WHERE id = $1', [lead.id]))[0]!.attachments[0]!.storedName));
      await people.owner!.agent.get(url).expect(404);
    });
  });

  describe('staff entry and editing', () => {
    let leadId: string;

    it('creates a lead with the entering person as owner and the note on the timeline', async () => {
      const sales = people.sales!.agent;
      const bad = await sales.post('/api/leads/manual').send({ name: 'Walk In', sourceId: await sourceId('showroom') }).expect(422);
      expect(bad.body.fieldErrors.email).toMatch(/email address or a phone/);

      const res = await sales
        .post('/api/leads/manual')
        .send({ name: 'Walter Walkin', phone: '561-555-0199', sourceId: await sourceId('showroom'), service: 'Custom closets', note: 'Saw the walnut display' })
        .expect(201);
      const body = res.body as LeadDetailResponse;
      leadId = body.lead.id;
      expect(body.lead).toMatchObject({ viaWebsite: false, owner: { id: people.sales!.id }, createdBy: { id: people.sales!.id }, source: { key: 'showroom' } });
      expect(body.activities.map((a) => a.kind).sort()).toEqual(['created', 'note']);
    });

    it('only assigns leads to people who can work them', async () => {
      const owner = people.owner!.agent;
      const res = await owner.patch(`/api/leads/${leadId}`).send({ ownerUserId: people.field!.id }).expect(422);
      expect(res.body.fieldErrors.ownerUserId).toBeDefined();
      const assignees = (await owner.get('/api/leads/assignees').expect(200)).body.items.map((p: { id: string }) => p.id);
      expect(assignees).toContain(people.sales!.id);
      expect(assignees).not.toContain(people.field!.id);
      expect(assignees).not.toContain(people.pm!.id);
    });

    it('requires a reason when a lead is lost, and records every change on the timeline', async () => {
      const sales = people.sales!.agent;
      const noReason = await sales.patch(`/api/leads/${leadId}`).send({ status: 'lost' }).expect(422);
      expect(noReason.body.fieldErrors.lostReason).toBeDefined();

      await sales.patch(`/api/leads/${leadId}`).send({ status: 'contacted', ownerUserId: people.owner!.id, estimatedValueCents: 1_250_000, budget: '$10k' }).expect(200);
      const lost = (await sales.patch(`/api/leads/${leadId}`).send({ status: 'lost', lostReason: 'timing' }).expect(200)).body as LeadDetailResponse;
      expect(lost.lead).toMatchObject({ status: 'lost', lostReason: 'timing', estimatedValueCents: 1_250_000, owner: { id: people.owner!.id } });

      const kinds = lost.activities.map((a) => a.kind);
      expect(kinds.filter((k) => k === 'status_changed')).toHaveLength(2);
      expect(kinds).toContain('assigned');
      const updated = lost.activities.find((a) => a.kind === 'updated')!;
      expect(updated.details.changes).toMatchObject({ estimatedValueCents: { from: null, to: 1_250_000 }, budget: { from: null, to: '$10k' } });
      expect(updated.author?.id).toBe(people.sales!.id);

      const reopened = (await sales.patch(`/api/leads/${leadId}`).send({ status: 'contacted' }).expect(200)).body as LeadDetailResponse;
      expect(reopened.lead.lostReason).toBeNull();
    });

    it('keeps an email or phone, and keeps source and campaign consistent', async () => {
      const owner = people.owner!.agent;
      await owner.patch(`/api/leads/${leadId}`).send({ phone: null }).expect(422);

      const [campaign] = (await owner.get('/api/marketing/campaigns')).body.items;
      const withCampaign = (await owner.patch(`/api/leads/${leadId}`).send({ campaignId: campaign.id }).expect(200)).body as LeadDetailResponse;
      expect(withCampaign.lead.source.key).toBe('facebook'); // set from the campaign
      const mismatch = await owner.patch(`/api/leads/${leadId}`).send({ sourceId: await sourceId('referral'), campaignId: campaign.id }).expect(422);
      expect(mismatch.body.fieldErrors.campaignId).toMatch(/different source/);
      const moved = (await owner.patch(`/api/leads/${leadId}`).send({ sourceId: await sourceId('referral') }).expect(200)).body as LeadDetailResponse;
      expect(moved.lead).toMatchObject({ source: { key: 'referral' }, campaign: null }); // changing source drops the campaign
    });

    it('logs calls and notes newest first, but not in the future', async () => {
      const sales = people.sales!.agent;
      const yesterday = new Date(Date.now() - 86_400_000).toISOString();
      await sales.post(`/api/leads/${leadId}/activities`).send({ kind: 'call', body: 'Left a voicemail', occurredAt: yesterday }).expect(201);
      const res = (await sales.post(`/api/leads/${leadId}/activities`).send({ kind: 'note', body: 'Prefers texts' }).expect(201)).body as LeadDetailResponse;
      expect(res.activities[0]).toMatchObject({ kind: 'note', body: 'Prefers texts', author: { id: people.sales!.id } });
      const future = new Date(Date.now() + 86_400_000).toISOString();
      await sales.post(`/api/leads/${leadId}/activities`).send({ kind: 'call', body: 'Time travel', occurredAt: future }).expect(422);
      await sales.post(`/api/leads/${leadId}/activities`).send({ kind: 'status_changed', body: 'nope' }).expect(422);
    });

    it('lets project managers read but not change leads, and keeps field crew out', async () => {
      await people.pm!.agent.get(`/api/leads/${leadId}`).expect(200);
      await people.pm!.agent.patch(`/api/leads/${leadId}`).send({ status: 'won' }).expect(403);
      await people.field!.agent.get('/api/leads').expect(403);
      await people.books!.agent.get('/api/leads').expect(403);
    });
  });

  describe('inbox', () => {
    it('filters, searches, sorts and counts', async () => {
      const owner = people.owner!.agent;
      const followUp = await owner
        .post('/api/leads/manual')
        .send({ name: 'Fiona Followup', email: 'fiona@example.com', sourceId: await sourceId('referral'), nextFollowUpAt: new Date(Date.now() - 3_600_000).toISOString() })
        .expect(201);
      await owner
        .post('/api/leads/manual')
        .send({ name: 'Larry Later', email: 'larry@example.com', sourceId: await sourceId('referral'), ownerUserId: null, nextFollowUpAt: new Date(Date.now() + 3 * 86_400_000).toISOString() })
        .expect(201);

      const open = (await owner.get('/api/leads').expect(200)).body as LeadListResponse;
      expect(open.items.every((l) => ['new', 'contacted', 'consultation_scheduled', 'estimate_sent'].includes(l.status))).toBe(true);
      expect(open.counts.new).toBeGreaterThan(0);
      expect(Object.values(open.counts).reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(open.total);

      const due = (await owner.get('/api/leads?due=true').expect(200)).body as LeadListResponse;
      expect(due.items.map((l) => l.id)).toEqual([followUp.body.lead.id]);

      const mine = (await owner.get('/api/leads?owner=me').expect(200)).body as LeadListResponse;
      expect(mine.items.every((l) => l.owner?.id === people.owner!.id)).toBe(true);
      const unassigned = (await owner.get('/api/leads?owner=unassigned').expect(200)).body as LeadListResponse;
      expect(unassigned.items.map((l) => l.name)).toContain('Larry Later');

      const byPhone = (await owner.get('/api/leads?status=all&q=555-0199').expect(200)).body as LeadListResponse;
      expect(byPhone.items.map((l) => l.name)).toEqual(['Walter Walkin']);
      const wildcard = (await owner.get('/api/leads?status=all&q=%25').expect(200)).body as LeadListResponse;
      expect(wildcard.total).toBe(0); // "%" is searched literally, not as a wildcard

      const sorted = (await owner.get('/api/leads?sort=follow_up').expect(200)).body as LeadListResponse;
      expect(sorted.items[0]!.name).toBe('Fiona Followup');

      const page = (await owner.get('/api/leads?status=all&limit=2&offset=1').expect(200)).body as LeadListResponse;
      expect(page.items).toHaveLength(2);
      await owner.get('/api/leads?status=bogus').expect(422);
    });

    it('summarises the work waiting for the dashboard home', async () => {
      const summary = (await people.owner!.agent.get('/api/leads/summary').expect(200)).body;
      expect(summary).toMatchObject({ followUpsDue: 1 });
      expect(summary.new).toBeGreaterThanOrEqual(4);
      expect(summary.unassigned).toBeGreaterThanOrEqual(4);
      expect(summary.open).toBeGreaterThanOrEqual(summary.mine);
    });
  });

  describe('sources and campaigns', () => {
    it('manages sources; the website source stays active', async () => {
      const owner = people.owner!.agent;
      const list = (await owner.get('/api/marketing/sources').expect(200)).body.items;
      expect(list).toHaveLength(13);
      expect(list.find((s: { key: string }) => s.key === 'instagram').leadCount).toBeGreaterThan(0);

      const created = await owner.post('/api/marketing/sources').send({ name: 'Angi (Angie’s List)' }).expect(201);
      expect(created.body.key).toBe('angi_angie_s_list');
      await owner.post('/api/marketing/sources').send({ name: 'Again', key: 'angi_angie_s_list' }).expect(409);
      const website = list.find((s: { key: string }) => s.key === 'website');
      const res = await owner.patch(`/api/marketing/sources/${website.id}`).send({ active: false }).expect(422);
      expect(res.body.fieldErrors.active).toMatch(/website form/);
      await owner.patch(`/api/marketing/sources/${created.body.id}`).send({ active: false, name: 'Angi' }).expect(200);
    });

    it('validates campaigns and audits spend changes', async () => {
      const owner = people.owner!.agent;
      const ig = await sourceId('instagram');
      await owner.post('/api/marketing/campaigns').send({ sourceId: ig, name: 'Spring kitchens' }).expect(409); // same code as the Facebook one
      const bad = await owner.post('/api/marketing/campaigns').send({ sourceId: ig, name: 'Reels', startsOn: '2026-12-10', endsOn: '2026-12-01' }).expect(422);
      expect(bad.body.fieldErrors.endsOn).toBeDefined();
      const reels = await owner.post('/api/marketing/campaigns').send({ sourceId: ig, name: 'Reels', code: 'ig-reels', spendCents: 50_000 }).expect(201);
      await owner.patch(`/api/marketing/campaigns/${reels.body.id}`).send({ spendCents: 80_000 }).expect(200);
      const [event] = await db.sql<{ details: { changes: unknown } }>(`SELECT details FROM audit_events WHERE action = 'marketing.campaign_updated' ORDER BY id DESC LIMIT 1`);
      expect(event!.details.changes).toEqual({ spendCents: { from: 50_000, to: 80_000 } });
    });

    it('lets sales and bookkeepers read marketing, but only owners and administrators change it', async () => {
      await people.sales!.agent.get('/api/marketing/report').expect(200);
      await people.books!.agent.get('/api/marketing/campaigns').expect(200);
      await people.sales!.agent.post('/api/marketing/sources').send({ name: 'Nope' }).expect(403);
      await people.books!.agent.post('/api/marketing/campaigns').send({ name: 'Nope' }).expect(403);
      await people.field!.agent.get('/api/marketing/report').expect(403);
      // Lead readers may list sources and campaigns (to show and filter leads), not the report.
      await people.pm!.agent.get('/api/marketing/sources').expect(200);
      await people.pm!.agent.get('/api/marketing/campaigns').expect(200);
      await people.pm!.agent.get('/api/marketing/report').expect(403);
      await people.field!.agent.get('/api/marketing/sources').expect(403);
    });
  });

  describe('marketing report', () => {
    it('counts leads, wins and value by source, and cost and return by campaign', async () => {
      const owner = people.owner!.agent;
      const [spring] = ((await owner.get('/api/marketing/campaigns')).body.items as { id: string; name: string }[]).filter((c) => c.name === 'Spring Kitchens');
      // Two more website leads for the Spring campaign: one won ($30,000), one archived (excluded).
      for (const email of ['won@example.com', 'spam@example.com']) {
        await submitWebsiteLead({ ...validLead, email }, { attribution: { utm_campaign: 'spring-kitchens' } }).expect(201);
      }
      const leads = ((await owner.get('/api/leads?status=all&campaign=' + spring!.id)).body as LeadListResponse).items;
      const won = leads.find((l) => l.email === 'won@example.com')!;
      const spam = leads.find((l) => l.email === 'spam@example.com')!;
      await owner.patch(`/api/leads/${won.id}`).send({ status: 'won', estimatedValueCents: 3_000_000 }).expect(200);
      await owner.patch(`/api/leads/${spam.id}`).send({ status: 'archived' }).expect(200);

      const report = (await owner.get('/api/marketing/report').expect(200)).body as MarketingReport;
      expect(report.to >= report.from).toBe(true);
      const row = report.campaigns.find((c) => c.campaign.id === spring!.id)!;
      // Spring has 2 counted leads (the original + "won"); the archived one is excluded.
      expect(row).toMatchObject({ leads: 2, won: 1, lost: 0, wonValueCents: 3_000_000, spendCents: 150_000, costPerLeadCents: 75_000 });
      expect(row.returnOnSpend).toBe(20);
      const fb = report.sources.find((s) => s.source.key === 'facebook')!;
      expect(fb).toMatchObject({ leads: 2, won: 1, winRate: 1 });

      const empty = (await owner.get('/api/marketing/report?from=2020-01-01&to=2020-01-31').expect(200)).body as MarketingReport;
      expect(empty.sources.every((s) => s.leads === 0)).toBe(true);
      await owner.get('/api/marketing/report?from=2026-12-31&to=2026-01-01').expect(422);
    });
  });

  describe('importing JSON-file leads', () => {
    it('imports once, keeps ids and notes, and skips on re-run', async () => {
      const dir = await mkdtemp(path.join(tmpdir(), 'velluto-json-leads-'));
      const legacy = {
        id: crypto.randomUUID(),
        createdAt: '2026-10-01T12:00:00.000Z',
        status: 'estimate_sent',
        source: 'website',
        name: 'Jason Json',
        email: 'Jason@Example.com',
        phone: '305-555-0111',
        location: 'Miami',
        renovationType: 'Bathroom Renovations',
        budget: 'Under $50,000',
        timeline: 'Within 3 months',
        description: 'Primary bath',
        consentAt: '2026-10-01T12:00:00.000Z',
        attachments: [],
        estimateAmount: 41999.99,
        notes: [{ at: '2026-10-02T09:00:00.000Z', text: 'Booked a visit' }],
        meta: {},
      };
      await writeFile(path.join(dir, `${legacy.id}.json`), JSON.stringify(legacy));
      await writeFile(path.join(dir, 'broken.json'), '{ not json');

      const first = await importJsonLeads(db.pool, dir);
      expect(first.failed).toEqual([{ file: 'broken.json', reason: expect.any(String) }]);
      expect(first).toMatchObject({ imported: 1, skipped: 0 });
      expect(first.failed.map((f) => f.file)).toEqual(['broken.json']);
      expect(await importJsonLeads(db.pool, dir)).toMatchObject({ imported: 0, skipped: 1 });

      const { lead, activities } = (await people.owner!.agent.get(`/api/leads/${legacy.id}`).expect(200)).body as LeadDetailResponse;
      expect(lead).toMatchObject({ name: 'Jason Json', email: 'jason@example.com', status: 'estimate_sent', estimatedValueCents: 4_199_999, source: { key: 'website' } });
      expect(activities.map((a) => [a.kind, a.body])).toEqual([
        ['note', 'Booked a visit'],
        ['created', null],
      ]);
      await rm(dir, { recursive: true, force: true });
      expect(existsSync(dir)).toBe(false);
    });
  });
});
