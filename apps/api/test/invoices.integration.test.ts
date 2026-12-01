import pino from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  BillingSettings,
  ChangeOrderDetail,
  CustomerStatement,
  EstimateDetailResponse,
  EstimateVersionDetail,
  InvoiceDetail,
  InvoiceListResponse,
  LeadDetailResponse,
  PaymentListItem,
  PaymentListResponse,
  ProjectDetailResponse,
  ReceivablesSummary,
  Role,
} from '@velluto/shared';
import { createApp } from '../src/app.js';
import { createTestDatabase, TEST_DATABASE_URL, type TestDatabase } from './db.js';
import { dbUp, servicesFor, testConfig } from './helpers.js';

if (!TEST_DATABASE_URL) console.warn('[invoices.integration.test] TEST_DATABASE_URL is not set: skipping invoice integration tests.');

const ORIGIN = 'http://test.local';
const squash = (s: string) => s.replace(/\s+/g, '').toLowerCase();

async function pdfText(buffer: Buffer): Promise<string> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(buffer), useSystemFonts: false, verbosity: 0 });
  const doc = await task.promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) pages.push((await (await doc.getPage(i)).getTextContent()).items.map((it) => ('str' in it ? it.str : '')).join(' '));
  await task.destroy();
  return pages.join('\n');
}

// One taxable line of $10,000 at 7%: $10,700, billed 30% / 40% / balance.
const TOTAL = 1_070_000;
const DEPOSIT = 321_000;
const PROGRESS = 428_000;
const FINAL = TOTAL - DEPOSIT - PROGRESS;

