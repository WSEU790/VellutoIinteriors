import { z } from 'zod';
import { ACCEPTANCE_METHODS, CATALOG_KINDS, ESTIMATE_LIMITS, LINE_KINDS, PAYMENT_KINDS, SECTION_KINDS, parseQuantity } from '@velluto/shared';

const uuid = z.uuid({ error: 'Invalid id.' });

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters.`)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

const cents = (max: number) =>
  z
    .number({ error: 'Enter an amount.' })
    .int('Use whole cents.')
    .min(0, "Amounts can't be negative.")
    .max(max, 'That amount is too large.');

const basisPoints = (max: number, message: string) => z.number({ error: 'Enter a percentage.' }).int('Use whole basis points.').min(0, message).max(max, message);

const day = z.iso.date({ error: 'Enter a valid date.' });

// ---------------------------------------------------------------------------
// Catalogue and settings
// ---------------------------------------------------------------------------

const catalogFields = {
  kind: z.enum(CATALOG_KINDS, { error: 'Choose service, labor or material.' }),
  code: optionalText(40),
  name: z.string().trim().min(1, 'Enter a name.').max(140, 'Use at most 140 characters.'),
  description: optionalText(2000),
  unit: z.string().trim().min(1, 'Enter a unit, e.g. each, hour, sq ft.').max(20, 'Use at most 20 characters.'),
  unitPriceCents: cents(ESTIMATE_LIMITS.maxUnitPriceCents),
  taxable: z.boolean(),
};

export const catalogCreateSchema = z.object(catalogFields).strict();
export type CatalogCreateInput = z.infer<typeof catalogCreateSchema>;

export const catalogUpdateSchema = z
  .object(catalogFields)
  .partial()
  .extend({ active: z.boolean().optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update.' });
export type CatalogUpdateInput = z.infer<typeof catalogUpdateSchema>;

export const catalogListSchema = z.object({
  q: z.string().trim().max(100).optional(),
  kind: z.enum(CATALOG_KINDS).optional(),
  includeInactive: z.enum(['true', 'false']).optional(),
});

export const paymentTermSchema = z
  .object({
    kind: z.enum(PAYMENT_KINDS),
    label: z.string().trim().min(1, 'Name each payment.').max(80),
    due: optionalText(120),
    percentBp: basisPoints(10_000, 'Use a percentage between 0.01% and 100%.').min(1, 'Use a percentage between 0.01% and 100%.').nullable().optional(),
    amountCents: cents(ESTIMATE_LIMITS.maxUnitPriceCents).nullable().optional(),
  })
  .strict()
  .transform((p) => ({ kind: p.kind, label: p.label, due: p.due ?? null, percentBp: p.percentBp ?? null, amountCents: p.amountCents ?? null }))
  .refine((p) => (p.kind === 'final' ? p.percentBp === null && p.amountCents === null : (p.percentBp === null) !== (p.amountCents === null)), {
    message: 'Give each payment a percentage or an amount; the final payment is the balance.',
  });

const scheduleSchema = z.array(paymentTermSchema).min(1, 'Add a payment schedule.').max(ESTIMATE_LIMITS.maxPayments, 'Use at most 12 payments.');

export const settingsUpdateSchema = z
  .object({
    businessName: z.string().trim().min(1, 'Enter the business name.').max(120),
    tagline: optionalText(120),
    address: optionalText(300),
    phone: optionalText(40),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .max(254)
      .refine((v) => v === '' || z.email().safeParse(v).success, 'Enter a valid email address.')
      .transform((v) => (v === '' ? null : v))
      .nullable()
      .optional(),
    website: optionalText(200),
    licenseNumber: optionalText(60),
    defaultTaxRateBp: basisPoints(ESTIMATE_LIMITS.maxTaxRateBp, 'Use a tax rate between 0% and 25%.'),
    defaultValidDays: z.number().int().min(1, 'Use 1 to 365 days.').max(365, 'Use 1 to 365 days.'),
    defaultTerms: z.string().trim().min(1, 'Enter the terms and conditions.').max(20_000),
    defaultPaymentSchedule: scheduleSchema,
  })
  .strict();
export type SettingsUpdateInput = z.infer<typeof settingsUpdateSchema>;

// ---------------------------------------------------------------------------
// Estimates
// ---------------------------------------------------------------------------

export const estimateCreateSchema = z.object({ opportunityId: uuid, title: optionalText(140) }).strict();

const lineSchema = z
  .object({
    kind: z.enum(LINE_KINDS),
    catalogItemId: uuid.nullable().optional(),
    name: z.string().trim().min(1, 'Describe each line.').max(140, 'Use at most 140 characters.'),
    description: optionalText(2000),
    quantity: z
      .string()
      .trim()
      .refine((q) => parseQuantity(q) !== null, 'Enter a quantity above 0, with at most three decimals.'),
    unit: z.string().trim().min(1, 'Enter a unit.').max(20),
    unitPriceCents: cents(ESTIMATE_LIMITS.maxUnitPriceCents),
    taxable: z.boolean(),
    selected: z.boolean(),
  })
  .strict()
  .refine((l) => l.kind !== 'custom' || !l.catalogItemId, { message: 'A custom line has no catalogue item.', path: ['catalogItemId'] });

const sectionSchema = z
  .object({
    kind: z.enum(SECTION_KINDS),
    title: z.string().trim().min(1, 'Give each section a title.').max(140),
    description: optionalText(4000),
    lines: z.array(lineSchema).max(ESTIMATE_LIMITS.maxLinesPerSection, 'Use at most 200 lines per section.'),
  })
  .strict();

/** The whole draft, as the editor saves it. */
export const draftSchema = z
  .object({
    title: z.string().trim().min(1, 'Give the proposal a title.').max(140),
    introduction: optionalText(4000),
    terms: optionalText(20_000),
    propertyId: uuid.nullable().optional(),
    validUntil: day.nullable().optional(),
    taxRateBp: basisPoints(ESTIMATE_LIMITS.maxTaxRateBp, 'Use a tax rate between 0% and 25%.'),
    discount: z
      .object({
        kind: z.enum(['none', 'percent', 'amount']),
        value: z.number().int().min(0, "A discount can't be negative.").max(ESTIMATE_LIMITS.maxUnitPriceCents),
        label: optionalText(80),
      })
      .strict()
      .refine((d) => d.kind !== 'percent' || d.value <= 10_000, { message: 'Use a discount between 0% and 100%.', path: ['value'] }),
    sections: z.array(sectionSchema).max(ESTIMATE_LIMITS.maxSections, 'Use at most 40 sections.'),
    payments: scheduleSchema,
  })
  .strict();
export type DraftInput = z.infer<typeof draftSchema>;

export const issueSchema = z.object({ moveToStageId: uuid.nullable().optional() }).strict();

export const acceptSchema = z
  .object({
    version: z.number().int().min(1),
    signerName: z.string().trim().min(1, 'Enter who accepted.').max(120),
    signerEmail: z
      .string()
      .trim()
      .toLowerCase()
      .max(254)
      .refine((v) => v === '' || z.email().safeParse(v).success, 'Enter a valid email address.')
      .transform((v) => (v === '' ? null : v))
      .nullable()
      .optional(),
    method: z.enum(ACCEPTANCE_METHODS, { error: 'Choose how it was accepted.' }),
    acceptedAt: z.iso.datetime({ offset: true }).optional(),
    /** The optional upgrades and alternatives the customer chose (included lines are implied). */
    selectedLineIds: z.array(uuid).max(2000),
    note: optionalText(2000),
    /** Required to accept after the "valid until" date. */
    acceptExpired: z.boolean().optional(),
    /** Required when another estimate on the opportunity is already accepted. */
    additionalWork: z.boolean().optional(),
  })
  .strict();
export type AcceptInput = z.infer<typeof acceptSchema>;

export const declineSchema = z
  .object({ version: z.number().int().min(1), reason: z.string().trim().min(1, 'Say why it was declined.').max(1000) })
  .strict();

export const voidSchema = z.object({ reason: z.string().trim().min(1, 'Say why the estimate is void.').max(500) }).strict();

export const estimateListSchema = z.object({
  status: z.enum(['active', 'draft', 'issued', 'expired', 'accepted', 'declined', 'void', 'all']).default('active'),
  q: z.string().trim().max(100).optional(),
  opportunity: uuid.optional(),
  customer: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
export type EstimateListQuery = z.infer<typeof estimateListSchema>;
