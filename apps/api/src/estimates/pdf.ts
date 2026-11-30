/**
 * The Velluto Interiors proposal PDF (docs/ESTIMATES.md).
 *
 * Generated with pdfkit in the website's typefaces: Cormorant Garamond for
 * display, Jost for text. US Letter, printable on white paper. Every figure
 * comes from the shared calculation, frozen at issue or acceptance.
 */
import {
  ACCEPTANCE_METHOD_LABELS,
  alternativeDifferences,
  estimateNumber,
  formatBasisPoints,
  formatDifference,
  formatUsd,
  type AcceptanceInfo,
  type EstimateContent,
  type EstimateSection,
  type EstimateTotals,
  type PaymentAmount,
  type ProposalSnapshot,
  type VersionStatus,
} from '@velluto/shared';
import { C, CONTENT_WIDTH, PAGE, Writer, createDocument, dateFmt, dayFmt, decoratePages, heading, monogram, watermarkEveryPage } from '../pdf/brand.js';

export interface ProposalPdfInput {
  estimateNumber: number;
  version: number;
  status: VersionStatus;
  expired: boolean;
  content: EstimateContent;
  totals: EstimateTotals;
  /** Frozen at issue; for drafts, the current details. */
  snapshot: ProposalSnapshot;
  /** The date printed on the proposal: issued, or today for a draft. */
  date: string;
  acceptance: AcceptanceInfo | null;
  timeZone: string;
}

const WATERMARK: Partial<Record<VersionStatus | 'expired', string>> = { draft: 'DRAFT', superseded: 'SUPERSEDED', declined: 'DECLINED', expired: 'EXPIRED' };

