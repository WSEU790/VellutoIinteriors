/**
 * The Velluto Interiors change order PDF (docs/PROJECTS.md): one document per
 * change order, printed for the customer's signature. It states the change,
 * its price (credits shown as negative amounts), the schedule impact and how
 * the contract total moves, so it reconciles with the accepted estimate.
 */
import {
  APPROVAL_METHOD_LABELS,
  CHANGE_ORDER_BILLING_LABELS,
  changeOrderNumber,
  estimateNumber,
  formatBasisPoints,
  formatSignedUsd,
  formatUsd,
  projectNumber,
  type ChangeOrderDetail,
  type ChangeOrderStatus,
  type EstimateSettings,
} from '@velluto/shared';
import { C, CONTENT_WIDTH, PAGE, createDocument, dateFmt, decoratePages, heading, monogram, watermarkEveryPage, type Writer } from '../pdf/brand.js';

export interface ChangeOrderPdfInput {
  changeOrder: ChangeOrderDetail;
  project: { number: number; title: string };
  estimateNumber: number;
  client: { name: string; email: string | null; phone: string | null };
  property: string | null;
  business: EstimateSettings;
  contract: {
    originalCents: number;
    /** Approved change orders other than this one. */
    otherApprovedCents: number;
  };
  /** Sent, or today for a draft. */
  date: string;
  timeZone: string;
}

const WATERMARK: Partial<Record<ChangeOrderStatus, string>> = { draft: 'DRAFT', rejected: 'REJECTED', void: 'VOID' };
const COLS = { qty: 300, price: 378, amount: 456 };

export async function renderChangeOrderPdf(input: ChangeOrderPdfInput): Promise<Buffer> {
  const co = input.changeOrder;
  const ref = `${projectNumber(input.project.number)} · ${changeOrderNumber(co.number)}`;
  const { doc, w, done } = createDocument({
    Title: `Change order ${ref}: ${co.content.title}`,
    Author: input.business.businessName,
    Subject: `Prepared for ${input.client.name}`,
  });
  const mark = WATERMARK[co.status];
  if (mark) watermarkEveryPage(w, mark);

  intro(w, input, ref);
  if (co.content.reason) {
    heading(w, 'Reason for the change');
    w.text(co.content.reason, PAGE.left, doc.y, { style: 'textLight', size: 10, color: C.text, width: CONTENT_WIDTH, lineGap: 4 });
    doc.y += 22;
  }
  heading(w, 'Changes');
  lines(w, input);
  totals(w, input);
  approval(w, input);

  decoratePages(w, { ref, business: input.business, skipFirst: false, headerOnFirst: false });
  doc.end();
  return done;
}

function intro(w: Writer, input: ChangeOrderPdfInput, ref: string) {
  const { doc } = w;
  const co = input.changeOrder;
  const right = PAGE.width - PAGE.right;
  monogram(w, PAGE.left, PAGE.top, 30);
  w.text('VELLUTO', PAGE.left + 42, PAGE.top + 2, { style: 'display', size: 16, color: C.ink, characterSpacing: 5, lineBreak: false });
  w.text('INTERIORS', PAGE.left + 43, PAGE.top + 22, { style: 'textMedium', size: 6, color: C.gold, characterSpacing: 3.6, lineBreak: false });

  let y = PAGE.top + 64;
  w.label('Change order', PAGE.left, y);
  y += 14;
  w.text(`${changeOrderNumber(co.number)} · ${co.content.title}`, PAGE.left, y, { style: 'displayLight', size: 30, color: C.ink, width: CONTENT_WIDTH, lineGap: -4 });
  y = doc.y + 10;
  w.rule(PAGE.left, y, PAGE.left + 64, C.gold, 1);
  y += 22;

  // Client and project, side by side.
  const half = CONTENT_WIDTH / 2;
  w.label('Client', PAGE.left, y, C.muted);
  w.label('Project', PAGE.left + half, y, C.muted);
  y += 13;
  const clientLines = [input.client.name, input.property, [input.client.phone, input.client.email].filter(Boolean).join('  ·  ') || null].filter(Boolean) as string[];
  const projectLines = [`${projectNumber(input.project.number)} · ${input.project.title}`, `Accepted estimate ${estimateNumber(input.estimateNumber)}`];
  let ly = y;
  clientLines.forEach((l, i) => {
    w.text(l, PAGE.left, ly, { style: i === 0 ? 'text' : 'textLight', size: i === 0 ? 10.5 : 9.5, color: C.ink, width: half - 16 });
    ly = doc.y + 2;
  });
  let ry = y;
  projectLines.forEach((l, i) => {
    w.text(l, PAGE.left + half, ry, { style: i === 0 ? 'text' : 'textLight', size: i === 0 ? 10.5 : 9.5, color: C.ink, width: half });
    ry = doc.y + 2;
  });
  y = Math.max(ly, ry) + 18;

  // Facts row.
  const facts: [string, string][] = [
    ['Reference', ref],
    ['Date', dateFmt(input.date, input.timeZone)],
    ['Schedule', co.content.scheduleImpactDays === 0 ? 'No change' : `${co.content.scheduleImpactDays > 0 ? '+' : '−'}${Math.abs(co.content.scheduleImpactDays)} day${Math.abs(co.content.scheduleImpactDays) === 1 ? '' : 's'}`],
    ['Billing', co.totals.totalCents < 0 ? 'Credit to the balance' : CHANGE_ORDER_BILLING_LABELS[co.content.billing]],
  ];
  w.rule(PAGE.left, y, right, C.gold, 0.6);
  y += 12;
  const col = CONTENT_WIDTH / facts.length;
  facts.forEach(([k, v], i) => {
    w.label(k, PAGE.left + i * col, y, C.muted);
    w.text(v, PAGE.left + i * col, y + 13, { style: 'text', size: 9.5, color: C.ink, width: col - 10 });
  });
  doc.y = y + 48;
}

