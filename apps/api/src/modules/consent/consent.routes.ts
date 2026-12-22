import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { asyncHandler, HttpError } from '../../lib/http.js';
import { dateOnly, requireISODate, today, toISODate } from '../../lib/dates.js';
import { audit } from '../../lib/audit.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { getObject, putObject } from '../../lib/storage.js';
import type { ConsentSnapshot } from '../../lib/pdf/consentPdf.js';
import { invoiceSummarySelect } from '../enrollments/enrollments.service.js';
import { archiveConsentPdf, buildConsentPdf, DEFAULT_TITLE, EMPTY_SNAPSHOT, formInclude, liveFee, loadForm, type StoredSnapshot } from './consent.service.js';

export const consentRouter = Router();
consentRouter.use(requireAuth);

const SCAN_TYPES: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/heic': '.heic',
  'application/pdf': '.pdf',
};
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
const idParam = (value: string, what = 'consent form') => {
  const parsed = z.string().uuid().safeParse(value);
  if (!parsed.success) throw new HttpError(400, `Invalid ${what} id`);
  return parsed.data;
};

// ───────────── Templates (editable default content) ─────────────

consentRouter.get(
  '/templates',
  asyncHandler(async (_req, res) => {
    const templates = await prisma.consentTemplate.findMany({ orderBy: { version: 'desc' } });
    res.json({ ok: true, templates });
  }),
);

consentRouter.get(
  '/templates/active',
  asyncHandler(async (_req, res) => {
    const template = await prisma.consentTemplate.findFirst({
      where: { isActive: true },
      orderBy: { version: 'desc' },
    });
    if (!template) throw new HttpError(404, 'No active consent template');
    res.json({ ok: true, template });
  }),
);

const templateSchema = z.object({
  title: z.string().min(2),
  sections: z.object({
    healthOptions: z.array(z.object({ key: z.string(), label: z.string() })),
    clauses: z.object({
      safety: z.array(z.string()),
      policies: z.array(z.string()),
      conduct: z.array(z.string()),
      final: z.array(z.string()),
      /** Extra clauses for online classes (website bookings); a default is used when absent. */
      online: z.array(z.string()).optional(),
    }),
    /** Health keys that need a doctor's clearance before booking online; a default list is used when absent. */
    highRiskKeys: z.array(z.string()).optional(),
  }),
  activate: z.boolean().default(true),
});

// Create a NEW version (never edits a past finalized snapshot).
consentRouter.post(
  '/templates',
  requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER'),
  asyncHandler(async (req, res) => {
    const input = templateSchema.parse(req.body);
    const template = await prisma.$transaction(async (tx) => {
      const latest = await tx.consentTemplate.findFirst({ orderBy: { version: 'desc' } });
      const version = (latest?.version ?? 0) + 1;
      if (input.activate) {
        await tx.consentTemplate.updateMany({ data: { isActive: false }, where: { isActive: true } });
      }
      return tx.consentTemplate.create({
        data: { version, title: input.title, sections: input.sections, isActive: input.activate, updatedBy: req.user!.sub },
      });
    });
    res.status(201).json({ ok: true, template });
  }),
);

consentRouter.post(
  '/templates/:id/activate',
  requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER'),
  asyncHandler(async (req, res) => {
    const id = idParam(req.params.id, 'template');
    const template = await prisma.$transaction(async (tx) => {
      if (!(await tx.consentTemplate.findUnique({ where: { id } }))) throw new HttpError(404, 'Template not found');
      await tx.consentTemplate.updateMany({ data: { isActive: false }, where: { isActive: true } });
      return tx.consentTemplate.update({ where: { id }, data: { isActive: true } });
    });
    res.json({ ok: true, template });
  }),
);

// ───────────── Consent forms ─────────────

/** A signature-pad image: PNG/JPEG data URL, capped so a draft row stays small. */
const signatureDataUrl = z
  .string()
  .max(700_000, 'Signature image is too large')
  .regex(/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/, 'Signature must be a PNG or JPEG image');

const formSchema = z.object({
  studentId: z.string().uuid(),
  enrollmentId: z.string().uuid().optional(),
  batchTimingLabel: z.string().max(120).optional(),
  formDate: z.string(),
  healthFlags: z.record(z.boolean()).optional(),
  healthOther: z.string().max(1000).optional(),
  consentSafetyAck: z.boolean().optional(),
  studioPoliciesAck: z.boolean().optional(),
  codeOfConductAck: z.boolean().optional(),
  finalAck: z.boolean().optional(),
  studentSignatureDataUrl: signatureDataUrl.optional(),
  guardianSignatureDataUrl: signatureDataUrl.optional(),
  studentSignedDate: z.string().optional(),
  guardianSignedDate: z.string().optional(),
});

