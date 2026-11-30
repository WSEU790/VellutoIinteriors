/**
 * Velluto Interiors invoice, payment receipt and customer statement PDFs
 * (docs/INVOICES.md), in the same print identity as proposals and change
 * orders. Every figure comes from the invoice, allocation and contract
 * records; nothing is calculated here that the API doesn't show.
 */
import {
  AGING_BUCKET_LABELS,
  AGING_BUCKETS,
  INVOICE_KIND_LABELS,
  PAYMENT_METHOD_LABELS,
  formatSignedUsd,
  formatUsd,
  invoiceNumber,
  projectNumber,
  receiptNumber,
  type BillTo,
  type ContractSummary,
  type CustomerStatement,
  type InvoiceDetail,
  type PaymentListItem,
} from '@velluto/shared';
import { C, CONTENT_WIDTH, PAGE, createDocument, dateFmt, dayFmt, decoratePages, heading, monogram, watermarkEveryPage, type Writer } from '../pdf/brand.js';

export interface Business {
  businessName: string;
  tagline?: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  licenseNumber: string | null;
}

const RIGHT = PAGE.width - PAGE.right;

/** Brand block, document label and number. Returns the y below it. */
function masthead(w: Writer, label: string, ref: string): number {
  monogram(w, PAGE.left, PAGE.top, 30);
  w.text('VELLUTO', PAGE.left + 42, PAGE.top + 2, { style: 'display', size: 16, color: C.ink, characterSpacing: 5, lineBreak: false });
  w.text('INTERIORS', PAGE.left + 43, PAGE.top + 22, { style: 'textMedium', size: 6, color: C.gold, characterSpacing: 3.6, lineBreak: false });
  w.label(label, PAGE.left, PAGE.top + 52);
  w.text(ref, PAGE.left, PAGE.top + 64, { style: 'displayLight', size: 28, color: C.ink, width: CONTENT_WIDTH, lineBreak: false });
  const y = PAGE.top + 104;
  w.rule(PAGE.left, y, PAGE.left + 64, C.gold, 1);
  return y + 18;
}

/** Two blocks side by side (addressee and facts). Returns the y below. */
function parties(w: Writer, y: number, left: { title: string; lines: string[] }, facts: [string, string][]): number {
  const half = CONTENT_WIDTH / 2;
  w.label(left.title, PAGE.left, y, C.muted);
  let ly = y + 13;
  left.lines.forEach((l, i) => {
    w.text(l, PAGE.left, ly, { style: i === 0 ? 'text' : 'textLight', size: i === 0 ? 10.5 : 9.5, color: C.ink, width: half - 16 });
    ly = w.doc.y + 2;
  });
  let ry = y;
  for (const [k, v] of facts) {
    w.label(k, PAGE.left + half, ry, C.muted, 90);
    w.text(v, PAGE.left + half + 96, ry - 2, { style: 'text', size: 9.5, color: C.ink, width: half - 96 });
    ry = Math.max(w.doc.y, ry + 12) + 5;
  }
  return Math.max(ly, ry) + 16;
}

function billToLines(b: BillTo | null): string[] {
  if (!b) return [];
  return [b.companyName ?? b.name, b.companyName ? `Attention: ${b.name}` : null, b.address, [b.phone, b.email].filter(Boolean).join('  ·  ') || null].filter(Boolean) as string[];
}

/** A simple table: columns are [label, x, width, align]. */
function table(w: Writer, cols: [string, number, number, 'left' | 'right'][], rows: string[][], opts: { strongLast?: boolean } = {}) {
  const { doc } = w;
  const header = (y: number) => {
    for (const [label, x, width, align] of cols) w.label(label, x, y, C.muted, width, align);
    w.rule(PAGE.left, y + 12, RIGHT, C.faint, 0.5);
    return y + 20;
  };
  let y = header(doc.y);
  rows.forEach((r, ri) => {
    const heights = r.map((cell, i) => w.height(cell, { style: 'text', size: 9.5, width: cols[i]![2] }));
    const rowH = Math.max(14, ...heights) + 10;
    if (y + rowH > PAGE.height - PAGE.bottom) {
      doc.addPage();
      y = header(doc.y);
    }
    const strong = opts.strongLast && ri === rows.length - 1;
    r.forEach((cell, i) => {
      const [, x, width, align] = cols[i]!;
      w.text(cell, x, y, { style: strong || i === 0 ? 'textMedium' : 'textLight', size: 9.5, color: C.ink, width, align });
    });
    y += rowH;
    w.rule(PAGE.left, y - 5, RIGHT);
  });
  doc.y = y + 12;
}

/**
 * A shaded panel of label/value rows with an emphasised last row. With
 * `columns: 2` the rows fill a left column, then a right one, to save height.
 */