export async function renderProposalPdf(input: ProposalPdfInput): Promise<Buffer> {
  const { content, totals, snapshot } = input;
  const ref = `${estimateNumber(input.estimateNumber)} · Revision ${input.version}`;
  const business = snapshot.business;
  const { doc, w, done } = createDocument({
    Title: `Proposal ${estimateNumber(input.estimateNumber)}: ${content.title}`,
    Author: business.businessName,
    Subject: `Prepared for ${snapshot.client.companyName ?? snapshot.client.name}`,
  });
  const mark = input.status === 'issued' && input.expired ? WATERMARK.expired : WATERMARK[input.status];
  if (mark) watermarkEveryPage(w, mark);

  cover(w, input, ref);
  doc.addPage();
  if (content.introduction) {
    heading(w, 'Introduction');
    w.text(content.introduction, PAGE.left, doc.y, { style: 'textLight', size: 10, color: C.text, width: CONTENT_WIDTH, lineGap: 4 });
    doc.moveDown(1.6);
  }
  heading(w, 'Scope & selections');
  const differences = alternativeDifferences(content);
  const chosen = input.acceptance ? new Set(input.acceptance.selectedLineKeys) : null;
  for (const section of content.sections) sectionTable(w, section, totals, differences, chosen);
  summary(w, input);
  schedule(w, input.acceptance?.payments ?? totals.payments, input.acceptance ? 'Payment schedule (as accepted)' : 'Payment schedule');
  if (content.terms) {
    w.ensure(120);
    heading(w, 'Terms & conditions');
    w.text(content.terms, PAGE.left, doc.y, { style: 'textLight', size: 8.5, color: C.text, width: CONTENT_WIDTH, lineGap: 2.5, paragraphGap: 5 });
  }
  doc.addPage();
  acceptancePage(w, input);

  decoratePages(w, { ref, business, skipFirst: true });
  doc.end();
  return done;
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

function cover(w: Writer, input: ProposalPdfInput, ref: string) {
  const { doc } = w;
  const { snapshot, content } = input;
  const right = PAGE.width - PAGE.right;
  doc.page.margins.bottom = 0;

  // Brand block.
  monogram(w, PAGE.left, 64, 40);
  w.text('VELLUTO', PAGE.left + 56, 66, { style: 'display', size: 22, color: C.ink, characterSpacing: 7, lineBreak: false });
  w.text('INTERIORS', PAGE.left + 58, 94, { style: 'textMedium', size: 7, color: C.gold, characterSpacing: 4.2, lineBreak: false });
  if (snapshot.business.tagline) {
    w.text(snapshot.business.tagline, PAGE.left, 74, { style: 'displayItalic', size: 11, color: C.muted, width: CONTENT_WIDTH, align: 'right', lineBreak: false });
  }

  // Title.
  w.label('Proposal', PAGE.left, 250);
  w.text(content.title, PAGE.left, 268, { style: 'displayLight', size: 42, color: C.ink, width: CONTENT_WIDTH * 0.86, lineGap: -6 });
  const afterTitle = doc.y + 16;
  w.rule(PAGE.left, afterTitle, PAGE.left + 64, C.gold, 1);

  // Prepared for.
  let y = afterTitle + 30;
  w.label('Prepared for', PAGE.left, y);
  y += 16;
  const client = snapshot.client;
  w.text(client.companyName ?? client.name, PAGE.left, y, { style: 'display', size: 19, color: C.ink, width: CONTENT_WIDTH });
  y = doc.y + 2;
  const lines = [client.companyName ? `Attention: ${client.name}` : null, snapshot.property?.address ?? null, [client.phone, client.email].filter(Boolean).join('  ·  ') || null].filter(Boolean) as string[];
  for (const l of lines) {
    w.text(l, PAGE.left, y, { style: 'textLight', size: 10, color: C.text, width: CONTENT_WIDTH });
    y = doc.y + 2;
  }

  // Facts row.
  const facts: [string, string][] = [
    ['Proposal', ref],
    ['Date', dateFmt(input.date, input.timeZone)],
    ['Valid until', content.validUntil ? dayFmt(content.validUntil) : '—'],
    ['Prepared by', snapshot.preparedBy ?? snapshot.business.businessName],
  ];
  const top = 600;
  w.rule(PAGE.left, top - 14, right, C.gold, 0.6);
  const col = CONTENT_WIDTH / facts.length;
  facts.forEach(([k, v], i) => {
    w.label(k, PAGE.left + i * col, top, C.muted);
    w.text(v, PAGE.left + i * col, top + 13, { style: 'text', size: 9.5, color: C.ink, width: col - 10 });
  });

  // Business details.
  const b = snapshot.business;
  const contact = [b.address, [b.phone, b.email, b.website].filter(Boolean).join('   ·   ') || null, b.licenseNumber ? `License ${b.licenseNumber}` : null].filter(Boolean) as string[];
  let cy = 690;
  w.text(b.businessName, PAGE.left, cy, { style: 'textMedium', size: 8, color: C.ink, characterSpacing: 0.4 });
  cy = doc.y + 1;
  for (const c of contact) {
    w.text(c, PAGE.left, cy, { style: 'textLight', size: 8, color: C.muted, width: CONTENT_WIDTH });
    cy = doc.y + 1;
  }
  doc.page.margins.bottom = PAGE.bottom;
}

const KIND_NOTE: Record<EstimateSection['kind'], string> = {
  included: 'Included',
  optional: 'Optional upgrades · select any',
  choice: 'Select one',
};

const COLS = { qty: 300, price: 378, amount: 456 };

function sectionTable(w: Writer, section: EstimateSection, totals: EstimateTotals, differences: Record<string, number>, chosen: Set<string> | null) {
  const { doc } = w;
  const right = PAGE.width - PAGE.right;
  w.ensure(110);
  const labelY = doc.y;
  w.label(KIND_NOTE[section.kind], PAGE.left, labelY);
  doc.y = labelY + 12;
  w.text(section.title, PAGE.left, doc.y, { style: 'display', size: 16, color: C.ink, width: CONTENT_WIDTH });
  if (section.description) {
    doc.y += 2;
    w.text(section.description, PAGE.left, doc.y, { style: 'textLight', size: 9, color: C.muted, width: CONTENT_WIDTH, lineGap: 2 });
  }
  doc.y += 10;

  const header = (y: number) => {
    w.label('Description', PAGE.left, y, C.muted);
    w.label('Quantity', COLS.qty, y, C.muted, COLS.price - COLS.qty - 10, 'right');
    w.label('Unit price', COLS.price, y, C.muted, COLS.amount - COLS.price - 10, 'right');
    w.label(section.kind === 'choice' ? 'Difference' : 'Amount', COLS.amount, y, C.muted, right - COLS.amount, 'right');
    w.rule(PAGE.left, y + 12, right, C.faint, 0.5);
    return y + 20;
  };
  let y = header(doc.y);
  const marker = section.kind === 'included' ? 0 : 14;
  const descWidth = COLS.qty - PAGE.left - 20 - marker;

  for (const line of section.lines) {
    // Once accepted, the marks show the customer's choices rather than the proposal's.
    const on = chosen ? chosen.has(line.key) : line.selected;
    const tag = section.kind === 'included' || !on ? null : chosen ? 'Selected' : section.kind === 'choice' ? 'Proposed' : 'In this proposal';
    const nameH = w.height(line.name, { style: 'textMedium', size: 9.5, width: descWidth });
    const descH = line.description ? w.height(line.description, { style: 'textLight', size: 8, width: descWidth, lineGap: 1 }) + 2 : 0;
    const rowH = Math.max(nameH + descH, tag ? 22 : 14) + 12;
    if (y + rowH > PAGE.height - PAGE.bottom) {
      doc.addPage();
      y = header(doc.y);
    }
    // Upgrades get a tick box; alternatives a round option, filled when proposed.
    if (section.kind === 'optional') {
      doc.save().rect(PAGE.left, y + 1.5, 8, 8).lineWidth(0.7).strokeColor(C.gold).stroke().restore();
      if (on) w.tick(PAGE.left, y + 1.5);
    } else if (section.kind === 'choice') {
      doc.save().circle(PAGE.left + 4, y + 5.5, 4).lineWidth(0.7).strokeColor(C.gold).stroke().restore();
      if (on) doc.save().circle(PAGE.left + 4, y + 5.5, 2).fillColor(C.goldDark).fill().restore();
    }
    w.text(line.name, PAGE.left + marker, y, { style: 'textMedium', size: 9.5, color: C.ink, width: descWidth });
    if (line.description) w.text(line.description, PAGE.left + marker, doc.y + 2, { style: 'textLight', size: 8, color: C.muted, width: descWidth, lineGap: 1 });
    const qty = `${line.quantity} ${line.unit}`;
    w.text(qty, COLS.qty, y, { style: 'textLight', size: 9, color: C.text, width: COLS.price - COLS.qty - 10, align: 'right', lineBreak: false });
    w.text(formatUsd(line.unitPriceCents), COLS.price, y, { style: 'textLight', size: 9, color: C.text, width: COLS.amount - COLS.price - 10, align: 'right', lineBreak: false });
    const amount = section.kind === 'choice' ? formatDifference(differences[line.key] ?? 0) : formatUsd(totals.lineAmounts[line.key] ?? 0);
    w.text(amount, COLS.amount, y, { style: 'text', size: 9.5, color: C.ink, width: right - COLS.amount, align: 'right', lineBreak: false });
    if (tag) w.label(tag, COLS.amount, y + 14, C.gold, right - COLS.amount, 'right');
    y += rowH;
    w.rule(PAGE.left, y - 6, right);
  }
  if (section.kind === 'included' && section.lines.length > 1) {
    const sum = section.lines.reduce((n, l) => n + (totals.lineAmounts[l.key] ?? 0), 0);
    w.text('Section total', COLS.price - 60, y + 2, { style: 'textLight', size: 9, color: C.muted, width: COLS.amount - COLS.price + 50, align: 'right', lineBreak: false });
    w.text(formatUsd(sum), COLS.amount, y + 2, { style: 'textMedium', size: 9.5, color: C.ink, width: right - COLS.amount, align: 'right', lineBreak: false });
    y += 18;
  }
  doc.y = y + 18;
}

function summary(w: Writer, input: ProposalPdfInput) {
  const { doc } = w;
  const { content } = input;
  const t = input.acceptance ?? input.totals;
  const right = PAGE.width - PAGE.right;
  const rows: [string, string][] = [['Subtotal', formatUsd(t.subtotalCents)]];
  if (t.discountCents > 0) {
    const pct = content.discount.kind === 'percent' ? ` (${formatBasisPoints(content.discount.value)})` : '';
    rows.push([`${content.discount.label || 'Discount'}${pct}`, `−${formatUsd(t.discountCents)}`]);
  }
  if (content.taxRateBp > 0) rows.push([`Sales tax (${formatBasisPoints(content.taxRateBp)} on taxable items)`, formatUsd(t.taxCents)]);
  const height = 58 + rows.length * 18 + 38;
  w.ensure(height + 20);
  const top = doc.y;
  doc.save().rect(PAGE.left, top, CONTENT_WIDTH, height).fillColor(C.panel).fill().restore();
  w.rule(PAGE.left, top, right, C.gold, 1.2);
  w.label(input.acceptance ? 'Investment · as accepted' : 'Investment', PAGE.left + 22, top + 20);
  let y = top + 42;
  for (const [k, v] of rows) {
    w.text(k, PAGE.left + 22, y, { style: 'textLight', size: 9.5, color: C.text, width: 300, lineBreak: false });
    w.text(v, PAGE.left + 22, y, { style: 'text', size: 9.5, color: C.ink, width: CONTENT_WIDTH - 44, align: 'right', lineBreak: false });
    y += 18;
  }
  w.rule(PAGE.left + 22, y + 2, right - 22, C.gold, 0.6);
  w.text('Total', PAGE.left + 22, y + 14, { style: 'displayLight', size: 18, color: C.ink, lineBreak: false });
  w.text(formatUsd(t.totalCents), PAGE.left + 22, y + 8, { style: 'display', size: 26, color: C.ink, width: CONTENT_WIDTH - 44, align: 'right', lineBreak: false });
  doc.y = top + height + 8;
  const note = input.acceptance
    ? 'This total reflects the selections the client accepted.'
    : 'This total reflects the proposed selections. Optional upgrades and alternatives change it as shown above.';
  w.text(note, PAGE.left, doc.y, { style: 'textLight', size: 8, color: C.muted, width: CONTENT_WIDTH });
  doc.y += 22;
}

function schedule(w: Writer, payments: PaymentAmount[], title: string) {
  const { doc } = w;
  const right = PAGE.width - PAGE.right;
  w.ensure(60 + payments.length * 20);
  w.text(title, PAGE.left, doc.y, { style: 'display', size: 16, color: C.ink, width: CONTENT_WIDTH });
  doc.y += 8;
  let y = doc.y;
  w.label('Payment', PAGE.left, y, C.muted);
  w.label('When', 250, y, C.muted);
  w.label('Share', 400, y, C.muted, 50, 'right');
  w.label('Amount', 456, y, C.muted, right - 456, 'right');
  w.rule(PAGE.left, y + 12, right, C.faint);
  y += 20;
  for (const p of payments) {
    const share = p.kind === 'final' ? 'Balance' : p.percentBp !== null ? formatBasisPoints(p.percentBp) : 'Fixed';
    w.text(p.label, PAGE.left, y, { style: 'textMedium', size: 9.5, color: C.ink, width: 180, lineBreak: false });
    w.text(p.due ?? '—', 250, y, { style: 'textLight', size: 9, color: C.text, width: 140, lineBreak: false });
    w.text(share, 400, y, { style: 'textLight', size: 9, color: C.text, width: 50, align: 'right', lineBreak: false });
    w.text(formatUsd(p.amountCents), 456, y, { style: 'text', size: 9.5, color: C.ink, width: right - 456, align: 'right', lineBreak: false });
    y += 20;
    w.rule(PAGE.left, y - 6, right);
  }
  doc.y = y + 20;
}

function acceptancePage(w: Writer, input: ProposalPdfInput) {
  const { doc } = w;
  const { content } = input;
  const right = PAGE.width - PAGE.right;
  heading(w, 'Acceptance');
  const choices = content.sections.filter((s) => s.kind !== 'included' && s.lines.length);
  const accepted = input.acceptance;
  const chosen = new Set(accepted?.selectedLineKeys ?? []);

  if (accepted) {
    // Stamp.
    const top = doc.y;
    doc.save().rect(PAGE.left, top, CONTENT_WIDTH, 96).lineWidth(1).strokeColor(C.teal).stroke().restore();
    w.text('ACCEPTED', PAGE.left + 22, top + 18, { style: 'display', size: 22, color: C.teal, characterSpacing: 5, lineBreak: false });
    const facts = [
      `${accepted.signerName}${accepted.signerEmail ? ` · ${accepted.signerEmail}` : ''}`,
      `${dateFmt(accepted.acceptedAt, input.timeZone)} · ${ACCEPTANCE_METHOD_LABELS[accepted.method]}`,
      `Accepted total ${formatUsd(accepted.totalCents)}`,
    ];
    facts.forEach((f, i) => w.text(f, PAGE.left + 22, top + 48 + i * 13, { style: i === 2 ? 'textMedium' : 'textLight', size: 9, color: C.ink, width: CONTENT_WIDTH - 44, lineBreak: false }));
    doc.y = top + 116;
  } else {
    w.text(
      'To accept this proposal, mark your selections below, then sign and date. Your signature confirms the scope, selections, total and payment schedule described in this proposal, subject to the terms and conditions.',
      PAGE.left,
      doc.y,
      { style: 'textLight', size: 9.5, color: C.text, width: CONTENT_WIDTH, lineGap: 3 },
    );
    doc.y += 18;
  }

  if (choices.length) {
    w.text(accepted ? 'Selections accepted' : 'Your selections', PAGE.left, doc.y, { style: 'display', size: 15, color: C.ink, width: CONTENT_WIDTH });
    doc.y += 8;
    const differences = alternativeDifferences(content);
    for (const s of choices) {
      w.ensure(40 + s.lines.length * 18);
      const labelY = doc.y;
      w.label(`${s.title} · ${s.kind === 'choice' ? 'select one' : 'select any'}`, PAGE.left, labelY, C.gold);
      doc.y = labelY + 14;
      for (const l of s.lines) {
        const y = doc.y;
        const on = accepted ? chosen.has(l.key) : false;
        if (s.kind === 'choice') {
          doc.save().circle(PAGE.left + 4, y + 5, 4).lineWidth(0.7).strokeColor(C.gold).stroke().restore();
          if (on) doc.save().circle(PAGE.left + 4, y + 5, 2).fillColor(C.goldDark).fill().restore();
        } else {
          doc.save().rect(PAGE.left, y + 1, 8, 8).lineWidth(0.7).strokeColor(C.gold).stroke().restore();
          if (on) w.tick(PAGE.left, y + 1);
        }
        w.text(l.name, PAGE.left + 16, y, { style: 'text', size: 9.5, color: accepted && !on ? C.muted : C.ink, width: 360, lineBreak: false });
        const price = s.kind === 'choice' ? formatDifference(differences[l.key] ?? 0) : formatUsd(input.totals.lineAmounts[l.key] ?? 0);
        w.text(price, 456, y, { style: 'textLight', size: 9.5, color: C.text, width: right - 456, align: 'right', lineBreak: false });
        doc.y = y + 18;
      }
      doc.y += 8;
    }
  }

  if (accepted) {
    if (accepted.note) w.text(`Note: ${accepted.note}`, PAGE.left, doc.y + 4, { style: 'textLight', size: 9, color: C.muted, width: CONTENT_WIDTH });
    w.text(`Recorded by ${accepted.recordedBy.fullName} on ${dateFmt(accepted.recordedAt, input.timeZone)}.`, PAGE.left, doc.y + 6, { style: 'textLight', size: 8, color: C.muted, width: CONTENT_WIDTH });
    return;
  }

  // Signature blocks.
  w.ensure(170);
  const top = Math.max(doc.y + 30, PAGE.height - PAGE.bottom - 170);
  const half = (CONTENT_WIDTH - 40) / 2;
  const block = (x: number, who: string, name: string) => {
    w.label(who, x, top, C.gold);
    for (const [i, label] of ['Signature', 'Printed name', 'Date'].entries()) {
      const y = top + 46 + i * 42;
      w.rule(x, y, x + half, C.ink, 0.6);
      w.text(label, x, y + 4, { style: 'textLight', size: 7.5, color: C.muted, lineBreak: false });
    }
    if (name) w.text(name, x, top + 46 + 42 - 14, { style: 'text', size: 9.5, color: C.ink, lineBreak: false });
  };
  block(PAGE.left, 'Client', '');
  block(PAGE.left + half + 40, input.snapshot.business.businessName, input.snapshot.preparedBy ?? '');
}
