import type { UserRole } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { toISODate } from '../../lib/dates.js';
import type { StoredSnapshot } from './consent.service.js';

type HealthOption = { key: string; label: string };

// What a student told us about their health, for the people who teach them: the latest signed
// form's ticked conditions, their notes, the (optional) doctor answer, and whether a trainer has
// read it. Health never stops a booking; this is so the instructor can adapt the practice.

/** Staff who may see health answers (accountants see money, not health). */
export const HEALTH_ROLES: UserRole[] = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'FRONT_DESK', 'TRAINER'];
export const canSeeHealth = (role: string | undefined) => !!role && (HEALTH_ROLES as string[]).includes(role);

export interface HealthSummary {
  formId: string;
  signedOn: string;
  /** Ticked conditions ("fit" excluded); empty = fit, nothing to tell. */
  conditions: { key: string; label: string; note: string | null }[];
  other: string | null;
  /** Only asked online, and only for some conditions; null = not asked or not answered. */
  doctorClearance: boolean | null;
  /** PENDING = a trainer has not marked it as read yet. */
  review: string | null;
  reviewNote: string | null;
  reviewedAt: string | null;
  reviewedBy: string | null;
}

/** The latest signed form's health answers for each student (null = no signed form yet). */
export async function healthSummaries(studentIds: string[]): Promise<Map<string, HealthSummary | null>> {
  const out = new Map<string, HealthSummary | null>(studentIds.map((id) => [id, null]));
  if (!studentIds.length) return out;
  const forms = await prisma.consentForm.findMany({
    where: { studentId: { in: studentIds }, status: 'FINALIZED' },
    orderBy: [{ formDate: 'desc' }, { createdAt: 'desc' }],
  });
  const latest = new Map<string, (typeof forms)[number]>();
  for (const f of forms) if (!latest.has(f.studentId)) latest.set(f.studentId, f);

  // Labels: the wording frozen with the form, else the template version it was made with.
  const versions = [...new Set([...latest.values()].map((f) => f.templateVersion).filter((v): v is number => v != null))];
  const templates = await prisma.consentTemplate.findMany({ where: { OR: [{ version: { in: versions } }, { isActive: true }] } });
  const optionsOf = (version: number | null): HealthOption[] => {
    const t = templates.find((x) => x.version === version) ?? templates.find((x) => x.isActive);
    return ((t?.sections as { healthOptions?: HealthOption[] } | null)?.healthOptions ?? []) as HealthOption[];
  };
  const reviewerIds = [...new Set([...latest.values()].map((f) => f.healthReviewedById).filter((v): v is string => !!v))];
  const reviewers = reviewerIds.length ? await prisma.user.findMany({ where: { id: { in: reviewerIds } }, select: { id: true, name: true } }) : [];

  for (const [studentId, f] of latest) {
    const snapshot = (f.clauseSnapshot ?? null) as StoredSnapshot | null;
    const options = snapshot?.healthOptions?.length ? snapshot.healthOptions : optionsOf(f.templateVersion);
    const labels = Object.fromEntries(options.map((o) => [o.key, o.label]));
    const flags = (f.healthFlags ?? {}) as Record<string, boolean>;
    const notes = snapshot?.online?.healthNotes ?? {};
    out.set(studentId, {
      formId: f.id,
      signedOn: toISODate(f.formDate),
      conditions: Object.keys(flags)
        .filter((k) => flags[k] && k !== 'none_fit')
        .map((k) => ({ key: k, label: labels[k] ?? k, note: notes[k]?.trim() || null })),
      other: f.healthOther?.trim() || null,
      doctorClearance: snapshot?.online?.doctorClearance ?? null,
      review: f.healthReview ?? null,
      reviewNote: f.healthReviewNote,
      reviewedAt: f.healthReviewedAt?.toISOString() ?? null,
      reviewedBy: reviewers.find((r) => r.id === f.healthReviewedById)?.name ?? null,
    });
  }
  return out;
}

export const hasHealthNote = (h: HealthSummary | null | undefined) => !!h && (h.conditions.length > 0 || !!h.other);
