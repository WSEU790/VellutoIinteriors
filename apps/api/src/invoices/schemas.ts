import { z } from 'zod';

const uuid = z.uuid({ error: 'Invalid id.' });
const day = z.iso.date({ error: 'Enter a valid date.' });
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters.`)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

export const invoiceListSchema = z.object({
  status: z.enum(['all', 'draft', 'open', 'overdue', 'paid', 'void', 'issued']).default('all'),
  q: z.string().trim().max(100).optional(),
  customer: uuid.optional(),
  project: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

/** A draft from billing items: chosen items, or the next one, or everything left (final). */
export const invoiceCreateSchema = z
  .object({
    paymentItemIds: z.array(uuid).min(1).max(50).optional(),
    final: z.boolean().optional(),
    notes: optionalText(2000),
  })
  .strict()
  .refine((v) => !(v.final && v.paymentItemIds), { message: 'Choose items, or the final invoice.', path: ['paymentItemIds'] });
export type InvoiceCreateInput = z.infer<typeof invoiceCreateSchema>;

export const invoiceDraftSchema = z
  .object({
    lines: z
      .array(
        z
          .object({
            paymentItemId: uuid,
            description: z.string().trim().min(1, 'Describe the line.').max(200),
            amountCents: z.number({ error: 'Enter an amount.' }).int('Use whole cents.').refine((v) => v !== 0, 'Enter an amount.'),
          })
          .strict(),
      )
      .min(1, 'Add at least one line.')
      .max(50)
      .refine((ls) => new Set(ls.map((l) => l.paymentItemId)).size === ls.length, 'Bill each item once.'),
    dueDate: day.nullable().optional(),
    notes: optionalText(2000),
  })
  .strict();
export type InvoiceDraftInput = z.infer<typeof invoiceDraftSchema>;

export const invoiceIssueSchema = z.object({ issueDate: day.optional(), dueDate: day.optional() }).strict();
export type InvoiceIssueInput = z.infer<typeof invoiceIssueSchema>;

export const allocationSchema = z
  .object({ invoiceId: uuid, amountCents: z.number().int().min(1, 'Enter an amount above zero.').max(100_000_000_000).optional() })
  .strict();
export type AllocationInput = z.infer<typeof allocationSchema>;

export const paymentListSchema = z.object({
  q: z.string().trim().max(100).optional(),
  customer: uuid.optional(),
  project: uuid.optional(),
  unallocated: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const statementSchema = z
  .object({ from: day.optional(), to: day.optional() })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { message: 'The period must end after it starts.', path: ['to'] });

export const billingSettingsSchema = z
  .object({
    defaultDueDays: z.number().int('Use whole days.').min(0, 'Use 0 to 365 days.').max(365, 'Use 0 to 365 days.').nullable(),
    invoiceNotes: optionalText(2000),
    statementNotes: optionalText(2000),
  })
  .strict();
export type BillingSettingsInput = z.infer<typeof billingSettingsSchema>;
