import { z } from 'zod';
import {
  ATTRIBUTION_KEYS,
  BUDGET_RANGES,
  LEAD_LIMITS,
  LEAD_STATUSES,
  LOGGABLE_ACTIVITY_KINDS,
  LOST_REASONS,
  RENOVATION_TYPES,
  TIMELINES,
  type Attribution,
} from '@velluto/shared';

// ---------------------------------------------------------------------------
// Website consultation form (public). Unchanged from the original intake, so
// the website's form and messages keep working exactly as before.
// ---------------------------------------------------------------------------
export const publicLeadSchema = z.object({
  name: z.string().trim().min(2, 'Please enter your full name.').max(LEAD_LIMITS.nameMax),
  email: z.string().trim().toLowerCase().max(LEAD_LIMITS.emailMax).pipe(z.email('Please enter a valid email address.')),
  phone: z
    .string()
    .trim()
    .max(LEAD_LIMITS.phoneMax)
    .refine((v) => {
      const d = v.replace(/\D/g, '').length;
      return d >= 10 && d <= 15;
    }, 'Please enter a valid phone number, including area code.'),
  location: z.string().trim().min(5, 'Please enter the project address or ZIP code.').max(LEAD_LIMITS.addressMax),
  renovationType: z.enum(RENOVATION_TYPES, { error: 'Please select a renovation type.' }),
  budget: z.enum(BUDGET_RANGES, { error: 'Please select an estimated budget.' }),
  timeline: z.enum(TIMELINES, { error: 'Please select a desired timeline.' }),
  description: z
    .string()
    .trim()
    .min(LEAD_LIMITS.descriptionMin, `Please tell us a little more (at least ${LEAD_LIMITS.descriptionMin} characters).`)
    .max(LEAD_LIMITS.descriptionMax),
  consent: z.literal('true', { error: 'Please confirm we may contact you about your project.' }),
});
export type PublicLeadInput = z.infer<typeof publicLeadSchema>;

/**
 * Attribution sent by the website as a JSON string. Best effort: anything
 * malformed is dropped, and it never blocks a submission.
 */
export function parseAttribution(raw: unknown): Attribution {
  if (typeof raw !== 'string' || raw.length > 4000) return {};
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof data !== 'object' || data === null) return {};
  const out: Attribution = {};
  for (const key of ATTRIBUTION_KEYS) {
    const v = (data as Record<string, unknown>)[key];
    if (typeof v === 'string' && v.trim()) out[key] = v.trim().slice(0, 300);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Staff endpoints
// ---------------------------------------------------------------------------
const optionalText = (max: number, message?: string) =>
  z
    .string()
    .trim()
    .max(max, message ?? `Use at most ${max} characters.`)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

const optionalEmail = z
  .string()
  .trim()
  .toLowerCase()
  .max(LEAD_LIMITS.emailMax)
  .refine((v) => v === '' || z.email().safeParse(v).success, 'Enter a valid email address.')
  .transform((v) => (v === '' ? null : v))
  .nullable()
  .optional();

const optionalPhone = z
  .string()
  .trim()
  .max(LEAD_LIMITS.phoneMax)
  .refine((v) => v === '' || v.replace(/\D/g, '').length >= 7, 'Enter a phone number with area code.')
  .transform((v) => (v === '' ? null : v))
  .nullable()
  .optional();

const isoDateTime = z.iso.datetime({ offset: true, error: 'Enter a valid date.' }).nullable().optional();
const uuid = z.uuid({ error: 'Invalid id.' });

const leadFields = {
  name: z.string().trim().min(1, 'Enter a name.').max(120, 'Use at most 120 characters.'),
  email: optionalEmail,
  phone: optionalPhone,
  location: optionalText(LEAD_LIMITS.addressMax),
  service: optionalText(120),
  budget: optionalText(80),
  timeline: optionalText(80),
  description: optionalText(LEAD_LIMITS.descriptionMax),
  sourceId: uuid,
  campaignId: uuid.nullable().optional(),
  ownerUserId: uuid.nullable().optional(),
  nextFollowUpAt: isoDateTime,
  consultationAt: isoDateTime,
  estimatedValueCents: z.number().int().min(0).max(1_000_000_000_00).nullable().optional(),
};

export const manualLeadSchema = z
  .object({ ...leadFields, note: optionalText(4000) })
  .strict()
  .refine((v) => v.email || v.phone, { message: 'Enter an email address or a phone number.', path: ['email'] });
export type ManualLeadInput = z.infer<typeof manualLeadSchema>;

export const leadUpdateSchema = z
  .object({
    ...leadFields,
    name: leadFields.name.optional(),
    sourceId: uuid.optional(),
    status: z.enum(LEAD_STATUSES, { error: 'Choose a status.' }).optional(),
    lostReason: z.enum(LOST_REASONS, { error: 'Choose why the lead was lost.' }).nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update.' });
export type LeadUpdateInput = z.infer<typeof leadUpdateSchema>;

export const activitySchema = z
  .object({
    kind: z.enum(LOGGABLE_ACTIVITY_KINDS, { error: 'Choose note, call, email or meeting.' }),
    body: z.string().trim().min(1, 'Write a few words about it.').max(4000),
    occurredAt: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();
export type ActivityInput = z.infer<typeof activitySchema>;

export const listQuerySchema = z.object({
  status: z.enum([...LEAD_STATUSES, 'open', 'all']).default('open'),
  owner: z.union([z.enum(['me', 'unassigned']), uuid]).optional(),
  due: z.enum(['true', 'false']).optional(),
  source: uuid.optional(),
  campaign: uuid.optional(),
  q: z.string().trim().max(100).optional(),
  sort: z.enum(['newest', 'oldest', 'follow_up']).default('newest'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
export type LeadListQuery = z.infer<typeof listQuerySchema>;
