import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Archive, CirclePlus, Handshake, House, Mail, MessageSquareText, Pencil, Phone, Sparkles, Star, Users } from 'lucide-react';
import {
  MAINTENANCE_PLAN_LABELS,
  MAINTENANCE_PLANS,
  PREFERRED_CONTACT_LABELS,
  type CustomerHistoryEntry,
  type CustomerMatch,
  type CustomerMatchesResponse,
  type LeadActivity,
  type MaintenancePlan,
  type PreferredContact,
  type PropertyInfo,
} from '@velluto/shared';
import { apiGet } from '../lib/api';
import { formatDate } from '../lib/format';
import { describeActivity } from './leads';
import { describeOpportunityActivity } from './pipeline';
import type { TimelineItem } from './record';
import { Field, SelectField } from './ui';


/** Opens the address in the phone's or browser's map app. */
export function mapLink(address: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
}

export function MaintenanceBadge({ plan }: { plan: MaintenancePlan }) {
  if (plan === 'none') return null;
  return <span className="badge-teal">{MAINTENANCE_PLAN_LABELS[plan]}</span>;
}

// ---------------------------------------------------------------------------
// Property form fields (new customer, add/edit property, lead conversion)
// ---------------------------------------------------------------------------

export interface PropertyFormValue {
  label: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  state: string;
  postalCode: string;
  accessNotes: string;
  maintenancePlan: MaintenancePlan;
  maintenanceSince: string;
}

export function emptyProperty(overrides: Partial<PropertyFormValue> = {}): PropertyFormValue {
  return { label: '', addressLine1: '', addressLine2: '', city: '', state: 'FL', postalCode: '', accessNotes: '', maintenancePlan: 'none', maintenanceSince: '', ...overrides };
}

/**
 * Best guess at city, state and ZIP from a lead's free-text location
 * ("Delray Beach, FL 33483", "Boca Raton 33432", "33483", "Jupiter").
 */
export function propertyFromLocation(location: string | null): Partial<PropertyFormValue> {
  const text = location?.trim() ?? '';
  if (!text) return {};
  const full = /^(.+?)\s*,\s*([A-Za-z]{2})\.?\s*(\d{5}(?:-\d{4})?)?$/.exec(text);
  if (full) return { city: full[1]!, state: full[2]!.toUpperCase(), postalCode: full[3] ?? '' };
  const cityZip = /^(.+?)[\s,]+(\d{5}(?:-\d{4})?)$/.exec(text);
  if (cityZip) return { city: cityZip[1]!, postalCode: cityZip[2]! };
  if (/^\d{5}(-\d{4})?$/.test(text)) return { postalCode: text };
  return { city: text };
}

export function propertyToForm(p: PropertyInfo): PropertyFormValue {
  return {
    label: p.label ?? '',
    addressLine1: p.addressLine1,
    addressLine2: p.addressLine2 ?? '',
    city: p.city,
    state: p.state,
    postalCode: p.postalCode ?? '',
    accessNotes: p.accessNotes ?? '',
    maintenancePlan: p.maintenancePlan,
    maintenanceSince: p.maintenanceSince ?? '',
  };
}

/** The request body for a property. */
export function propertyPayload(v: PropertyFormValue) {
  return { ...v, maintenanceSince: v.maintenancePlan === 'none' || !v.maintenanceSince ? null : v.maintenanceSince };
}