function panel(w: Writer, title: string, rows: [string, string][], big?: [string, string], opts: { columns?: 1 | 2 } = {}) {
  const { doc } = w;
  const columns = opts.columns ?? 1;
  const perColumn = Math.ceil(rows.length / columns);
  const height = 34 + perColumn * 16 + (big ? 44 : 0);
  w.ensure(height + 16);
  const top = doc.y;
  doc.save().rect(PAGE.left, top, CONTENT_WIDTH, height).fillColor(C.panel).fill().restore();
  w.rule(PAGE.left, top, RIGHT, C.gold, 1.2);
  w.label(title, PAGE.left + 22, top + 15);
  const gutter = 28;
  const colWidth = (CONTENT_WIDTH - 44 - gutter * (columns - 1)) / columns;
  rows.forEach(([k, v], i) => {
    const col = Math.floor(i / perColumn);
    const x = PAGE.left + 22 + col * (colWidth + gutter);
    const ry = top + 32 + (i % perColumn) * 16;
    w.text(k, x, ry, { style: 'textLight', size: 9.5, color: C.text, width: colWidth - 70, lineBreak: false });
    w.text(v, x, ry, { style: 'text', size: 9.5, color: C.ink, width: colWidth, align: 'right', lineBreak: false });
  });
  if (big) {
    const y = top + 32 + perColumn * 16;
    w.rule(PAGE.left + 22, y, RIGHT - 22, C.gold, 0.6);
    w.text(big[0], PAGE.left + 22, y + 16, { style: 'displayLight', size: 16, color: C.ink, lineBreak: false });
    w.text(big[1], PAGE.left + 22, y + 10, { style: 'display', size: 24, color: C.ink, width: CONTENT_WIDTH - 44, align: 'right', lineBreak: false });
  }
  doc.y = top + height + 12;
}

function contractRows(c: ContractSummary): [string, string][] {
  return [
    ['Original contract', formatUsd(c.originalContractCents)],
    ['Approved change orders', formatSignedUsd(c.approvedChangeOrdersCents)],
    ['Revised contract', formatUsd(c.revisedContractCents)],
    ['Invoiced to date', formatUsd(c.invoicedCents)],
    ['Paid to date', formatUsd(c.paidCents)],
    ['Remaining on the contract', formatSignedUsd(c.outstandingCents)],
  ];
}

function note(w: Writer, text: string) {
  w.text(text, PAGE.left, w.doc.y, { style: 'textLight', size: 8, color: C.muted, width: CONTENT_WIDTH, lineGap: 1.5 });
  w.doc.y += 10;
}

/** Address and license under the document; the footer already names the business. */
function licenseLine(w: Writer, b: Business) {
  if (!b.address && !b.licenseNumber) return;
  const line = [b.businessName, b.address, b.licenseNumber ? `License ${b.licenseNumber}` : null].filter(Boolean).join('  ·  ');
  w.ensure(20);
  w.text(line, PAGE.left, w.doc.y + 6, { style: 'textLight', size: 8, color: C.muted, width: CONTENT_WIDTH });
}

// ---------------------------------------------------------------------------
// Invoice
// ---------------------------------------------------------------------------

