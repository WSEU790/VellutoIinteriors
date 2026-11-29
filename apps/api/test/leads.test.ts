import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { BUDGET_RANGES, RENOVATION_TYPES, TIMELINES } from '@velluto/shared';
import { makeApp } from './helpers.js';

/**
 * Regression tests for the existing website lead intake, which must keep
 * working unchanged through the monorepo move.
 */
const valid = {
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

const auth = () => `Bearer ${process.env.ADMIN_API_TOKEN}`;

describe('POST /api/leads', () => {
  it('stores a valid consultation request and notifies', async () => {
    const { app, leadRepository, notified } = makeApp();
    const res = await submit(app, valid).expect(201);
    expect(res.body).toEqual({ id: expect.any(String), receivedAt: expect.any(String) });

    const stored = await leadRepository.get(res.body.id);
    expect(stored).toMatchObject({ status: 'new', source: 'website', email: 'jane@example.com', name: 'Jane Homeowner', attachments: [] });
    expect(notified.map((l) => l.id)).toEqual([res.body.id]);
  });

  it('returns field errors for invalid input', async () => {
    const { app, leadRepository } = makeApp();
    const res = await submit(app, { ...valid, email: 'not-an-email', phone: '123', consent: 'false' }).expect(422);
    expect(Object.keys(res.body.fieldErrors).sort()).toEqual(['consent', 'email', 'phone']);
    expect(leadRepository.leads.size).toBe(0);
  });

  it('silently discards honeypot submissions', async () => {
    const { app, leadRepository } = makeApp();
    const res = await submit(app, { ...valid, website: 'http://spam.example' }).expect(201);
    expect(res.body.id).toBe('received');
    expect(leadRepository.leads.size).toBe(0);
  });

  it('rejects uploads that are not real images', async () => {
    const { app } = makeApp();
    const req = submit(app, valid).attach('images', Buffer.from('MZ fake executable'), { filename: 'photo.jpg', contentType: 'image/jpeg' });
    const res = await req.expect(400);
    expect(res.body.fieldErrors.images).toMatch(/JPG, PNG, WEBP or HEIC/);
  });
});

describe('admin lead endpoints (interim bearer token)', () => {
  it('require the admin token', async () => {
    const { app } = makeApp();
    await request(app).get('/api/leads').expect(401);
    await request(app).get('/api/leads').set('Authorization', 'Bearer wrong').expect(401);
    await request(app).get('/api/leads').set('Authorization', auth()).expect(200);
  });

  it('list, read and update leads', async () => {
    const { app } = makeApp();
    const { body: created } = await submit(app, valid).expect(201);

    const list = await request(app).get('/api/leads?status=new').set('Authorization', auth()).expect(200);
    expect(list.body.total).toBe(1);

    const patched = await request(app)
      .patch(`/api/leads/${created.id}`)
      .set('Authorization', auth())
      .send({ status: 'contacted', note: 'Called back, site visit next week' })
      .expect(200);
    expect(patched.body.status).toBe('contacted');
    expect(patched.body.notes).toHaveLength(1);

    await request(app).get('/api/leads/not-a-uuid').set('Authorization', auth()).expect(404);
    await request(app).patch(`/api/leads/${created.id}`).set('Authorization', auth()).send({ status: 'bogus' }).expect(422);
  });
});
