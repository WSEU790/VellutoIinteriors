/**
 * The Velluto Interiors print identity for PDFs (proposals, change orders):
 * Cormorant Garamond for display, Jost for text, US Letter on white paper.
 */
import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';

// ---------------------------------------------------------------------------
// Palette and type (brand tokens, adapted for print on white)
// ---------------------------------------------------------------------------

export const C = {
  ink: '#121212',
  text: '#34312c',
  muted: '#7a7469',
  faint: '#b7b0a3',
  rule: '#e6dfd2',
  gold: '#b89a64',
  goldDark: '#8c7445',
  panel: '#f7f3ea',
  teal: '#136670',
  watermark: '#ece6da',
};

export type Style = 'display' | 'displayLight' | 'displayItalic' | 'text' | 'textLight' | 'textMedium';

const require = createRequire(import.meta.url);
const FONT_FILES: Record<Style, [string, string]> = {
  displayLight: ['cormorant-garamond', '300-normal'],
  display: ['cormorant-garamond', '400-normal'],
  displayItalic: ['cormorant-garamond', '300-italic'],
  textLight: ['jost', '300-normal'],
  text: ['jost', '400-normal'],
  textMedium: ['jost', '500-normal'],
};
const fontPath = (family: string, weight: string, subset: 'latin' | 'latin-ext') => require.resolve(`@fontsource/${family}/files/${family}-${subset}-${weight}.woff`);

// The latin subset's coverage (as published by Fontsource); other characters use latin-ext.
const LATIN: [number, number][] = [
  [0x0000, 0x00ff], [0x0131, 0x0131], [0x0152, 0x0153], [0x02bb, 0x02bc], [0x02c6, 0x02c6], [0x02da, 0x02da], [0x02dc, 0x02dc],
  [0x0304, 0x0304], [0x0308, 0x0308], [0x0329, 0x0329], [0x2000, 0x206f], [0x20ac, 0x20ac], [0x2122, 0x2122], [0x2191, 0x2191],
  [0x2193, 0x2193], [0x2212, 0x2212], [0x2215, 0x2215], [0xfeff, 0xfeff], [0xfffd, 0xfffd],
];
const inLatin = (cp: number) => LATIN.some(([a, b]) => cp >= a && cp <= b);

/** Splits text into runs for the latin and latin-ext fonts. */
function runs(text: string): { text: string; ext: boolean }[] {
  const out: { text: string; ext: boolean }[] = [];
  for (const ch of text) {
    const ext = !inLatin(ch.codePointAt(0)!);
    const last = out.at(-1);
    if (last && last.ext === ext) last.text += ch;
    else out.push({ text: ch, ext });
  }
  return out;
}

// US Letter, 0.85in side margins.
export const PAGE = { width: 612, height: 792, left: 62, right: 62, top: 86, bottom: 80 };
export const CONTENT_WIDTH = PAGE.width - PAGE.left - PAGE.right;

type TextOptions = PDFKit.Mixins.TextOptions & { style: Style; size: number; color?: string };

export class Writer {
  constructor(readonly doc: PDFKit.PDFDocument) {}

  /** Writes text (switching to latin-ext where needed); omit x/y to continue the flow. */
  text(text: string, x: number | undefined, y: number | undefined, o: TextOptions) {
    const { style, size, color = C.text, ...options } = o;
    const parts = runs(text);
    this.doc.fillColor(color).fontSize(size);
    parts.forEach((p, i) => {
      this.doc.font(p.ext ? `${style}-ext` : style);
      const last = i === parts.length - 1;
      if (i === 0 && x !== undefined) this.doc.text(p.text, x, y, { ...options, continued: !last || options.continued });
      else this.doc.text(p.text, { ...options, continued: !last || options.continued });
    });
    return this;
  }

  height(text: string, o: TextOptions): number {
    const { style, size, ...options } = o;
    this.doc.font(style).fontSize(size);
    return this.doc.heightOfString(text, options);
  }

  width(text: string, style: Style, size: number, characterSpacing = 0): number {
    this.doc.font(style).fontSize(size);
    return this.doc.widthOfString(text, { characterSpacing });
  }

  rule(x1: number, y: number, x2: number, color = C.rule, width = 0.5) {
    this.doc.save().moveTo(x1, y).lineTo(x2, y).lineWidth(width).strokeColor(color).stroke().restore();
  }

  /** A drawn tick (the fonts have no check-mark glyph). */
  tick(x: number, y: number) {
    this.doc.save().moveTo(x + 1.5, y + 4.5).lineTo(x + 3.5, y + 6.8).lineTo(x + 7, y + 1.5).lineWidth(1.1).strokeColor(C.goldDark).stroke().restore();
  }

  /** Starts a new page when fewer than `needed` points remain. */
  ensure(needed: number) {
    if (this.doc.y + needed > PAGE.height - PAGE.bottom) this.doc.addPage();
  }