export async function renderInvoicePdf(input: { invoice: InvoiceDetail; business: Business; projectNumber: number; projectTitle: string; timeZone: string; today: string }): Promise<Buffer> {
  const inv = input.invoice;
  const ref = invoiceNumber(inv.number);
  const { doc, w, done } = createDocument({ Title: `Invoice ${ref}`, Author: input.business.businessName, Subject: `Invoice for ${inv.customer.name}` });
  const mark = inv.status === 'draft' ? 'DRAFT' : inv.status === 'void' ? 'VOID' : null;
  if (mark) watermarkEveryPage(w, mark);

  let y = masthead(w, INVOICE_KIND_LABELS[inv.kind], ref);
  y = parties(w, y, { title: 'Bill to', lines: billToLines(inv.billTo) }, [
    ['Invoice', ref],
    ['Issued', inv.issueDate ? dayFmt(inv.issueDate) : 'Not yet issued'],
    ['Due', inv.dueDate ? (inv.dueDate === inv.issueDate ? `${dayFmt(inv.dueDate)} (on receipt)` : dayFmt(inv.dueDate)) : '—'],
    ['Project', `${projectNumber(input.projectNumber)} · ${input.projectTitle}`],
  ]);
  doc.y = y;
  w.text('Billed', PAGE.left, doc.y, { style: 'display', size: 15, color: C.ink });
  doc.y += 6;
  table(
    w,
    [
      ['Description', PAGE.left, 330, 'left'],
      ['Amount', PAGE.left + 340, CONTENT_WIDTH - 340, 'right'],
    ],
    inv.lines.map((l) => [l.description, formatSignedUsd(l.amountCents)]),
  );
  const balance = inv.status === 'issued' ? inv.balance.balanceCents : inv.totalCents;
  panel(
    w,
    'Amount due',
    [
      ['Invoice total', formatUsd(inv.totalCents)],
      ['Payments applied', inv.balance.paidCents ? `−${formatUsd(inv.balance.paidCents)}` : formatUsd(0)],
    ],
    [balance <= 0 && inv.status === 'issued' ? 'Paid in full' : 'Balance due', formatUsd(Math.max(balance, 0))],
  );
  note(w, `Amounts include sales tax as accepted on the contract (contract tax ${formatUsd(inv.contract.contractTaxCents)}).`);
  if (inv.allocations.some((a) => !a.voidedAt)) {
    w.ensure(80);
    w.text('Payments applied', PAGE.left, doc.y, { style: 'display', size: 15, color: C.ink });
    doc.y += 6;
    table(
      w,
      [
        ['Receipt', PAGE.left, 110, 'left'],
        ['Received', PAGE.left + 120, 150, 'left'],
        ['Method', PAGE.left + 280, 110, 'left'],
        ['Amount', PAGE.left + 400, CONTENT_WIDTH - 400, 'right'],
      ],
      inv.allocations.filter((a) => !a.voidedAt).map((a) => [receiptNumber(a.receiptNumber), dayFmt(a.receivedOn), PAYMENT_METHOD_LABELS[a.method], formatUsd(a.amountCents)]),
    );
  }
  panel(w, 'Contract', contractRows(inv.contract), undefined, { columns: 2 });
  if (inv.notes) {
    w.ensure(60);
    w.text(inv.notes, PAGE.left, doc.y, { style: 'textLight', size: 9, color: C.text, width: CONTENT_WIDTH, lineGap: 2 });
    doc.y += 8;
  }
  if (inv.status === 'void') note(w, `Void${inv.voidedAt ? ` since ${dateFmt(inv.voidedAt, input.timeZone)}` : ''}: ${inv.voidReason}. Nothing is owed on this invoice.`);
  licenseLine(w, input.business);
  decoratePages(w, { ref, business: input.business, skipFirst: false, headerOnFirst: false });
  doc.end();
  return done;
}

// ---------------------------------------------------------------------------
// Receipt
// ---------------------------------------------------------------------------

export async function renderReceiptPdf(input: { payment: PaymentListItem; note: string | null; business: Business; contract: ContractSummary; billTo: BillTo; timeZone: string }): Promise<Buffer> {
  const p = input.payment;
  const ref = receiptNumber(p.receiptNumber);
  const { doc, w, done } = createDocument({ Title: `Receipt ${ref}`, Author: input.business.businessName, Subject: `Payment received from ${p.customer.name}` });
  if (p.voidedAt) watermarkEveryPage(w, 'VOID');
  let y = masthead(w, 'Payment receipt', ref);
  y = parties(w, y, { title: 'Received from', lines: billToLines(input.billTo) }, [
    ['Receipt', ref],
    ['Received', dayFmt(p.receivedOn)],
    ['Method', `${PAYMENT_METHOD_LABELS[p.method]}${p.reference ? ` · ${p.reference}` : ''}`],
    ['Project', `${projectNumber(p.project.number)} · ${p.project.title}`],
  ]);
  doc.y = y;
  panel(w, 'Payment', [], ['Amount received', formatUsd(p.amountCents)]);
  if (p.allocations.length || p.unallocatedCents) {
    w.text('Applied to', PAGE.left, doc.y, { style: 'display', size: 15, color: C.ink });
    doc.y += 6;
    table(
      w,
      [
        ['Invoice', PAGE.left, 300, 'left'],
        ['Amount', PAGE.left + 310, CONTENT_WIDTH - 310, 'right'],
      ],
      [...p.allocations.map((a) => [invoiceNumber(a.invoiceNumber), formatUsd(a.amountCents)]), ...(p.unallocatedCents ? [['Credit on account (not yet applied)', formatUsd(p.unallocatedCents)]] : [])],
    );
  }
  panel(w, 'Contract after this payment', contractRows(input.contract), undefined, { columns: 2 });
  if (input.note) note(w, input.note);
  if (p.voidedAt) note(w, `This payment was voided: ${p.voidReason}. It does not count towards the contract.`);
  note(w, `Recorded by ${p.recordedBy.fullName} on ${dateFmt(p.recordedAt, input.timeZone)}. Thank you.`);
  licenseLine(w, input.business);
  decoratePages(w, { ref, business: input.business, skipFirst: false, headerOnFirst: false });
  doc.end();
  return done;
}