function lines(w: Writer, input: ChangeOrderPdfInput) {
  const { doc } = w;
  const co = input.changeOrder;
  const right = PAGE.width - PAGE.right;
  const header = (y: number) => {
    w.label('Description', PAGE.left, y, C.muted);
    w.label('Quantity', COLS.qty, y, C.muted, COLS.price - COLS.qty - 10, 'right');
    w.label('Unit price', COLS.price, y, C.muted, COLS.amount - COLS.price - 10, 'right');
    w.label('Amount', COLS.amount, y, C.muted, right - COLS.amount, 'right');
    w.rule(PAGE.left, y + 12, right, C.faint, 0.5);
    return y + 20;
  };
  let y = header(doc.y);
  const descWidth = COLS.qty - PAGE.left - 20;
  for (const line of co.content.lines) {
    const nameH = w.height(line.name, { style: 'textMedium', size: 9.5, width: descWidth });
    const descH = line.description ? w.height(line.description, { style: 'textLight', size: 8, width: descWidth, lineGap: 1 }) + 2 : 0;
    const rowH = Math.max(nameH + descH, line.unitPriceCents < 0 ? 22 : 14) + 12;
    if (y + rowH > PAGE.height - PAGE.bottom) {
      doc.addPage();
      y = header(doc.y);
    }
    w.text(line.name, PAGE.left, y, { style: 'textMedium', size: 9.5, color: C.ink, width: descWidth });
    if (line.description) w.text(line.description, PAGE.left, doc.y + 2, { style: 'textLight', size: 8, color: C.muted, width: descWidth, lineGap: 1 });
    w.text(`${line.quantity} ${line.unit}`, COLS.qty, y, { style: 'textLight', size: 9, color: C.text, width: COLS.price - COLS.qty - 10, align: 'right', lineBreak: false });
    w.text(formatSignedUsd(line.unitPriceCents), COLS.price, y, { style: 'textLight', size: 9, color: C.text, width: COLS.amount - COLS.price - 10, align: 'right', lineBreak: false });
    w.text(formatSignedUsd(co.totals.lineAmounts[line.key] ?? 0), COLS.amount, y, { style: 'text', size: 9.5, color: C.ink, width: right - COLS.amount, align: 'right', lineBreak: false });
    if (line.unitPriceCents < 0) w.label('Credit', COLS.amount, y + 14, C.teal, right - COLS.amount, 'right');
    y += rowH;
    w.rule(PAGE.left, y - 6, right);
  }
  doc.y = y + 18;
}

