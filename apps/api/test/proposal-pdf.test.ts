import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { calculateEstimate, type AcceptanceInfo, type EstimateContent, type ProposalSnapshot } from '@velluto/shared';
import { renderProposalPdf, type ProposalPdfInput } from '../src/estimates/pdf.js';

/** Ignores whitespace, so letter-spaced text ("V E L L U T O") still matches. */
const squash = (s: string) => s.replace(/\s+/g, '');
const has = (text: string, phrase: string) => squash(text).includes(squash(phrase));

/** Text of each page, as a PDF reader extracts it. */
async function pdfText(buffer: Buffer): Promise<string[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(buffer), useSystemFonts: false, verbosity: 0 });
  const doc = await task.promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    pages.push(content.items.map((it) => ('str' in it ? it.str : '')).join(' ').replace(/\s+/g, ' '));
  }
  await task.destroy();
  return pages;
}

const line = (key: string, name: string, quantity: string, unit: string, unitPriceCents: number, extra: Partial<EstimateContent['sections'][number]['lines'][number]> = {}) => ({
  key,
  kind: 'custom' as const,
  catalogItemId: null,
  name,
  description: null,
  quantity,
  unit,
  unitPriceCents,
  taxable: true,
  selected: true,
  ...extra,
});

const content: EstimateContent = {
  title: 'Kitchen renovation proposal',
  introduction: 'Thank you for inviting Velluto Interiors into your home. This proposal sets out the design, cabinetry and finishes we discussed at the showroom.',
  terms: 'SAMPLE TERMS. 1. Scope. The work is limited to the items in this proposal.\n2. Payments. Payments are due as set out in the payment schedule.',
  propertyId: null,
  validUntil: '2030-01-31',
  taxRateBp: 700,
  discount: { kind: 'percent', value: 500, label: 'Preferred client' },
  sections: [
    {
      key: 's1',
      kind: 'included',
      title: 'Design and cabinetry',
      description: 'Walnut cabinetry with inset doors.',
      lines: [
        line('a', 'Kitchen design and space planning', '1', 'project', 450_000, { taxable: false, description: '3D renderings, two revisions' }),
        line('b', 'Cabinet installation', '32', 'hour', 9_800, { taxable: false }),
        line('c', 'Walnut cabinetry, 14 boxes', '1', 'lot', 3_850_000),
      ],
    },
    {
      key: 's2',
      kind: 'choice',
      title: 'Countertops',
      description: null,
      lines: [line('q', 'Quartz countertop', '48.5', 'sq ft', 9_000), line('m', 'Calacatta marble', '48.5', 'sq ft', 21_500, { selected: false })],
    },
    {
      key: 's3',
      kind: 'optional',
      title: 'Upgrades',
      description: null,
      lines: [line('l', 'Under-cabinet lighting', '1', 'lot', 420_000), line('p', 'Pantry pull-outs', '2', 'each', 185_000, { selected: false })],
    },
  ],
  payments: [
    { kind: 'deposit', label: 'Deposit', due: 'On acceptance', percentBp: 3000, amountCents: null },
    { kind: 'progress', label: 'Cabinet delivery', due: 'On delivery', percentBp: 4000, amountCents: null },
    { kind: 'final', label: 'Final payment', due: 'On completion', percentBp: null, amountCents: null },
  ],
};

const snapshot: ProposalSnapshot = {
  client: { name: 'Łukasz Kowalczyk', companyName: null, email: 'lukasz@example.com', phone: '(561) 555-0177', billingAddress: null, number: 1001 },
  property: { label: 'Home', address: '12 Ocean Ave, Delray Beach, FL 33483' },
  business: {
    businessName: 'Velluto Interiors LLC',
    tagline: 'Where Craftsmanship Meets Distinction.',
    address: '100 Example Blvd, Boca Raton, FL 33432',
    phone: '(561) 555-0100',
    email: 'studio@velluto.example',
    website: 'www.velluto.example',
    licenseNumber: 'CGC1234567',
  },
  preparedBy: 'Sam Sales',
};

const base = (extra: Partial<ProposalPdfInput> = {}): ProposalPdfInput => ({
  estimateNumber: 1001,
  version: 2,
  status: 'issued',
  expired: false,
  content,
  totals: calculateEstimate(content),
  snapshot,
  date: '2026-11-30T15:00:00Z',
  acceptance: null,
  timeZone: 'America/New_York',
  ...extra,
});

async function render(name: string, input: ProposalPdfInput) {
  const buffer = await renderProposalPdf(input);
  // Set PROPOSAL_SAMPLES_DIR to keep the files for a visual review.
  if (process.env.PROPOSAL_SAMPLES_DIR) {
    await mkdir(process.env.PROPOSAL_SAMPLES_DIR, { recursive: true });
    await writeFile(path.join(process.env.PROPOSAL_SAMPLES_DIR, `${name}.pdf`), buffer);
  }
  return { buffer, pages: await pdfText(buffer) };
}

