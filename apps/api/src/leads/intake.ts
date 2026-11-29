import { Router } from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import type { Config } from '../config/env.js';
import { dispatch, type LeadNotifier } from '../notifications/notifier.js';
import { parseAttribution, publicLeadSchema } from './schemas.js';
import { toWebhookPayload, type IntakeFile, type LeadService } from './service.js';

/** Identify real image content by magic bytes; never trust the client's MIME type. */
export function sniffImage(buf: Buffer): { mime: string; ext: string } | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  if (buf.toString('ascii', 4, 8) === 'ftyp') {
    const brand = buf.toString('ascii', 8, 12);
    if (['heic', 'heix', 'hevc', 'heim', 'heis', 'mif1', 'msf1'].includes(brand)) return { mime: 'image/heic', ext: 'heic' };
  }
  return null;
}

/**
 * POST /api/leads: the website's consultation form (public, rate-limited).
 * The contract is unchanged from the original intake: multipart fields plus
 * up to N images, a honeypot field, 201 { id, receivedAt } on success.
 */
export function publicLeadsRouter(leads: LeadService, notifiers: LeadNotifier[], config: Pick<Config, 'uploadMaxFiles' | 'uploadMaxBytes'>) {
  const router = Router();

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { files: config.uploadMaxFiles, fileSize: config.uploadMaxBytes, fields: 20, fieldSize: 16 * 1024 },
  });

  const submitLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 8,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many submissions. Please wait a few minutes and try again.' },
  });

  router.post('/', submitLimiter, (req, res, next) => {
    upload.array('images', config.uploadMaxFiles)(req, res, (err: unknown) => {
      if (err instanceof multer.MulterError) {
        const msg =
          err.code === 'LIMIT_FILE_SIZE'
            ? `Each image must be under ${Math.round(config.uploadMaxBytes / 1024 / 1024)} MB.`
            : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE'
              ? `Please attach no more than ${config.uploadMaxFiles} images.`
              : 'Your upload could not be processed.';
        return res.status(400).json({ error: msg, fieldErrors: { images: msg } });
      }
      if (err) return next(err);
      next();
    });
  });

  router.post('/', async (req, res, next) => {
    try {
      // Honeypot: real visitors never fill this hidden field. Silently discard bots.
      if (typeof req.body.website === 'string' && req.body.website.trim() !== '') {
        req.log.warn('Lead honeypot triggered; submission discarded');
        return res.status(201).json({ id: 'received', receivedAt: new Date().toISOString() });
      }

      const body: Record<string, unknown> = { ...req.body };
      for (const k of ['name', 'email', 'phone', 'location', 'renovationType', 'budget', 'timeline', 'description', 'consent']) body[k] ??= '';
      delete body.attribution;
      delete body.website;
      const parsed = publicLeadSchema.safeParse(body);
      if (!parsed.success) {
        const fieldErrors: Record<string, string> = {};
        for (const issue of parsed.error.issues) fieldErrors[String(issue.path[0] ?? 'form')] ??= issue.message;
        return res.status(422).json({ error: 'Please review the highlighted fields.', fieldErrors });
      }

      const uploaded = (req.files as Express.Multer.File[] | undefined) ?? [];
      const files: IntakeFile[] = [];
      for (const f of uploaded) {
        const kind = sniffImage(f.buffer);
        if (!kind) {
          const msg = 'Please upload JPG, PNG, WEBP or HEIC images only.';
          return res.status(400).json({ error: msg, fieldErrors: { images: msg } });
        }
        files.push({ buffer: f.buffer, originalName: f.originalname, mimeType: kind.mime, ext: kind.ext });
      }

      const lead = await leads.intake({
        input: parsed.data,
        files,
        attribution: parseAttribution(req.body.attribution),
        meta: { ip: req.ip, userAgent: req.get('user-agent')?.slice(0, 300), referrer: req.get('referer')?.slice(0, 300) },
      });
      void dispatch(notifiers, toWebhookPayload(lead));
      res.status(201).json({ id: lead.id, receivedAt: lead.created_at.toISOString() });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