// ---------------------------------------------------------------------------
// Statement
// ---------------------------------------------------------------------------

export async function renderStatementPdf(input: { statement: CustomerStatement; business: Business; timeZone: string }): Promise<Buffer> {
  const s = input.statement;
  const ref = `Statement · ${dayFmt(s.to)}`;
  const { doc, w, done } = createDocument({ Title: `Statement for ${s.customer.name}`, Author: input.business.businessName, Subject: `Account statement ${s.from} to ${s.to}` });
  let y = masthead(w, 'Customer statement', dayFmt(s.to));
  y = parties(w, y, { title: 'Customer', lines: [s.customer.name, s.customer.address, [s.customer.phone, s.customer.email].filter(Boolean).join('  ·  ') || null].filter(Boolean) as string[] }, [
    ['Customer', `C-${s.customer.number}`],
    ['Period', `${dayFmt(s.from)} to ${dayFmt(s.to)}`],
    ['Generated', dateFmt(s.generatedAt, input.timeZone)],
  ]);
  doc.y = y;
  panel(
    w,
    'Summary',
    [
      [`Balance on ${dayFmt(s.from)}`, formatSignedUsd(s.openingBalanceCents)],
      ['Invoices issued', formatUsd(s.invoicedCents)],
      ['Payments received', s.paidCents ? `−${formatUsd(s.paidCents)}` : formatUsd(0)],
    ],
    [s.closingBalanceCents < 0 ? 'Credit balance' : 'Balance due', formatUsd(Math.abs(s.closingBalanceCents))],
  );
  heading(w, 'Activity');
  if (s.entries.length) {
    table(
      w,
      [
        ['Date', PAGE.left, 90, 'left'],
        ['Reference', PAGE.left + 96, 70, 'left'],
        ['Description', PAGE.left + 172, 170, 'left'],
        ['Amount', PAGE.left + 346, 72, 'right'],
        ['Balance', PAGE.left + 424, CONTENT_WIDTH - 424, 'right'],
      ],
      [
        [dayFmt(s.from), '', 'Opening balance', '', formatSignedUsd(s.openingBalanceCents)],
        ...s.entries.map((e) => [dayFmt(e.date), e.reference, e.description, formatSignedUsd(e.amountCents), formatSignedUsd(e.balanceCents)]),
      ],
      { strongLast: false },
    );
  } else note(w, 'No invoices or payments in this period.');
  w.ensure(120);
  w.text('Open invoices', PAGE.left, doc.y, { style: 'display', size: 15, color: C.ink });
  doc.y += 6;
  if (s.openInvoices.length) {
    table(
      w,
      [
        ['Invoice', PAGE.left, 80, 'left'],
        ['Issued', PAGE.left + 86, 100, 'left'],
        ['Due', PAGE.left + 192, 100, 'left'],
        ['Age', PAGE.left + 298, 90, 'left'],
        ['Balance', PAGE.left + 394, CONTENT_WIDTH - 394, 'right'],
      ],
      s.openInvoices.map((i) => [invoiceNumber(i.number), dayFmt(i.issueDate), dayFmt(i.dueDate), i.daysOverdue ? `${i.daysOverdue} days late` : 'Current', formatUsd(i.balanceCents)]),
    );
    panel(w, 'Aging', AGING_BUCKETS.map((b) => [AGING_BUCKET_LABELS[b], formatUsd(s.aging[b])] as [string, string]));
  } else note(w, 'No open invoices.');
  if (s.unallocatedCreditCents > 0) note(w, `Credit on account: ${formatUsd(s.unallocatedCreditCents)} received and not yet applied to an invoice.`);
  if (s.projects.length) {
    w.ensure(80);
    w.text('Projects', PAGE.left, doc.y, { style: 'display', size: 15, color: C.ink });
    doc.y += 6;
    table(
      w,
      [
        ['Project', PAGE.left, 170, 'left'],
        ['Contract', PAGE.left + 176, 80, 'right'],
        ['Invoiced', PAGE.left + 262, 78, 'right'],
        ['Paid', PAGE.left + 346, 72, 'right'],
        ['Remaining', PAGE.left + 424, CONTENT_WIDTH - 424, 'right'],
      ],
      s.projects.map((p) => [`${projectNumber(p.number)} ${p.title}`, formatUsd(p.revisedContractCents), formatUsd(p.invoicedCents), formatUsd(p.paidCents), formatSignedUsd(p.outstandingCents)]),
    );
  }
  if (s.notes) note(w, s.notes);
  licenseLine(w, input.business);
  decoratePages(w, { ref, business: input.business, skipFirst: false, headerOnFirst: false });
  doc.end();
  return done;
}