describe('proposal PDF', () => {
  it('prints an issued proposal: cover, scope, investment, schedule, terms and acceptance', async () => {
    const totals = calculateEstimate(content);
    const { buffer, pages } = await render('issued', base());
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
    const all = pages.join(' ');

    // Cover.
    expect(has(pages[0]!, 'VELLUTO INTERIORS')).toBe(true);
    expect(pages[0]).toContain('Kitchen renovation proposal');
    // Extended Latin comes from the latin-ext font, as its own text run.
    expect(has(pages[0]!, 'Łukasz Kowalczyk')).toBe(true);
    expect(pages[0]).toContain('12 Ocean Ave, Delray Beach, FL 33483');
    expect(pages[0]).toContain('E-1001 · Revision 2');
    expect(pages[0]).toContain('November 30, 2026');
    expect(pages[0]).toContain('January 31, 2030');
    expect(pages[0]).toContain('License CGC1234567');

    // Scope with upgrades and alternatives, then the money.
    for (const text of ['Design and cabinetry', 'Cabinet installation', '32 hour', '$98.00', '$3,136.00', 'Calacatta marble', '+$6,062.50', 'Section total']) {
      expect(all, text).toContain(text);
    }
    expect(has(all, 'PROPOSED')).toBe(true);
    expect(has(all, 'IN THIS PROPOSAL')).toBe(true);
    expect(all).toContain('Preferred client (5%)');
    expect(all).toContain('Sales tax (7% on taxable items)');
    expect(all).toContain('$54,701.00'); // subtotal
    expect(all).toContain('$55,095.77'); // total
    expect(totals.totalCents).toBe(5_509_577);
    for (const p of totals.payments) expect(all).toContain(`$${(p.amountCents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`);
    expect(all).toContain('Balance');
    expect(all).toContain('Terms & conditions');

    // Acceptance page with selections and signature lines; running headers and page numbers.
    const last = pages.at(-1)!;
    expect(last).toContain('Acceptance');
    expect(last).toContain('Your selections');
    expect(last).toContain('Printed name');
    expect(last).toContain('Sam Sales');
    // The cover carries the business details instead of a running footer.
    pages.slice(1).forEach((p, i) => expect(p).toContain(`Page ${i + 2} of ${pages.length}`));
    for (const p of pages.slice(1)) expect(p).toContain('E-1001 · Revision 2');
    expect(squash(all)).not.toMatch(/DRAFT|SUPERSEDED|EXPIRED|ACCEPTED/);

    // The brand typefaces are embedded (subsets), not substituted.
    const raw = buffer.toString('latin1');
    expect(raw).toMatch(/CormorantGaramond-Light/);
    expect(raw).toMatch(/Jost-Regular/);
  });

  it('marks drafts, superseded and expired versions so they are never mistaken for the current proposal', async () => {
    expect((await render('draft', base({ status: 'draft' }))).pages.every((p) => has(p, 'DRAFT'))).toBe(true);
    expect(has((await render('superseded', base({ status: 'superseded' }))).pages.join(' '), 'SUPERSEDED')).toBe(true);
    expect(has((await render('expired', base({ expired: true }))).pages.join(' '), 'EXPIRED')).toBe(true);
  });

  it("stamps an accepted proposal with the signer and the customer's selections and totals", async () => {
    const selection = new Set(['a', 'b', 'c', 'm', 'l', 'p']);
    const accepted = calculateEstimate(content, selection);
    const acceptance: AcceptanceInfo = {
      acceptedAt: '2026-12-02T17:30:00Z',
      signerName: 'Łukasz Kowalczyk',
      signerEmail: 'lukasz@example.com',
      method: 'signed_proposal',
      selectedLineKeys: [...selection],
      subtotalCents: accepted.subtotalCents,
      discountCents: accepted.discountCents,
      taxCents: accepted.taxCents,
      totalCents: accepted.totalCents,
      payments: accepted.payments,
      acceptedAfterExpiry: false,
      note: 'Signed at the showroom',
      recordedBy: { id: 'u1', fullName: 'Sam Sales' },
      recordedAt: '2026-12-02T18:00:00Z',
    };
    const { pages } = await render('accepted', base({ status: 'accepted', acceptance }));
    const all = pages.join(' ');
    expect(has(all, 'ACCEPTED')).toBe(true);
    expect(all).toContain('December 2, 2026 · Signed proposal');
    expect(has(all, 'INVESTMENT · AS ACCEPTED')).toBe(true);
    // The tables mark the customer's choices, not the original proposal's.
    expect(has(all, 'SELECTED')).toBe(true);
    expect(has(all, 'IN THIS PROPOSAL')).toBe(false);
    expect(all).toContain('Payment schedule (as accepted)');
    expect(all).toContain(`Accepted total $${(accepted.totalCents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`);
    expect(all).toContain('Selections accepted');
    expect(all).toContain('Recorded by Sam Sales');
    expect(all).not.toContain('Printed name');
    expect(accepted.totalCents).toBeGreaterThan(calculateEstimate(content).totalCents);
  });

  it('flows long proposals over several pages with repeated table headers', async () => {
    const many: EstimateContent = {
      ...content,
      sections: [{ key: 'big', kind: 'included', title: 'Whole-home millwork', description: null, lines: Array.from({ length: 60 }, (_, i) => line(`x${i}`, `Built-in unit ${i + 1}`, '1', 'each', 125_000 + i)) }],
    };
    const { pages } = await render('long', base({ content: many, totals: calculateEstimate(many) }));
    expect(pages.length).toBeGreaterThanOrEqual(5);
    expect(pages.join(' ')).toContain('Built-in unit 60');
    expect(pages.filter((p) => has(p, 'DESCRIPTION')).length).toBeGreaterThanOrEqual(2);
  });
});
