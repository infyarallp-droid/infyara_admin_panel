import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, apiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate } from '../lib/format';
import { Badge, Button, Input, useFeedback } from './ui';

// What a student told us about their health on their latest signed form, for the people who
// teach them. Health never stops a booking: the instructor reads it and adapts the practice,
// then marks it as read (optionally noting how they will adapt).

export interface HealthSummary {
  formId: string;
  signedOn: string;
  conditions: { key: string; label: string; note: string | null }[];
  other: string | null;
  doctorClearance: boolean | null;
  review: string | null;
  reviewNote: string | null;
  reviewedAt: string | null;
  reviewedBy: string | null;
}

/** Roles the API lets mark a health note as read. */
const READERS = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'TRAINER'];
export const hasHealthNote = (h: HealthSummary | null | undefined) => !!h && (h.conditions.length > 0 || !!h.other);

export function HealthNote({ health, invalidate, compact }: { health: HealthSummary | null | undefined; invalidate: string[][]; compact?: boolean }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const { toast } = useFeedback();
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState('');
  const markRead = useMutation({
    mutationFn: async () => (await api.post(`/api/consent/forms/${health!.formId}/health-review`, { status: 'CLEARED', ...(note.trim() && { note: note.trim() }) })).data,
    onSuccess: () => {
      setNoting(false);
      setNote('');
      for (const key of invalidate) qc.invalidateQueries({ queryKey: key });
      toast('Marked as read');
    },
    onError: async (e) => toast(await apiError(e), 'error'),
  });

  if (health === undefined) return null;
  if (!health) return <p className="text-sm text-slate-400">No signed form yet.</p>;
  if (!hasHealthNote(health)) {
    return (
      <p className="text-sm text-green-700">
        Fit — nothing to tell
        {compact ? '' : ` (form signed ${fmtDate(health.signedOn)})`}.
      </p>
    );
  }
  const read = health.review === 'CLEARED' || health.review === 'NOT_SUITABLE';
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm">
      <ul className="space-y-1">
        {health.conditions.map((c) => (
          <li key={c.key}>
            <span className="font-medium text-slate-900">{c.label}</span>
            {c.note && <span className="text-slate-700"> — {c.note}</span>}
          </li>
        ))}
        {health.other && (
          <li>
            <span className="font-medium text-slate-900">Also:</span> <span className="text-slate-700">{health.other}</span>
          </li>
        )}
      </ul>
      {health.doctorClearance !== null && <p className="mt-1 text-xs text-slate-600">Doctor has cleared them to exercise: {health.doctorClearance ? 'yes' : 'no / not sure'}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {read ? (
          <span className="text-xs text-slate-600">
            ✓ Read{health.reviewedBy ? ` by ${health.reviewedBy}` : ''}
            {health.reviewedAt ? ` on ${fmtDate(health.reviewedAt)}` : ''}
            {health.reviewNote ? ` — ${health.reviewNote}` : ''}
          </span>
        ) : (
          <>
            <Badge tone="amber">Not read by a trainer yet</Badge>
            {READERS.includes(user?.role ?? '') && !noting && (
              <button type="button" className="text-xs font-medium text-brand hover:underline" onClick={() => setNoting(true)}>
                Mark as read
              </button>
            )}
          </>
        )}
        {!compact && <span className="text-xs text-slate-400">· form signed {fmtDate(health.signedOn)}</span>}
      </div>
      {noting && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <div className="min-w-[14rem] flex-1">
            <Input placeholder="How you'll adapt, e.g. offer props, avoid deep forward folds (optional)" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
          </div>
          <Button onClick={() => markRead.mutate()} disabled={markRead.isPending}>
            {markRead.isPending ? 'Saving…' : 'Mark as read'}
          </Button>
          <Button variant="ghost" onClick={() => setNoting(false)}>
            Cancel
          </Button>
        </div>
      )}
    </div>
  );
}