describe.skipIf(!TEST_DATABASE_URL)('invoices, allocations, receipts and statements (PostgreSQL)', () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  const people: Record<string, { agent: ReturnType<typeof request.agent>; id: string }> = {};
  const browser = () => request.agent(app).set('Origin', ORIGIN).set('Host', 'test.local');
  const as = (key: string) => people[key]!.agent;
  const today = async () => (await db.sql<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'America/New_York')::date, 'YYYY-MM-DD') AS d`))[0]!.d;
  const daysAgo = async (n: number) => (await db.sql<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'America/New_York')::date - $1::int, 'YYYY-MM-DD') AS d`, [n]))[0]!.d;
  const binary = (r: request.Test) =>
    r.buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });

  async function addPerson(key: string, role: Role) {
    const created = await as('owner').post('/api/users').send({ email: `${key}@velluto.test`, fullName: `${key[0]!.toUpperCase()}${key.slice(1)} Person`, role }).expect(201);
    const agent = browser();
    await agent.post('/api/auth/setup/complete').send({ token: created.body.setupLink.token, password: `${key} likes walnut cabinets` }).expect(200);
    people[key] = { agent, id: created.body.user.id };
  }

  /** A project from an accepted estimate, with the standard 30/40/balance schedule. */
  async function project(name: string, email: string): Promise<ProjectDetailResponse> {
    const source = (await db.sql<{ id: string }>(`SELECT id FROM lead_sources WHERE key = 'referral'`))[0]!.id;
    const lead = (await as('owner').post('/api/leads/manual').send({ name, email, sourceId: source }).expect(201)).body as LeadDetailResponse;
    const conv = (await as('owner').post(`/api/leads/${lead.lead.id}/convert`).send({ customer: { name, email }, property: { addressLine1: '12 Ocean Ave', city: 'Delray Beach', postalCode: '33483' }, opportunity: { title: `Kitchen, ${name}` } }).expect(200))
      .body as LeadDetailResponse;
    const est = ((await as('owner').post('/api/estimates').send({ opportunityId: conv.lead.opportunity!.id }).expect(201)).body as EstimateDetailResponse).estimate;
    const v1 = (await as('owner').get(`/api/estimates/${est.id}/versions/1`).expect(200)).body as EstimateVersionDetail;
    await as('owner')
      .put(`/api/estimates/${est.id}/draft`)
      .send({
        title: 'Kitchen', introduction: null, terms: 'Sample terms.', propertyId: v1.content.propertyId, validUntil: '2030-06-30', taxRateBp: 700,
        discount: { kind: 'none', value: 0, label: '' },
        sections: [{ kind: 'included', title: 'Cabinetry', description: null, lines: [{ kind: 'material', catalogItemId: null, name: 'Walnut cabinetry', description: null, quantity: '1', unit: 'lot', unitPriceCents: 1_000_000, taxable: true, selected: true }] }],
        payments: [
          { kind: 'deposit', label: 'Deposit', due: 'On acceptance', percentBp: 3000, amountCents: null },
          { kind: 'progress', label: 'Cabinet delivery', due: 'On delivery', percentBp: 4000, amountCents: null },
          { kind: 'final', label: 'Final payment', due: 'On completion', percentBp: null, amountCents: null },
        ],
      })
      .expect(200);
    await as('owner').post(`/api/estimates/${est.id}/issue`).send({}).expect(200);
    await as('owner').post(`/api/estimates/${est.id}/accept`).send({ version: 1, signerName: name, method: 'signed_proposal', selectedLineIds: [] }).expect(200);
    return (await as('owner').post('/api/projects').send({ estimateId: est.id }).expect(201)).body as ProjectDetailResponse;
  }

  const getInvoice = (id: string) => as('books').get(`/api/invoices/${id}`).expect(200).then((r) => r.body as InvoiceDetail);
  const getProject = (id: string) => as('books').get(`/api/projects/${id}`).expect(200).then((r) => r.body as ProjectDetailResponse);

  beforeAll(async () => {
    db = await createTestDatabase();
    const config = testConfig();
    const services = servicesFor(db.pool, config);
    app = createApp({ config, logger: pino({ level: 'silent' }), probeDatabase: dbUp, notifiers: [], ...services, authRateLimits: { login: 1000, setup: 1000, password: 1000 }, version: 'test' });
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

  let p: ProjectDetailResponse;
  let deposit: InvoiceDetail;

  describe('drafting and issuing', () => {
    it('drafts the next billing item for the people who issue invoices; others only read', async () => {
      p = await project('Ana Lopez', 'ana@example.com');
      await as('pm').post(`/api/projects/${p.project.id}/invoices`).send({}).expect(403);
      await as('sales').post(`/api/projects/${p.project.id}/invoices`).send({}).expect(403);
      await as('field').get('/api/invoices').expect(403);
      deposit = (await as('books').post(`/api/projects/${p.project.id}/invoices`).send({}).expect(201)).body as InvoiceDetail;
      expect(deposit).toMatchObject({ number: null, kind: 'deposit', status: 'draft', totalCents: DEPOSIT, balance: { state: 'draft' }, problems: [] });
      expect(deposit.lines).toEqual([expect.objectContaining({ description: 'Deposit', amountCents: DEPOSIT })]);
      expect(deposit.billTo).toMatchObject({ name: 'Ana Lopez', address: expect.stringContaining('12 Ocean Ave') });
      expect(deposit.contract).toMatchObject({ revisedContractCents: TOTAL, invoicedCents: 0, notInvoicedCents: TOTAL, contractTaxCents: 70_000 });
      expect(((await as('pm').get('/api/invoices?status=draft').expect(200)).body as InvoiceListResponse).items.map((i) => i.id)).toEqual([deposit.id]);
      // Never more than the billing item.
      const tooMuch = await as('books').put(`/api/invoices/${deposit.id}`).send({ lines: [{ paymentItemId: deposit.lines[0]!.paymentItemId, description: 'Deposit', amountCents: DEPOSIT + 1 }] }).expect(422);
      expect(Object.values(tooMuch.body.fieldErrors)[0]).toMatch(/Bill at most 3210.00 of "Deposit"/);
    });

    it('issues with the next number, due on receipt until terms are set, and freezes the invoice', async () => {
      const day = await today();
      deposit = (await as('books').post(`/api/invoices/${deposit.id}/issue`).send({}).expect(200)).body as InvoiceDetail;
      expect(deposit).toMatchObject({ number: 1001, status: 'issued', issueDate: day, dueDate: day, balance: { state: 'open', balanceCents: DEPOSIT }, issuedBy: { id: people.books!.id } });
      await as('books').put(`/api/invoices/${deposit.id}`).send({ lines: [{ paymentItemId: deposit.lines[0]!.paymentItemId, description: 'x', amountCents: 1 }] }).expect(409);
      await expect(db.sql(`UPDATE invoices SET total_cents = 1 WHERE id = $1`, [deposit.id])).rejects.toThrow(/was issued and cannot be changed/);
      await expect(db.sql(`UPDATE invoice_lines SET amount_cents = 1 WHERE invoice_id = $1`, [deposit.id])).rejects.toThrow(/cannot change/);
      await expect(db.sql(`DELETE FROM invoices WHERE id = $1`, [deposit.id])).rejects.toThrow(/kept on record/);
      // The deposit can't be invoiced again.
      const again = await as('books').post(`/api/projects/${p.project.id}/invoices`).send({ paymentItemIds: [deposit.lines[0]!.paymentItemId] }).expect(422);
      expect(again.body.fieldErrors.paymentItemIds).toMatch(/already been invoiced in full/);
      const pr = await getProject(p.project.id);
      expect(pr.paymentItems!.find((i) => i.kind === 'deposit')).toMatchObject({ invoicedCents: DEPOSIT, invoiceNumbers: [1001] });
      expect(pr.invoices!.map((i) => i.number)).toEqual([1001]);
      expect(pr.events![0]).toMatchObject({ kind: 'invoice_issued', details: { invoice: 'INV-1001', totalCents: DEPOSIT } });
      const audit = await db.sql<{ action: string }>(`SELECT action FROM audit_events WHERE action = 'invoice.issued'`);
      expect(audit).toHaveLength(1);
    });

    it('refuses a second issued invoice for the same item, without losing a number', async () => {
      const progressItem = p.paymentItems!.find((i) => i.kind === 'progress')!.id;
      const a = (await as('books').post(`/api/projects/${p.project.id}/invoices`).send({ paymentItemIds: [progressItem] }).expect(201)).body as InvoiceDetail;
      const b = (await as('books').post(`/api/projects/${p.project.id}/invoices`).send({ paymentItemIds: [progressItem] }).expect(201)).body as InvoiceDetail;
      await as('books').put(`/api/invoices/${a.id}`).send({ lines: [{ paymentItemId: progressItem, description: 'Cabinet delivery, first half', amountCents: 200_000 }] }).expect(200);
      const first = (await as('books').post(`/api/invoices/${a.id}/issue`).send({}).expect(200)).body as InvoiceDetail;
      expect(first.number).toBe(1002);
      // b still bills the whole progress payment: issuing it now would bill more than the item.
      const refused = await as('books').post(`/api/invoices/${b.id}/issue`).send({}).expect(422);
      expect(refused.body.error).toMatch(/only 2280.00 left to invoice/);
      await as('books').post(`/api/invoices/${b.id}/void`).send({ reason: 'Replaced by INV-1002' }).expect(200);
      const second = (await as('books').post(`/api/projects/${p.project.id}/invoices`).send({ paymentItemIds: [progressItem] }).expect(201)).body as InvoiceDetail;
      expect(second.lines[0]!.amountCents).toBe(PROGRESS - 200_000);
      expect(((await as('books').post(`/api/invoices/${second.id}/issue`).send({}).expect(200)).body as InvoiceDetail).number).toBe(1003);
      const voided = await getInvoice(b.id);
      expect(voided).toMatchObject({ status: 'void', number: null, voidReason: 'Replaced by INV-1002' });
    });
  });

  describe('payments and allocation', () => {
    it('applies a payment to the invoice it pays, numbers the receipt, and keeps the schedule in step', async () => {
      await as('pm').post(`/api/projects/${p.project.id}/payments`).send({ invoiceId: deposit.id, receivedOn: await today(), amountCents: DEPOSIT, method: 'check' }).expect(403);
      const pr = (await as('books').post(`/api/projects/${p.project.id}/payments`).send({ invoiceId: deposit.id, receivedOn: await today(), amountCents: DEPOSIT, method: 'check', reference: 'Check 1042' }).expect(200))
        .body as ProjectDetailResponse;
      const pay = pr.payments!.at(-1)!;
      expect(pay).toMatchObject({ receiptNumber: 1001, allocatedCents: DEPOSIT });
      expect(pay.paymentItemId).toBe(deposit.lines[0]!.paymentItemId);
      expect(pr.invoices!.find((i) => i.number === 1001)!.balance).toMatchObject({ state: 'paid', balanceCents: 0 });
      expect(pr.paymentItems!.find((i) => i.kind === 'deposit')!.state.status).toBe('paid');
      expect(pr.reconciliation).toMatchObject({ paidCents: DEPOSIT, outstandingCents: TOTAL - DEPOSIT });
      expect((await getInvoice(deposit.id)).allocations).toEqual([expect.objectContaining({ receiptNumber: 1001, amountCents: DEPOSIT })]);
    });

    it('applies payments without an invoice to the oldest open invoices, and keeps any rest as credit', async () => {
      // INV-1002 (2,000.00) and INV-1003 (2,280.00) are open; 5,000.00 arrives.
      const pr = (await as('books').post(`/api/projects/${p.project.id}/payments`).send({ receivedOn: await today(), amountCents: 500_000, method: 'wire' }).expect(200)).body as ProjectDetailResponse;
      const pay = pr.payments!.at(-1)!;
      expect(pay).toMatchObject({ receiptNumber: 1002, allocatedCents: 428_000 });
      const list = (await as('books').get(`/api/payments?project=${p.project.id}`).expect(200)).body as PaymentListResponse;
      const wire = list.items.find((x) => x.id === pay.id)!;
      expect(wire).toMatchObject({ allocatedCents: 428_000, unallocatedCents: 72_000 });
      expect(wire.allocations.map((a) => [a.invoiceNumber, a.amountCents])).toEqual([
        [1002, 200_000],
        [1003, 228_000],
      ]);
      expect(((await as('books').get('/api/payments?unallocated=true').expect(200)).body as PaymentListResponse).items.map((x) => x.id)).toEqual([pay.id]);
    });

    it('applies credit already received when the next invoice is issued', async () => {
      const finalInv = (await as('books').post(`/api/projects/${p.project.id}/invoices`).send({ final: true }).expect(201)).body as InvoiceDetail;
      expect(finalInv).toMatchObject({ kind: 'final', totalCents: FINAL });
      const issued = (await as('books').post(`/api/invoices/${finalInv.id}/issue`).send({}).expect(200)).body as InvoiceDetail;
      expect(issued).toMatchObject({ number: 1004, balance: { state: 'partly_paid', paidCents: 72_000, balanceCents: FINAL - 72_000 } });
      expect(issued.events.map((e) => e.kind)).toEqual(['allocation_added', 'issued', 'created']);
      expect(issued.contract).toMatchObject({ invoicedCents: TOTAL, notInvoicedCents: 0, paidCents: DEPOSIT + 500_000, outstandingCents: FINAL - 72_000 });
      // Everything is invoiced: nothing left to draft.
      const none = await as('books').post(`/api/projects/${p.project.id}/invoices`).send({}).expect(409);
      expect(none.body.error).toMatch(/Everything on P-1001's billing schedule has been invoiced/);
    });

    it('moves credit between invoices by hand, on record', async () => {
      const pr = await getProject(p.project.id);
      const wire = pr.payments!.find((x) => x.receiptNumber === 1002)!;
      const list = (await as('books').get(`/api/payments/${wire.id}`).expect(200)).body as PaymentListItem;
      const onFinal = list.allocations.find((a) => a.invoiceNumber === 1004)!;
      await as('pm').post(`/api/payments/${wire.id}/allocations/${onFinal.allocationId}/void`).send({ reason: 'x' }).expect(403);
      let after = (await as('books').post(`/api/payments/${wire.id}/allocations/${onFinal.allocationId}/void`).send({ reason: 'Customer asked to hold it' }).expect(200)).body as PaymentListItem;
      expect(after.unallocatedCents).toBe(72_000);
      const finalId = pr.invoices!.find((i) => i.number === 1004)!.id;
      await as('books').post(`/api/payments/${wire.id}/allocations`).send({ invoiceId: finalId, amountCents: 72_001 }).expect(422);
      after = (await as('books').post(`/api/payments/${wire.id}/allocations`).send({ invoiceId: finalId }).expect(200)).body as PaymentListItem;
      expect(after).toMatchObject({ unallocatedCents: 0, allocatedCents: 500_000 });
      await expect(db.sql(`UPDATE payment_allocations SET amount_cents = 1 WHERE payment_id = $1 AND voided_at IS NULL`, [wire.id])).rejects.toThrow(/can only be voided/);
      const audit = await db.sql<{ action: string }>(`SELECT action FROM audit_events WHERE action LIKE 'payment.%' ORDER BY id`);
      expect(audit.map((a) => a.action)).toEqual(['payment.unallocated', 'payment.allocated']);
    });

    it('voiding a payment or an invoice releases the allocations, so nothing is counted twice', async () => {
      const pr = await getProject(p.project.id);
      const wire = pr.payments!.find((x) => x.receiptNumber === 1002)!;
      let after = (await as('books').post(`/api/projects/${p.project.id}/payments/${wire.id}/void`).send({ reason: 'Wire recalled' }).expect(200)).body as ProjectDetailResponse;
      expect(after.invoices!.filter((i) => i.status === 'issued').map((i) => [i.number, i.balance.state])).toEqual([
        [1001, 'paid'],
        [1002, 'open'],
        [1003, 'open'],
        [1004, 'open'],
      ]);
      expect(after.reconciliation!.paidCents).toBe(DEPOSIT);
      // Voiding the deposit invoice gives its payment back as credit.
      after = (await as('books').post(`/api/invoices/${deposit.id}/void`).send({ reason: 'Issued to the wrong address' }).expect(200)).body ? await getProject(p.project.id) : after;
      const depositPayment = after.payments!.find((x) => x.receiptNumber === 1001)!;
      expect(depositPayment.allocatedCents).toBe(0);
      expect((await getInvoice(deposit.id))).toMatchObject({ status: 'void', number: 1001, balance: { balanceCents: 0 } });
      expect(after.paymentItems!.find((i) => i.kind === 'deposit')).toMatchObject({ invoicedCents: 0, invoiceNumbers: [] });
      // Reissued: the credit lands on the new invoice, with the next number.
      const redo = (await as('books').post(`/api/projects/${p.project.id}/invoices`).send({}).expect(201)).body as InvoiceDetail;
      const reissued = (await as('books').post(`/api/invoices/${redo.id}/issue`).send({}).expect(200)).body as InvoiceDetail;
      expect(reissued).toMatchObject({ number: 1005, kind: 'deposit', balance: { state: 'paid' } });
      const audit = await db.sql<{ action: string }>(`SELECT action FROM audit_events WHERE action = 'invoice.voided'`);
      expect(audit).toHaveLength(1);
    });
  });

  describe('change orders, overdue invoices and receivables', () => {
    let p2: ProjectDetailResponse;
    it('bills a change order on its own invoice and puts a credit on the final invoice', async () => {
      p2 = await project('Ben Ortiz', 'ben@example.com');
      const co = async (title: string, price: number, billing: 'on_approval' | 'with_final') => {
        const c = (await as('owner').post(`/api/projects/${p2.project.id}/change-orders`).send({ title }).expect(201)).body as ChangeOrderDetail;
        await as('owner')
          .put(`/api/projects/${p2.project.id}/change-orders/${c.number}`)
          .send({ title, reason: 'Requested.', scheduleImpactDays: 0, taxRateBp: 0, billing, lines: [{ kind: 'custom', name: title, description: null, quantity: '1', unit: 'lot', unitPriceCents: price, taxable: false }] })
          .expect(200);
        await as('owner').post(`/api/projects/${p2.project.id}/change-orders/${c.number}/send`).send({}).expect(200);
        await as('owner').post(`/api/projects/${p2.project.id}/change-orders/${c.number}/approve`).send({ signerName: 'Ben Ortiz', method: 'email' }).expect(200);
      };
      await co('Wine fridge', 250_000, 'on_approval');
      await co('Island credit', -100_000, 'on_approval');
      const pr = await getProject(p2.project.id);
      const coItem = pr.paymentItems!.find((i) => i.label.includes('Wine fridge'))!;
      // Choosing automatically takes what is due now: the deposit, then the change order
      // billed on approval, ahead of the progress payment that isn't due yet.
      const auto1 = (await as('books').post(`/api/projects/${p2.project.id}/invoices`).send({}).expect(201)).body as InvoiceDetail;
      const auto2 = (await as('books').post(`/api/projects/${p2.project.id}/invoices`).send({}).expect(201)).body as InvoiceDetail;
      expect([auto1.lines.map((l) => l.paymentItemId), auto2.lines.map((l) => l.paymentItemId)]).toEqual([[pr.paymentItems![0]!.id], [coItem.id]]);
      for (const d of [auto1, auto2]) await as('books').post(`/api/invoices/${d.id}/void`).send({ reason: 'Drafted to check the order' }).expect(200);
      const coInv = (await as('books').post(`/api/projects/${p2.project.id}/invoices`).send({ paymentItemIds: [coItem.id] }).expect(201)).body as InvoiceDetail;
      expect(coInv).toMatchObject({ kind: 'change_order', totalCents: 250_000 });
      const fin = (await as('books').post(`/api/projects/${p2.project.id}/invoices`).send({ final: true }).expect(201)).body as InvoiceDetail;
      expect(fin.lines.map((l) => l.amountCents)).toEqual([DEPOSIT, PROGRESS, FINAL, -100_000]);
      expect(fin.totalCents).toBe(TOTAL - 100_000);
      // A draft can't be all credit.
      const credit = pr.paymentItems!.find((i) => i.amountCents < 0)!;
      const onlyCredit = (await as('books').post(`/api/projects/${p2.project.id}/invoices`).send({ paymentItemIds: [credit.id] }).expect(201)).body as InvoiceDetail;
      expect(onlyCredit.problems).toContain('The credits are larger than the charges. Add the charge they apply to.');
      await as('books').post(`/api/invoices/${onlyCredit.id}/issue`).send({}).expect(422);
      await as('books').post(`/api/invoices/${onlyCredit.id}/void`).send({ reason: 'Not needed' }).expect(200);
      // Issue both, backdated so they are overdue.
      await as('books').post(`/api/invoices/${coInv.id}/issue`).send({ issueDate: await daysAgo(40), dueDate: await daysAgo(35) }).expect(200);
      await as('books').post(`/api/invoices/${fin.id}/issue`).send({ issueDate: await daysAgo(10), dueDate: await daysAgo(3) }).expect(200);
      await as('books').post(`/api/invoices/${fin.id}/issue`).send({}).expect(409);
      const after = await getProject(p2.project.id);
      // Contract = billing schedule = invoiced.
      expect(after.reconciliation!.revisedContractCents).toBe(TOTAL + 150_000);
      expect(after.invoices!.filter((i) => i.status === 'issued').reduce((a, i) => a + i.totalCents, 0)).toBe(TOTAL + 150_000);
    });

    it('tracks overdue invoices and receivables by age', async () => {
      const overdue = (await as('sales').get('/api/invoices?status=overdue').expect(200)).body as InvoiceListResponse;
      expect(overdue.items.map((i) => [i.customer.name, i.balance.state, i.balance.daysOverdue])).toEqual([
        ['Ben Ortiz', 'overdue', 35],
        ['Ben Ortiz', 'overdue', 3],
      ]);
      const summary = (await as('pm').get('/api/invoices/summary').expect(200)).body as ReceivablesSummary;
      expect(summary.aging).toMatchObject({ days_31_60: 250_000, days_1_30: TOTAL - 100_000 });
      expect(summary.overdueCents).toBe(250_000 + TOTAL - 100_000);
      expect(summary.customers[0]).toMatchObject({ customer: { name: 'Ben Ortiz' }, overdueCents: summary.overdueCents });
      // Ana's account: invoices 1002–1005 less 3,210 paid.
      const ana = summary.customers.find((c) => c.customer.name === 'Ana Lopez')!;
      expect(ana.receivableCents).toBe(PROGRESS + FINAL);
    });
  });

  describe('statements and documents', () => {
    it('builds a customer statement that reconciles with invoices and payments', async () => {
      await as('field').get(`/api/customers/${p.project.customer.id}/statement`).expect(403);
      const s = (await as('sales').get(`/api/customers/${p.project.customer.id}/statement`).expect(200)).body as CustomerStatement;
      expect(s.openingBalanceCents).toBe(0);
      expect(s.entries.map((e) => e.reference)).toEqual(['INV-1002', 'INV-1003', 'INV-1004', 'INV-1005', 'RCT-1001']);
      // Invoices 1002–1005 = 10,700.00 billed; 3,210.00 paid (the recalled wire doesn't count).
      expect(s).toMatchObject({ invoicedCents: TOTAL, paidCents: DEPOSIT, closingBalanceCents: TOTAL - DEPOSIT, unallocatedCreditCents: 0 });
      expect(s.openInvoices.reduce((a, i) => a + i.balanceCents, 0) - s.unallocatedCreditCents).toBe(s.closingBalanceCents);
      expect(s.projects).toEqual([expect.objectContaining({ number: 1001, revisedContractCents: TOTAL, invoicedCents: TOTAL, paidCents: DEPOSIT })]);
    });

    it('prints invoices, receipts and statements, recording each', async () => {
      const pr = await getProject(p.project.id);
      const inv = pr.invoices!.find((i) => i.number === 1004)!;
      const res = await binary(as('pm').get(`/api/invoices/${inv.id}/pdf`)).expect(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['content-disposition']).toContain('Velluto-Invoice-INV-1004.pdf');
      const text = squash(await pdfText(res.body as Buffer));
      for (const phrase of ['Final invoice', 'INV-1004', 'Bill to', 'Ana Lopez', 'Final payment', 'Balance due', '$3,210.00', 'Revised contract', '$10,700.00', 'contract tax $700.00']) expect(text, phrase).toContain(squash(phrase));
      expect((await getInvoice(inv.id)).events[0]).toMatchObject({ kind: 'pdf_generated', actor: { id: people.pm!.id } });

      const voided = await binary(as('books').get(`/api/invoices/${deposit.id}/pdf`)).expect(200);
      expect(voided.headers['content-disposition']).toContain('INV-1001-VOID.pdf');
      expect(squash(await pdfText(voided.body as Buffer))).toContain(squash('Issued to the wrong address'));

      const pay = pr.payments!.find((x) => x.receiptNumber === 1001)!;
      const receipt = await binary(as('sales').get(`/api/payments/${pay.id}/receipt`)).expect(200);
      expect(receipt.headers['content-disposition']).toContain('Velluto-Receipt-RCT-1001.pdf');
      const rt = squash(await pdfText(receipt.body as Buffer));
      for (const phrase of ['Payment receipt', 'RCT-1001', 'Amount received', '$3,210.00', 'Check', 'Check 1042', 'INV-1005']) expect(rt, phrase).toContain(squash(phrase));

      const statement = await binary(as('books').get(`/api/customers/${p.project.customer.id}/statement/pdf`)).expect(200);
      const st = squash(await pdfText(statement.body as Buffer));
      for (const phrase of ['Customer statement', 'Ana Lopez', 'Balance due', '$7,490.00', 'Open invoices', 'INV-1004', 'Projects']) expect(st, phrase).toContain(squash(phrase));
      expect(await db.sql(`SELECT 1 FROM audit_events WHERE action = 'statement.generated'`)).toHaveLength(1);
    });
  });

  describe('billing settings', () => {
    it('lets bookkeepers set the payment terms that new invoices use', async () => {
      const initial = (await as('sales').get('/api/billing/settings').expect(200)).body as BillingSettings;
      expect(initial).toMatchObject({ defaultDueDays: null, invoiceNotes: null, statementNotes: null });
      await as('sales').put('/api/billing/settings').send({ defaultDueDays: 15, invoiceNotes: null, statementNotes: null }).expect(403);
      await as('books').put('/api/billing/settings').send({ defaultDueDays: 400 }).expect(422);
      await as('books').put('/api/billing/settings').send({ defaultDueDays: 15, invoiceNotes: 'Checks payable to Velluto Interiors LLC.', statementNotes: null }).expect(200);
      const p3 = await project('Cara Diaz', 'cara@example.com');
      const d = (await as('books').post(`/api/projects/${p3.project.id}/invoices`).send({}).expect(201)).body as InvoiceDetail;
      expect(d.notes).toBe('Checks payable to Velluto Interiors LLC.');
      const issued = (await as('books').post(`/api/invoices/${d.id}/issue`).send({}).expect(200)).body as InvoiceDetail;
      const { rows } = await db.pool.query<{ d: string }>(`SELECT to_char($1::date + 15, 'YYYY-MM-DD') AS d`, [issued.issueDate]);
      expect(issued.dueDate).toBe(rows[0]!.d);
      // Numbers stayed gapless through refusals and voided drafts.
      const numbers = (await db.sql<{ number: number }>(`SELECT number FROM invoices WHERE number IS NOT NULL ORDER BY number`)).map((r) => r.number);
      expect(numbers).toEqual(numbers.map((_, i) => 1001 + i));
      expect(await db.sql(`SELECT 1 FROM audit_events WHERE action = 'billing.settings_updated'`)).toHaveLength(1);
    });
  });
});