export function PropertyFields({
  value,
  onChange,
  errors = {},
  prefix = '',
}: {
  value: PropertyFormValue;
  onChange: (patch: Partial<PropertyFormValue>) => void;
  errors?: Record<string, string>;
  /** Field-error key prefix, e.g. "property." when nested in a larger request. */
  prefix?: string;
}) {
  const err = (k: keyof PropertyFormValue) => errors[`${prefix}${k}`];
  const set = (k: keyof PropertyFormValue) => (e: { target: { value: string } }) => onChange({ [k]: e.target.value });
  return (
    <div className="space-y-4">
      <Field label="Street address" value={value.addressLine1} onChange={set('addressLine1')} error={err('addressLine1')} autoComplete="off" />
      <Field label="Unit, suite (optional)" value={value.addressLine2} onChange={set('addressLine2')} error={err('addressLine2')} autoComplete="off" />
      <div className="grid gap-4 sm:grid-cols-[1fr_5rem_7rem]">
        <Field label="City" value={value.city} onChange={set('city')} error={err('city')} autoComplete="off" />
        <Field label="State" value={value.state} onChange={set('state')} error={err('state')} maxLength={2} autoComplete="off" />
        <Field label="ZIP" inputMode="numeric" value={value.postalCode} onChange={set('postalCode')} error={err('postalCode')} autoComplete="off" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Label (optional)" placeholder="Home, Rental, Condo…" value={value.label} onChange={set('label')} error={err('label')} autoComplete="off" />
        <SelectField
          label="Maintenance plan"
          value={value.maintenancePlan}
          onChange={(v) => onChange({ maintenancePlan: v as MaintenancePlan })}
          options={MAINTENANCE_PLANS.map((p) => ({ value: p, label: MAINTENANCE_PLAN_LABELS[p] }))}
        />
      </div>
      {value.maintenancePlan !== 'none' && (
        <Field label="Plan started" type="date" value={value.maintenanceSince} onChange={set('maintenanceSince')} error={err('maintenanceSince')} />
      )}
      <div>
        <label htmlFor={`${prefix}accessNotes`} className="label">
          Access notes (optional)
        </label>
        <textarea
          id={`${prefix}accessNotes`}
          className="input min-h-[4rem]"
          placeholder="Gate code, parking, pets, best entrance…"
          value={value.accessNotes}
          onChange={set('accessNotes')}
          maxLength={2000}
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Duplicate checks
// ---------------------------------------------------------------------------

/** Existing customers with this email or phone number, checked as the user types. */
export function useCustomerMatches(email: string, phone: string, exclude?: string): CustomerMatch[] {
  const [matches, setMatches] = useState<CustomerMatch[]>([]);
  useEffect(() => {
    const e = email.trim();
    const digits = phone.replace(/\D/g, '');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && digits.length < 7) {
      setMatches([]);
      return;
    }
    const ctrl = new AbortController();
    const t = window.setTimeout(() => {
      const q = new URLSearchParams();
      if (e) q.set('email', e);
      if (digits.length >= 7) q.set('phone', digits);
      if (exclude) q.set('exclude', exclude);
      apiGet<CustomerMatchesResponse>(`/api/customers/matches?${q.toString()}`, ctrl.signal)
        .then((r) => setMatches(r.items))
        .catch(() => {});
    }, 350);
    return () => {
      window.clearTimeout(t);
      ctrl.abort();
    };
  }, [email, phone, exclude]);
  return matches;
}

export function matchedOnText(on: ('email' | 'phone')[]): string {
  return on.length === 2 ? 'same email and phone' : on[0] === 'email' ? 'same email' : 'same phone';
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

const CUSTOMER_FIELD_LABELS: Record<string, string> = {
  kind: 'Type',
  name: 'Name',
  companyName: 'Company',
  email: 'Email',
  phone: 'Phone',
  secondaryPhone: 'Other phone',
  preferredContact: 'Preferred contact',
  billingAddress: 'Billing address',
  status: 'Status',
  owner: 'Account owner',
  source: 'Source',
};

const PROPERTY_FIELD_LABELS: Record<string, string> = {
  label: 'Label',
  addressLine1: 'Street address',
  addressLine2: 'Unit',
  city: 'City',
  state: 'State',
  postalCode: 'ZIP',
  maintenanceSince: 'Plan started',
};

function describeCustomerValue(field: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return 'none';
  if (field === 'preferredContact') return PREFERRED_CONTACT_LABELS[value as PreferredContact] ?? String(value);
  if (field === 'kind') return value === 'business' ? 'Business' : 'Individual';
  if (field === 'status') return value === 'archived' ? 'Archived' : 'Active';
  if (field === 'maintenancePlan') return MAINTENANCE_PLAN_LABELS[value as MaintenancePlan] ?? String(value);
  if (field === 'maintenanceSince') return formatDate(String(value));
  return String(value);
}

type Changes = Record<string, { from: unknown; to: unknown }>;

function propertyChangeLines(changes: Changes): string[] {
  return Object.entries(changes).map(([field, c]) => {
    if (field === 'archived') return c.to ? 'Archived' : 'Restored';
    if (field === 'isPrimary') return c.to ? 'Made the primary property' : 'No longer the primary property';
    if (field === 'accessNotes') return 'Access notes updated';
    if (field === 'maintenancePlan') return `Maintenance plan: ${describeCustomerValue(field, c.from)} → ${describeCustomerValue(field, c.to)}`;
    return `${PROPERTY_FIELD_LABELS[field] ?? field}: ${describeCustomerValue(field, c.from)} → ${describeCustomerValue(field, c.to)}`;
  });
}

const OWN_KIND = {
  note: { icon: MessageSquareText, label: 'Note' },
  call: { icon: Phone, label: 'Call' },
  email: { icon: Mail, label: 'Email' },
  meeting: { icon: Users, label: 'Meeting' },
} as const;

/** One entry of the combined customer history, in plain language. */
export function describeCustomerEntry(entry: CustomerHistoryEntry): TimelineItem {
  const byline = entry.kind === 'created' ? null : entry.author?.fullName;
  if (entry.lead) {
    const { icon, title, lines } = describeActivity(entry as unknown as LeadActivity);
    return {
      id: entry.id,
      icon,
      title,
      lines,
      occurredAt: entry.occurredAt,
      byline,
      tag: (
        <Link to={`/leads/${entry.lead.id}`} className="text-gold-light hover:underline">
          Lead: {entry.lead.name}
        </Link>
      ),
    };
  }
  if (entry.opportunity) {
    const { icon, title, lines } = describeOpportunityActivity(entry as unknown as Parameters<typeof describeOpportunityActivity>[0]);
    return {
      id: entry.id,
      icon,
      title,
      lines,
      occurredAt: entry.occurredAt,
      byline: entry.author?.fullName,
      tag: (
        <Link to={`/pipeline/${entry.opportunity.id}`} className="text-teal-300 hover:underline">
          Opportunity: {entry.opportunity.title}
        </Link>
      ),
    };
  }
  const d = entry.details;
  const base = { id: entry.id, occurredAt: entry.occurredAt, byline };
  switch (entry.kind) {
    case 'created':
      return { ...base, icon: Sparkles, title: d.via === 'lead' ? `Customer created from a lead by ${entry.author?.fullName ?? 'staff'}` : `Customer created by ${entry.author?.fullName ?? 'staff'}`, lines: [] };
    case 'note':
    case 'call':
    case 'email':
    case 'meeting':
      return { ...base, icon: OWN_KIND[entry.kind].icon, title: OWN_KIND[entry.kind].label, lines: entry.body ? [entry.body] : [] };
    case 'updated': {
      const changes = (d.changes ?? {}) as Changes;
      return {
        ...base,
        icon: Pencil,
        title: 'Details updated',
        lines: Object.entries(changes).map(([f, c]) => `${CUSTOMER_FIELD_LABELS[f] ?? f}: ${describeCustomerValue(f, c.from)} → ${describeCustomerValue(f, c.to)}`),
      };
    }
    case 'lead_linked':
      return {
        ...base,
        icon: Handshake,
        title: `Lead linked: ${String(d.leadName ?? 'a lead')}`,
        lines: [d.service, d.address].filter((x): x is string => typeof x === 'string' && x !== ''),
      };
    case 'property_added':
      return {
        ...base,
        icon: House,
        title: 'Property added',
        lines: [
          [d.label, d.address].filter(Boolean).join(': '),
          ...(d.maintenancePlan && d.maintenancePlan !== 'none' ? [MAINTENANCE_PLAN_LABELS[d.maintenancePlan as MaintenancePlan]] : []),
        ],
      };
    case 'property_updated': {
      const changes = (d.changes ?? {}) as Changes;
      const archived = changes.archived?.to === true;
      return { ...base, icon: archived ? Archive : changes.isPrimary?.to ? Star : House, title: `Property updated: ${String(d.address ?? '')}`, lines: propertyChangeLines(changes) };
    }
    default:
      return { ...base, icon: CirclePlus, title: entry.kind, lines: entry.body ? [entry.body] : [] };
  }
}