// Create a draft consent form for a student (optionally for one of their enrolments).
// Re-uses an open draft for the same student + enrolment, so a double click on
// "New Consent Form" never leaves duplicate drafts behind.
consentRouter.post(
  '/forms',
  requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'FRONT_DESK'),
  asyncHandler(async (req, res) => {
    const input = formSchema.parse(req.body);
    const formDate = requireISODate(input.formDate, 'Form date');

    const result = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "students" WHERE "id" = ${input.studentId}::uuid FOR UPDATE`;
      if (!locked.length) throw new HttpError(404, 'Student not found');

      const enr = input.enrollmentId
        ? await tx.enrollment.findUnique({
            where: { id: input.enrollmentId },
            include: {
              coursePlan: { include: { course: true } },
              classTiming: true,
              invoices: { select: invoiceSummarySelect },
            },
          })
        : null;
      if (input.enrollmentId && !enr) throw new HttpError(404, 'Enrollment not found');
      if (enr && enr.studentId !== input.studentId) {
        throw new HttpError(400, 'That enrolment belongs to a different student');
      }

      const openDraft = await tx.consentForm.findFirst({
        where: { studentId: input.studentId, enrollmentId: input.enrollmentId ?? null, status: 'DRAFT' },
        orderBy: { createdAt: 'desc' },
      });
      if (openDraft) return { form: openDraft, reused: true };

      const activeTpl = await tx.consentTemplate.findFirst({ where: { isActive: true }, orderBy: { version: 'desc' } });
      const fee = enr
        ? {
            courseName: enr.coursePlan.course.name,
            planTitle: enr.coursePlan.title,
            ...liveFee({ enrollment: enr, feePaise: null, amountPaidPaise: null, balancePaise: null }),
          }
        : {};

      const form = await tx.consentForm.create({
        data: {
          studentId: input.studentId,
          enrollmentId: input.enrollmentId,
          templateVersion: activeTpl?.version,
          batchTimingLabel: input.batchTimingLabel ?? enr?.classTiming?.label ?? null,
          formDate: dateOnly(formDate),
          ...fee,
          healthFlags: input.healthFlags ?? {},
          healthOther: input.healthOther,
          consentSafetyAck: input.consentSafetyAck ?? false,
          studioPoliciesAck: input.studioPoliciesAck ?? false,
          codeOfConductAck: input.codeOfConductAck ?? false,
          finalAck: input.finalAck ?? false,
        },
      });
      return { form, reused: false };
    });
    res.status(result.reused ? 200 : 201).json({ ok: true, ...result });
  }),
);

consentRouter.get(
  '/forms/:id',
  asyncHandler(async (req, res) => {
    const form = await prisma.consentForm.findUnique({ where: { id: idParam(req.params.id) }, include: formInclude });
    if (!form) throw new HttpError(404, 'Consent form not found');
    // A draft shows the live fee position; a finalised form keeps what was recorded at signing.
    const fee = form.status === 'DRAFT' ? liveFee(form) : {};
    // Show the wording this form was (or will be) signed against.
    const template =
      (form.templateVersion != null
        ? await prisma.consentTemplate.findFirst({ where: { version: form.templateVersion } })
        : null) ?? (await prisma.consentTemplate.findFirst({ where: { isActive: true }, orderBy: { version: 'desc' } }));
    res.json({
      ok: true,
      form: { ...form, ...fee },
      sections: form.clauseSnapshot ?? template?.sections ?? EMPTY_SNAPSHOT,
      templateTitle: template?.title ?? DEFAULT_TITLE,
    });
  }),
);

// Update draft fields + signatures. Signatures are stored with the draft itself
// (not in external file storage), so saving a draft cannot fail on a storage outage.
consentRouter.put(
  '/forms/:id',
  requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'FRONT_DESK', 'TRAINER'),
  asyncHandler(async (req, res) => {
    const id = idParam(req.params.id);
    const input = formSchema.partial({ studentId: true, formDate: true }).parse(req.body);
    const existing = await prisma.consentForm.findUnique({ where: { id } });
    if (!existing) throw new HttpError(404, 'Consent form not found');
    if (existing.status === 'FINALIZED') throw new HttpError(409, 'Form is finalized and cannot be edited');

    const optDate = (v: string | undefined, field: string) => (v ? dateOnly(requireISODate(v, field)) : undefined);
    const data: Record<string, unknown> = {
      batchTimingLabel: input.batchTimingLabel,
      healthFlags: input.healthFlags,
      healthOther: input.healthOther,
      consentSafetyAck: input.consentSafetyAck,
      studioPoliciesAck: input.studioPoliciesAck,
      codeOfConductAck: input.codeOfConductAck,
      finalAck: input.finalAck,
      studentSignatureUrl: input.studentSignatureDataUrl,
      guardianSignatureUrl: input.guardianSignatureDataUrl,
      studentSignedDate: optDate(input.studentSignedDate, 'Student signed date'),
      guardianSignedDate: optDate(input.guardianSignedDate, 'Guardian signed date'),
    };
    if (input.guardianSignatureDataUrl && !input.guardianSignedDate && !existing.guardianSignedDate) {
      data.guardianSignedDate = dateOnly(today());
    }
    Object.keys(data).forEach((k) => data[k] === undefined && delete data[k]);

    // Guard against a finalise that landed between the read and this write.
    const updated = await prisma.consentForm.updateMany({ where: { id, status: 'DRAFT' }, data });
    if (updated.count === 0) throw new HttpError(409, 'Form is finalized and cannot be edited');
    const form = await prisma.consentForm.findUniqueOrThrow({ where: { id } });
    res.json({ ok: true, form });
  }),
);

// GET /forms/:id/pdf — download / open / print.
// Works for drafts too (blank signature lines) so the form can be printed and
// signed on paper, then uploaded as a signed scan.
consentRouter.get(
  '/forms/:id/pdf',
  asyncHandler(async (req, res) => {
    const form = await loadForm(idParam(req.params.id));
    if (!form) throw new HttpError(404, 'Consent form not found');
    const pdf = await buildConsentPdf(form);
    const name = `consent-${form.student.fullName.replace(/[^A-Za-z0-9]+/g, '-').slice(0, 40) || 'form'}-${toISODate(form.formDate)}`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${name}.pdf"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(pdf);
  }),
);

// Finalize: validate, freeze the wording + student details, and confirm the PDF renders.
// The form only becomes FINALIZED after the PDF has been generated successfully,
// so a failure leaves the draft exactly as it was. Repeating the call is harmless.
consentRouter.post(
  '/forms/:id/finalize',
  requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'FRONT_DESK', 'TRAINER'),
  asyncHandler(async (req, res) => {
    const id = idParam(req.params.id);
    const form = await loadForm(id);
    if (!form) throw new HttpError(404, 'Consent form not found');
    const pdfPath = `/api/consent/forms/${id}/pdf`;
    if (form.status === 'FINALIZED') {
      return res.json({ ok: true, form, pdfPath, pdfUrl: form.pdfUrl, alreadyFinalized: true });
    }

    // The form asks with one tick that covers sections 2 to 5; each is still recorded.
    if (!form.consentSafetyAck || !form.studioPoliciesAck || !form.codeOfConductAck || !form.finalAck) {
      throw new HttpError(400, 'Tick "I have read and agree to sections 2 to 5" before finalizing');
    }
    // Signed either on the signature pad, or on paper with the signed copy uploaded.
    if (!form.studentSignatureUrl && !form.uploads.length) {
      throw new HttpError(400, 'Student signature is required — sign on the pad, or upload the signed paper copy first');
    }

    const template =
      (form.templateVersion != null
        ? await prisma.consentTemplate.findFirst({ where: { version: form.templateVersion } })
        : null) ?? (await prisma.consentTemplate.findFirst({ where: { isActive: true }, orderBy: { version: 'desc' } }));
    if (!template) throw new HttpError(409, 'No consent template is available — create one under Consent Templates');

    const fee = liveFee(form);
    const snapshot: StoredSnapshot = {
      ...(template.sections as unknown as ConsentSnapshot),
      title: template.title,
      student: {
        fullName: form.student.fullName,
        studentCode: form.student.studentCode,
        mobile: form.student.mobile,
        email: form.student.email,
        isMinor: form.student.isMinor,
        emergencyContactName: form.student.emergencyContactName,
        emergencyContactRelation: form.student.emergencyContactRelation,
        emergencyContactPhone: form.student.emergencyContactPhone,
      },
      period: form.enrollment
        ? { start: toISODate(form.enrollment.startDate), end: toISODate(form.enrollment.endDate) }
        : null,
    };
    const finalizedAt = new Date();
    const frozen = {
      status: 'FINALIZED' as const,
      clauseSnapshot: snapshot as unknown as object,
      templateVersion: template.version,
      finalizedAt,
      finalizedById: req.user!.sub,
      feePaise: fee.feePaise,
      amountPaidPaise: fee.amountPaidPaise,
      balancePaise: fee.balancePaise,
    };

    // 1) Prove the PDF can be generated from exactly what will be saved.
    let pdf: Buffer;
    try {
      pdf = await buildConsentPdf({ ...form, ...frozen, clauseSnapshot: snapshot as never });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      console.error(`[consent] PDF generation failed for form ${id}`, err);
      throw new HttpError(500, 'The PDF could not be generated. Your draft is saved and unchanged — please try again.');
    }

    // 2) Flip DRAFT → FINALIZED exactly once, even if two requests race.
    const flipped = await prisma.consentForm.updateMany({ where: { id, status: 'DRAFT' }, data: frozen });

    // 3) Archive a copy in file storage when available (best effort — the PDF can
    //    always be regenerated from the frozen record).
    const pdfUrl = flipped.count === 1 ? await archiveConsentPdf(id, pdf) : null;
    const updated = await loadForm(id);
    res.json({ ok: true, form: updated, pdfPath, pdfUrl: pdfUrl ?? updated?.pdfUrl ?? null, alreadyFinalized: flipped.count === 0 });
  }),
);

// Trainer review of the health conditions a student declared (online bookings arrive as PENDING).
consentRouter.post(
  '/forms/:id/health-review',
  requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'TRAINER'),
  asyncHandler(async (req, res) => {
    const id = idParam(req.params.id);
    const input = z
      .object({ status: z.enum(['CLEARED', 'NOT_SUITABLE']), note: z.string().trim().max(1000).optional() })
      .parse(req.body);
    if (input.status === 'NOT_SUITABLE' && !input.note) throw new HttpError(400, 'Say why, so the studio can explain it to the student');
    const form = await prisma.consentForm.findUnique({ where: { id }, select: { id: true } });
    if (!form) throw new HttpError(404, 'Consent form not found');
    const updated = await prisma.consentForm.update({
      where: { id },
      data: { healthReview: input.status, healthReviewNote: input.note ?? null, healthReviewedById: req.user!.sub, healthReviewedAt: new Date() },
    });
    await audit(prisma, { userId: req.user!.sub, action: 'CONSENT_HEALTH_REVIEWED', entity: 'consent_form', entityId: id, meta: { status: input.status } });
    res.json({ ok: true, form: updated });
  }),
);

// Upload the photo/scan of the physically-signed form, linked to this consent record.
consentRouter.post(
  '/forms/:id/uploads',
  requireRole('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'FRONT_DESK', 'TRAINER'),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const id = idParam(req.params.id);
    if (!req.file) throw new HttpError(400, 'No file uploaded');
    const ext = SCAN_TYPES[req.file.mimetype];
    if (!ext) throw new HttpError(400, 'Upload a photo (JPG, PNG, WEBP, HEIC) or a PDF of the signed form');
    if (req.file.size === 0) throw new HttpError(400, 'The uploaded file is empty');
    const form = await prisma.consentForm.findUnique({ where: { id } });
    if (!form) throw new HttpError(404, 'Consent form not found');

    let stored;
    try {
      stored = await putObject('consent-signed', `signed${ext}`, req.file.buffer, req.file.mimetype);
    } catch (err) {
      console.error(`[consent] signed-copy upload failed for form ${id}`, err);
      throw new HttpError(503, 'File storage is unavailable, so the signed copy was not saved. Please try again shortly.');
    }
    const record = await prisma.consentUpload.create({
      data: {
        consentFormId: form.id,
        fileUrl: stored.url,
        fileKey: stored.key,
        fileName: path.basename(req.file.originalname).slice(0, 150),
        mimeType: req.file.mimetype,
        sizeBytes: req.file.size,
        uploadedBy: req.user!.sub,
        note: typeof req.body.note === 'string' ? req.body.note.slice(0, 300) : null,
      },
    });
    res.status(201).json({ ok: true, upload: record });
  }),
);

// GET /uploads/:uploadId/file — the signed copy, served only to signed-in staff.
consentRouter.get(
  '/uploads/:uploadId/file',
  asyncHandler(async (req, res) => {
    const record = await prisma.consentUpload.findUnique({ where: { id: idParam(req.params.uploadId, 'upload') } });
    if (!record) throw new HttpError(404, 'File not found');
    if (!record.fileKey) throw new HttpError(409, 'This older upload can only be opened from its original link');
    let data: Buffer;
    try {
      data = await getObject(record.fileKey);
    } catch {
      throw new HttpError(404, 'The stored file could not be found');
    }
    res.setHeader('Content-Type', record.mimeType ?? 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename="${(record.fileName ?? 'signed-consent').replace(/[^\w.\- ]+/g, '_')}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(data);
  }),
);
