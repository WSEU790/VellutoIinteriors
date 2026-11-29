import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { BUDGET_RANGES, RENOVATION_TYPES, TIMELINES } from '@velluto/shared';
import { parseAttribution } from '../src/leads/schemas.js';
import { makeApp } from './helpers.js';

/**
 * Website intake checks that happen before anything is stored, and access
 * control for the staff endpoints. These need no database; the full flows
 * are in leads.integration.test.ts.
 */
export const validLead = {
  name: 'Jane Homeowner',
  email: 'Jane@Example.com',
  phone: '(561) 555-0142',
  location: 'Boca Raton, FL 33432',
  renovationType: RENOVATION_TYPES[0],
  budget: BUDGET_RANGES[1],
  timeline: TIMELINES[2],
  description: 'We would like a full kitchen remodel with custom walnut cabinetry.',
  consent: 'true',
};

function submit(app: Parameters<typeof request>[0], fields: Record<string, string>) {
  const req = request(app).post('/api/leads');
  for (const [k, v] of Object.entries(fields)) req.field(k, v);
  return req;
}

describe('POST /api/leads (website form) before storage', () => {
  it('returns field errors for invalid input', async () => {
    const { app, notified } = makeApp();
    const res = await submit(app, { ...validLead, email: 'not-an-email', phone: '123', consent: 'false' }).expect(422);
    expect(Object.keys(res.body.fieldErrors).sort()).toEqual(['consent', 'email', 'phone']);
    expect(notified).toHaveLength(0);
  });

  it('silently discards honeypot submissions', async () => {
    const { app, notified } = makeApp();
    const res = await submit(app, { ...validLead, website: 'http://spam.example' }).expect(201);
    expect(res.body.id).toBe('received');
    expect(notified).toHaveLength(0);
  });

  it('rejects uploads that are not real images', async () => {
    const { app } = makeApp();
    const res = await submit(app, validLead)
      .attach('images', Buffer.from('MZ fake executable payload'), { filename: 'photo.jpg', contentType: 'image/jpeg' })
      .expect(400);
    expect(res.body.fieldErrors.images).toMatch(/JPG, PNG, WEBP or HEIC/);
  });
});

describe('attribution parsing', () => {
  it('keeps known keys, trims and caps values, and drops everything else', () => {
    expect(
      parseAttribution(JSON.stringify({ utm_source: ' instagram ', utm_campaign: 'spring-kitchens', evil: '<script>', referrer: 'x'.repeat(500), gclid: 42 })),
    ).toEqual({ utm_source: 'instagram', utm_campaign: 'spring-kitchens', referrer: 'x'.repeat(300) });
  });

  it('never throws on malformed input', () => {
    for (const raw of [undefined, '', 'not json', '[]', 'null', '42', 'x'.repeat(5000)]) expect(parseAttribution(raw)).toEqual({});
  });
});

describe('staff lead and marketing endpoints without a session', () => {
  it.each([
    ['GET', '/api/leads'],
    ['GET', '/api/leads/summary'],
    ['GET', '/api/leads/assignees'],
    ['GET', `/api/leads/${crypto.randomUUID()}`],
    ['GET', `/api/leads/${crypto.randomUUID()}/attachments/${crypto.randomUUID()}`],
    ['GET', '/api/marketing/sources'],
    ['GET', '/api/marketing/campaigns'],
    ['GET', '/api/marketing/report'],
  ])('%s %s answers 401', async (_method, url) => {
    await request(makeApp().app).get(url).expect(401);
  });

  it('refuses cross-site writes before checking the session', async () => {
    const { app } = makeApp();
    await request(app).post('/api/leads/manual').send({ name: 'x' }).expect(403);
    await request(app).patch(`/api/leads/${crypto.randomUUID()}`).send({ status: 'won' }).expect(403);
    await request(app).post('/api/marketing/campaigns').send({}).expect(403);
  });

  it('no longer accepts the retired admin token', async () => {
    const res = await request(makeApp().app).get('/api/leads').set('Authorization', 'Bearer test-admin-token-0123456789abcdef0123456789abcdef');
    expect(res.status).toBe(401);
  });
});
