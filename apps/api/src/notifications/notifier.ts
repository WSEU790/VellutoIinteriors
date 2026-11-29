import { config } from '../config/env.js';
import { logger } from '../lib/logger.js';
import type { LeadWebhookPayload } from '../leads/service.js';

/**
 * Notification hooks for new leads. Add an email/SMS/CRM notifier by
 * implementing `LeadNotifier` and registering it in `createNotifiers()`.
 * Notifier failures are logged and never fail the customer's submission —
 * the lead is already safely stored.
 */
export interface LeadNotifier {
  name: string;
  notify(lead: LeadWebhookPayload): Promise<void>;
}

class LogNotifier implements LeadNotifier {
  name = 'log';
  async notify(lead: LeadWebhookPayload) {
    logger.info({ leadId: lead.id, source: lead.source, renovationType: lead.renovationType, attachments: lead.attachments.length }, 'New lead received');
  }
}

class WebhookNotifier implements LeadNotifier {
  name = 'webhook';
  constructor(private url: string, private secret?: string) {}
  async notify(lead: LeadWebhookPayload) {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(this.secret ? { 'X-Webhook-Secret': this.secret } : {}) },
      body: JSON.stringify({ event: 'lead.created', lead }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`Webhook responded ${res.status}`);
  }
}

export function createNotifiers(): LeadNotifier[] {
  const list: LeadNotifier[] = [new LogNotifier()];
  if (config.webhookUrl) list.push(new WebhookNotifier(config.webhookUrl, config.webhookSecret));
  return list;
}

export async function dispatch(notifiers: LeadNotifier[], lead: LeadWebhookPayload) {
  await Promise.all(
    notifiers.map((n) =>
      n.notify(lead).catch((err: unknown) => logger.error({ notifier: n.name, leadId: lead.id, err: err instanceof Error ? err.message : err }, 'Lead notifier failed')),
    ),
  );
}
