import fs from 'node:fs/promises';
import path from 'node:path';
import { prisma } from '../../lib/prisma.js';
import { env } from '../../lib/env.js';
import { HttpError } from '../../lib/http.js';
import { businessDate, toISODate } from '../../lib/dates.js';
import { putObject, uploadDir } from '../../lib/storage.js';
import { generateConsentPdf, type ConsentSnapshot, type SignatureImage } from '../../lib/pdf/consentPdf.js';
import { summarizePayment } from '../billing/billing.service.js';
import { invoiceSummarySelect } from '../enrollments/enrollments.service.js';

// Shared by the staff consent screens and by online bookings (which create an
// already-finalised form when the booking is confirmed).

export const EMPTY_SNAPSHOT: ConsentSnapshot = { healthOptions: [], clauses: { safety: [], policies: [], conduct: [], final: [] } };
export const DEFAULT_TITLE = 'Student Consent, Risk Acknowledgement & Code of Conduct';

export const formInclude = {
  student: true,
  uploads: { orderBy: { uploadedAt: 'desc' as const } },
  enrollment: {
    include: {
      coursePlan: { include: { course: true } },
      classTiming: true,
      invoices: { select: invoiceSummarySelect, orderBy: { createdAt: 'asc' as const } },
    },
  },
};

/** What a finalised form freezes: the wording, the student's details and the period. */
export interface StoredSnapshot extends ConsentSnapshot {
  title?: string;
  student?: {
    fullName: string;
    studentCode: string | null;
    mobile: string;
    email: string | null;
    isMinor: boolean;
    emergencyContactName: string | null;
    emergencyContactRelation: string | null;
    emergencyContactPhone: string | null;
  };
  period?: { start: string; end: string } | null;
  /** Answers only an online form has. */
  online?: {
    healthNotes?: Record<string, string>;
    doctorClearance?: boolean | null;
    /** Further consents ticked, verbatim (data use, refund policy, teacher-training attendance). */
    extraConsents?: string[];
  };
}

/** How an online form was signed (ConsentForm.signatureEvidence). */
export interface SignatureEvidence {
  method: 'DRAWN' | 'TYPED';
  name: string;
  guardian?: { name: string; relation: string; phone: string; method: 'DRAWN' | 'TYPED' } | null;
  ip?: string | null;
  userAgent?: string | null;
  bookingNo?: string | null;
}

/** Fee position shown on the form: live from the enrolment's invoice while it is a draft. */
export function liveFee(form: {
  enrollment: { pricePaise: bigint; discountPaise: bigint; invoices: Parameters<typeof summarizePayment>[0] } | null;
  feePaise: bigint | null;
  amountPaidPaise: bigint | null;
  balancePaise: bigint | null;
}) {
  if (!form.enrollment) return { feePaise: form.feePaise, amountPaidPaise: form.amountPaidPaise, balancePaise: form.balancePaise };
  const net = form.enrollment.pricePaise - form.enrollment.discountPaise;
  const pay = summarizePayment(form.enrollment.invoices);
  if (pay.status === 'NONE') return { feePaise: net, amountPaidPaise: 0n, balancePaise: net };
  return { feePaise: pay.totalPaise, amountPaidPaise: pay.paidPaise, balancePaise: pay.balancePaise };
}

/** Read a stored signature. New ones are data URLs; older ones are file URLs. */
export async function loadSignature(value: string | null): Promise<SignatureImage | null> {
  if (!value) return null;
  try {
    const m = /^data:(image\/[a-z]+);base64,(.+)$/.exec(value);
    if (m) return { mime: m[1], bytes: Buffer.from(m[2], 'base64') };
    const local = `${env.API_PUBLIC_URL}/uploads/`;
    if (value.startsWith(local)) {
      const full = path.resolve(uploadDir, decodeURIComponent(value.slice(local.length)));
      if (!full.startsWith(uploadDir + path.sep)) return null;
      return { mime: full.endsWith('.png') ? 'image/png' : 'image/jpeg', bytes: await fs.readFile(full) };
    }
    if (/^https:\/\//.test(value)) {
      const resp = await fetch(value, { signal: AbortSignal.timeout(8000) });
      if (!resp.ok) return null;
      return { mime: resp.headers.get('content-type') ?? 'image/png', bytes: Buffer.from(await resp.arrayBuffer()) };
    }
  } catch {
    // A signature that cannot be read leaves a blank line on the PDF rather than failing it.
  }
  return null;
}

export const loadForm = (id: string) => prisma.consentForm.findUnique({ where: { id }, include: formInclude });
export type FullForm = NonNullable<Awaited<ReturnType<typeof loadForm>>>;