  /** Small letter-spaced capitals, the brand's label style. */
  label(text: string, x: number, y: number, color = C.gold, width?: number, align: 'left' | 'right' | 'center' = 'left') {
    return this.text(text.toUpperCase(), x, y, { style: 'textMedium', size: 7, color, characterSpacing: 1.6, width, align, lineBreak: false });
  }
}

export const dateFmt = (iso: string, timeZone: string) => new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone }).format(new Date(iso));
/** A calendar date (YYYY-MM-DD) as words, independent of time zones. */
export const dayFmt = (day: string) => new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`));

/** A US Letter document with the brand fonts registered, and its bytes once ended. */
export function createDocument(info: { Title: string; Author: string; Subject: string }) {
  const doc = new PDFDocument({
    size: 'LETTER',
    margins: { top: PAGE.top, bottom: PAGE.bottom, left: PAGE.left, right: PAGE.right },
    bufferPages: true,
    autoFirstPage: true,
    lang: 'en-US',
    info: { ...info, Creator: 'Velluto Growth Engine' },
  });
  for (const [style, [family, weight]] of Object.entries(FONT_FILES)) {
    doc.registerFont(style, fontPath(family, weight, 'latin'));
    doc.registerFont(`${style}-ext`, fontPath(family, weight, 'latin-ext'));
  }
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  return { doc, w: new Writer(doc), done };
}

/** Draws the watermark on this page and every page added later. */
export function watermarkEveryPage(w: Writer, text: string) {
  watermark(w, text);
  w.doc.on('pageAdded', () => watermark(w, text));
}

/**
 * Running header and footer with page numbers, once all pages exist.
 * `skipFirst` leaves a cover page bare; `headerOnFirst: false` keeps only the
 * footer on a first page that carries its own brand block.
 */
export function decoratePages(
  w: Writer,
  o: { ref: string; business: { businessName: string; phone: string | null; email: string | null; website: string | null }; skipFirst: boolean; headerOnFirst?: boolean },
) {
  const { doc } = w;
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    if (o.skipFirst && i === range.start) continue;
    // Writing in the margins must not trigger page breaks.
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    if (i > range.start || o.headerOnFirst !== false) {
      w.text('VELLUTO', PAGE.left, 42, { style: 'display', size: 11, color: C.ink, characterSpacing: 4, lineBreak: false });
      w.text(o.ref, PAGE.left, 45, { style: 'text', size: 7.5, color: C.muted, width: CONTENT_WIDTH, align: 'right', lineBreak: false });
      w.rule(PAGE.left, 62, PAGE.width - PAGE.right, C.gold, 0.6);
    }
    const b = o.business;
    const contact = [b.businessName, b.phone, b.email, b.website].filter(Boolean).join('   ·   ');
    w.rule(PAGE.left, PAGE.height - 56, PAGE.width - PAGE.right);
    w.text(contact, PAGE.left, PAGE.height - 46, { style: 'textLight', size: 7, color: C.muted, width: CONTENT_WIDTH - 80, lineBreak: false });
    w.text(`Page ${i - range.start + 1} of ${range.count}`, PAGE.left, PAGE.height - 46, { style: 'text', size: 7, color: C.muted, width: CONTENT_WIDTH, align: 'right', lineBreak: false });
    doc.page.margins.bottom = bottom;
  }
}

export function monogram(w: Writer, x: number, y: number, size: number) {
  w.doc.save().rect(x, y, size, size).lineWidth(0.8).strokeColor(C.gold).stroke().restore();
  w.text('V', x, y + size * 0.14, { style: 'displayLight', size: size * 0.66, color: C.goldDark, width: size, align: 'center', lineBreak: false });
}

export function heading(w: Writer, text: string) {
  w.ensure(70);
  const y = w.doc.y;
  w.text(text, PAGE.left, y, { style: 'displayLight', size: 24, color: C.ink, width: CONTENT_WIDTH });
  w.rule(PAGE.left, w.doc.y + 4, PAGE.left + 40, C.gold, 0.8);
  w.doc.y += 18;
}

/** Drawn first on each page, so the content prints over it. */
export function watermark(w: Writer, text: string) {
  const { doc } = w;
  const { x, y } = doc;
  const bottom = doc.page.margins.bottom;
  doc.page.margins.bottom = 0;
  doc.save();
  doc.rotate(-35, { origin: [PAGE.width / 2, PAGE.height / 2] });
  w.text(text, 0, PAGE.height / 2 - 60, { style: 'displayLight', size: text.length > 7 ? 92 : 130, color: C.watermark, width: PAGE.width, align: 'center', characterSpacing: 10, lineBreak: false });
  doc.restore();
  doc.page.margins.bottom = bottom;
  doc.x = x;
  doc.y = y;
}