function totals(w: Writer, input: ChangeOrderPdfInput) {
  const { doc } = w;
  const co = input.changeOrder;
  const t = co.totals;
  const right = PAGE.width - PAGE.right;
  const rows: [string, string][] = [['Subtotal', formatSignedUsd(t.subtotalCents)]];
  if (co.content.taxRateBp > 0) rows.push([`Sales tax (${formatBasisPoints(co.content.taxRateBp)} on taxable items)`, formatSignedUsd(t.taxCents)]);
  // How the contract moves: approved change orders only count once approved.
  const before = input.contract.originalCents + input.contract.otherApprovedCents;
  const contract: [string, string][] = [
    [`Original contract (${estimateNumber(input.estimateNumber)})`, formatUsd(input.contract.originalCents)],
    ['Approved change orders to date', formatSignedUsd(input.contract.otherApprovedCents)],
    [`This change order`, formatSignedUsd(t.totalCents)],
  ];
  const height = 58 + rows.length * 18 + 38 + 30 + contract.length * 18 + 34;
  w.ensure(height + 20);
  const top = doc.y;
  doc.save().rect(PAGE.left, top, CONTENT_WIDTH, height).fillColor(C.panel).fill().restore();
  w.rule(PAGE.left, top, right, C.gold, 1.2);
  w.label('Price of this change', PAGE.left + 22, top + 20);
  let y = top + 42;
  for (const [k, v] of rows) {
    w.text(k, PAGE.left + 22, y, { style: 'textLight', size: 9.5, color: C.text, width: 300, lineBreak: false });
    w.text(v, PAGE.left + 22, y, { style: 'text', size: 9.5, color: C.ink, width: CONTENT_WIDTH - 44, align: 'right', lineBreak: false });
    y += 18;
  }
  w.rule(PAGE.left + 22, y + 2, right - 22, C.gold, 0.6);
  w.text(t.totalCents < 0 ? 'Credit' : 'Change order total', PAGE.left + 22, y + 14, { style: 'displayLight', size: 16, color: C.ink, lineBreak: false });
  w.text(formatSignedUsd(t.totalCents), PAGE.left + 22, y + 8, { style: 'display', size: 24, color: C.ink, width: CONTENT_WIDTH - 44, align: 'right', lineBreak: false });
  y += 56;
  w.label('Contract', PAGE.left + 22, y);
  y += 18;
  for (const [k, v] of contract) {
    w.text(k, PAGE.left + 22, y, { style: 'textLight', size: 9.5, color: C.text, width: 300, lineBreak: false });
    w.text(v, PAGE.left + 22, y, { style: 'text', size: 9.5, color: C.ink, width: CONTENT_WIDTH - 44, align: 'right', lineBreak: false });
    y += 18;
  }
  w.rule(PAGE.left + 22, y + 2, right - 22, C.faint, 0.6);
  w.text('Revised contract total', PAGE.left + 22, y + 10, { style: 'textMedium', size: 10, color: C.ink, lineBreak: false });
  w.text(formatUsd(before + t.totalCents), PAGE.left + 22, y + 10, { style: 'textMedium', size: 10, color: C.ink, width: CONTENT_WIDTH - 44, align: 'right', lineBreak: false });
  doc.y = top + height + 8;
  w.text(
    co.status === 'approved'
      ? 'The revised contract total includes this change order.'
      : 'The revised contract total applies once this change order is approved. The accepted estimate is not changed.',
    PAGE.left,
    doc.y,
    { style: 'textLight', size: 8, color: C.muted, width: CONTENT_WIDTH },
  );
  doc.y += 24;
}

function approval(w: Writer, input: ChangeOrderPdfInput) {
  const { doc } = w;
  const co = input.changeOrder;
  const a = co.approval;
  w.ensure(200);
  heading(w, 'Approval');
  if (a) {
    const top = doc.y;
    const color = a.decision === 'approved' ? C.teal : C.goldDark;
    doc.save().rect(PAGE.left, top, CONTENT_WIDTH, 84).lineWidth(1).strokeColor(color).stroke().restore();
    w.text(a.decision === 'approved' ? 'APPROVED' : 'REJECTED', PAGE.left + 22, top + 16, { style: 'display', size: 20, color, characterSpacing: 5, lineBreak: false });
    const facts =
      a.decision === 'approved'
        ? [`${a.signerName} · ${APPROVAL_METHOD_LABELS[a.method!]}`, dateFmt(a.decidedAt, input.timeZone)]
        : [dateFmt(a.decidedAt, input.timeZone), `Reason: ${a.reason}`];
    facts.forEach((f, i) => w.text(f, PAGE.left + 22, top + 44 + i * 13, { style: 'textLight', size: 9, color: C.ink, width: CONTENT_WIDTH - 44, lineBreak: false }));
    doc.y = top + 100;
    if (a.note) w.text(`Note: ${a.note}`, PAGE.left, doc.y, { style: 'textLight', size: 9, color: C.muted, width: CONTENT_WIDTH });
    w.text(`Recorded by ${a.recordedBy.fullName} on ${dateFmt(a.recordedAt, input.timeZone)}.`, PAGE.left, doc.y + 6, { style: 'textLight', size: 8, color: C.muted, width: CONTENT_WIDTH });
    return;
  }
  if (co.status === 'void') {
    w.text(`This change order was voided${co.voidReason ? `: ${co.voidReason}` : '.'}`, PAGE.left, doc.y, { style: 'textLight', size: 10, color: C.text, width: CONTENT_WIDTH });
    return;
  }
  w.text(
    'By signing, the client approves the changes, price and schedule impact described above. All other terms of the accepted estimate remain in effect.',
    PAGE.left,
    doc.y,
    { style: 'textLight', size: 9.5, color: C.text, width: CONTENT_WIDTH, lineGap: 3 },
  );
  const top = doc.y + 34;
  const half = (CONTENT_WIDTH - 40) / 2;
  const block = (x: number, who: string) => {
    w.label(who, x, top, C.gold);
    for (const [i, label] of ['Signature', 'Printed name', 'Date'].entries()) {
      const y = top + 46 + i * 42;
      w.rule(x, y, x + half, C.ink, 0.6);
      w.text(label, x, y + 4, { style: 'textLight', size: 7.5, color: C.muted, lineBreak: false });
    }
  };
  block(PAGE.left, 'Client');
  block(PAGE.left + half + 40, input.business.businessName);
  doc.y = top + 46 + 2 * 42 + 20;
}