const signedAtLabel = (at: Date) =>
  new Intl.DateTimeFormat('en-IN', { timeZone: env.BUSINESS_TIMEZONE, dateStyle: 'medium', timeStyle: 'short' }).format(at);

/** Build the PDF for a form: from the frozen snapshot once finalised, from live data while a draft. */
export async function buildConsentPdf(form: FullForm): Promise<Buffer> {
  const frozen = form.status === 'FINALIZED' ? (form.clauseSnapshot as unknown as StoredSnapshot | null) : null;
  const template = frozen
    ? null
    : (form.templateVersion != null
        ? await prisma.consentTemplate.findFirst({ where: { version: form.templateVersion } })
        : null) ?? (await prisma.consentTemplate.findFirst({ where: { isActive: true }, orderBy: { version: 'desc' } }));
  const snapshot: ConsentSnapshot = frozen ?? (template?.sections as unknown as ConsentSnapshot | undefined) ?? EMPTY_SNAPSHOT;
  if (!snapshot.clauses || !Array.isArray(snapshot.healthOptions)) {
    throw new HttpError(409, 'The consent template is incomplete — review it under Consent Templates before generating the PDF');
  }
  const student = frozen?.student ?? form.student;
  const fee = form.status === 'DRAFT' ? liveFee(form) : form;
  const period =
    frozen?.period ??
    (form.enrollment ? { start: toISODate(form.enrollment.startDate), end: toISODate(form.enrollment.endDate) } : null);
  const evidence = form.signatureEvidence as unknown as SignatureEvidence | null;
  const online = frozen?.online;
  const signedOnline =
    form.source === 'ONLINE' && form.signedAt
      ? [`Signed online on ${signedAtLabel(form.signedAt)}`, evidence?.ip ? `IP ${evidence.ip}` : null, evidence?.bookingNo ? `Booking ${evidence.bookingNo}` : null]
          .filter(Boolean)
          .join('  ·  ')
      : null;

  return generateConsentPdf({
    title: frozen?.title ?? template?.title ?? DEFAULT_TITLE,
    consentId: form.id,
    templateVersion: form.templateVersion,
    status: form.status,
    studentName: student.fullName,
    studentCode: student.studentCode,
    mobile: student.mobile,
    email: student.email,
    isMinor: student.isMinor,
    formDate: toISODate(form.formDate),
    finalizedDate: form.finalizedAt ? businessDate(form.finalizedAt) : null,
    batchTiming: form.batchTimingLabel,
    emergencyContactName: student.emergencyContactName,
    emergencyContactRelation: student.emergencyContactRelation,
    emergencyContactPhone: student.emergencyContactPhone,
    courseName: form.courseName,
    planTitle: form.planTitle,
    periodStart: period?.start,
    periodEnd: period?.end,
    feeRupees: paiseToRupees(fee.feePaise),
    paidRupees: paiseToRupees(fee.amountPaidPaise),
    balanceRupees: paiseToRupees(fee.balancePaise),
    healthFlags: (form.healthFlags as Record<string, boolean>) ?? {},
    healthOther: form.healthOther,
    snapshot,
    studentSignature: await loadSignature(form.studentSignatureUrl),
    studentSignedDate: form.studentSignedDate ? toISODate(form.studentSignedDate) : null,
    guardianSignature: await loadSignature(form.guardianSignatureUrl),
    guardianSignedDate: form.guardianSignedDate ? toISODate(form.guardianSignedDate) : null,
    studentSignatureText: evidence?.method === 'TYPED' ? evidence.name : null,
    guardianName: evidence?.guardian?.name ?? null,
    guardianRelation: evidence?.guardian?.relation ?? null,
    guardianSignatureText: evidence?.guardian?.method === 'TYPED' ? evidence.guardian.name : null,
    healthNotes: online?.healthNotes ?? null,
    doctorClearance: online?.doctorClearance ?? null,
    extraConsents: online?.extraConsents,
    signedOnline,
  });
}

const paiseToRupees = (v: bigint | null | undefined) => (v == null ? null : Number(v) / 100);

/** Keep a copy of a finalised form's PDF in file storage (best effort: it can always be regenerated). */
export async function archiveConsentPdf(id: string, pdf?: Buffer): Promise<string | null> {
  try {
    let bytes = pdf;
    if (!bytes) {
      const form = await loadForm(id);
      if (!form || form.status !== 'FINALIZED') return null;
      bytes = await buildConsentPdf(form);
    }
    const stored = await putObject('consent', `consent-${id}.pdf`, bytes, 'application/pdf');
    await prisma.consentForm.update({ where: { id }, data: { pdfUrl: stored.url } });
    return stored.url;
  } catch (err) {
    console.error(`[consent] could not archive PDF for form ${id} (form is finalized; PDF is served on demand)`, err);
    return null;
  }
}
