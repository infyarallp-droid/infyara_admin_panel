import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { inr } from '../lib/format';
import { Badge, Button, Callout, Card, EmptyState, Loading, PageHeader, useFeedback } from '../components/ui';
import AddClass from '../components/classes/AddClass';
import EditClass from '../components/classes/EditClass';
import ClassStudents, { ROSTER_ROLES } from '../components/classes/ClassStudents';
import { DISCIPLINE_LABEL, STATUS, WHERE_LABEL, timeWord, type ClassItem } from '../components/classes/parts';
import { usePreview } from './cms/shared';

const MANAGERS = ['SUPER_ADMIN', 'ADMIN', 'MANAGER'];

/** Every class in one place: prices, class times, seats, and whether it is on the website. */
export default function Classes() {
  const { user } = useAuth();
  const canEdit = MANAGERS.includes(user?.role ?? '');
  const canSeeStudents = ROSTER_ROLES.includes(user?.role ?? '');
  const [roster, setRoster] = useState<{ id: string; name: string } | null>(null);
  const qc = useQueryClient();
  const { toast } = useFeedback();
  const preview = usePreview();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<{ id: string; tab?: 'about' | 'prices' | 'times' | 'website' } | null>(null);
  const [showClosed, setShowClosed] = useState(false);
  const { data, isLoading } = useQuery({ queryKey: ['classes'], queryFn: async () => (await api.get('/api/classes')).data.classes as ClassItem[] });
  const classes = data ?? [];
  // Whether students can actually pay online (only roles that may see payment settings get an answer).
  const payments = useQuery({
    queryKey: ['rzp-status'],
    queryFn: async () => (await api.get('/api/payments/status')).data.razorpay as { configured: boolean; mode: 'test' | 'live' | null },
    enabled: canEdit,
    retry: false,
  });
  const paymentsOff = payments.data && !payments.data.configured;

  const copy = useMutation({
    mutationFn: async (id: string) => (await api.post(`/api/classes/${id}/copy`, {})).data.class as ClassItem,
    onSuccess: (c) => {
      qc.invalidateQueries({ queryKey: ['classes'] });
      toast(`Copied as "${c.name}" (draft) — change what's different and put it on the website`);
      setEditing({ id: c.id });
    },
    onError: async (e) => toast(await apiError(e), 'error'),
  });
  const reorder = useMutation({
    mutationFn: async (ids: string[]) => (await api.put('/api/classes/order', { ids })).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['classes'] }),
    onError: async (e) => toast(await apiError(e), 'error'),
  });
  const move = (list: ClassItem[], index: number, delta: number) => {
    const target = list[index + delta];
    if (!target) return;
    const ids = classes.map((c) => c.id);
    const a = ids.indexOf(list[index].id);
    const b = ids.indexOf(target.id);
    [ids[a], ids[b]] = [ids[b], ids[a]];
    reorder.mutate(ids);
  };

  const open = classes.filter((c) => c.status !== 'CLOSED');
  const closed = classes.filter((c) => c.status === 'CLOSED');
  const groups = [
    { title: 'Regular classes', list: open.filter((c) => c.type === 'REGULAR'), page: 'Classes page' },
    { title: 'Teacher training courses', list: open.filter((c) => c.type === 'TEACHER_TRAINING'), page: 'Teacher Training page' },
  ];
  const editingItem = editing ? classes.find((c) => c.id === editing.id) : null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Classes"
        subtitle="Everything about a class in one place: its prices, class times and seats, and whether it is on the website."
        actions={canEdit && <Button onClick={() => setAdding(true)}>+ Add a class</Button>}
      />
      {paymentsOff && (
        <Callout tone="amber" title="Students can't book online yet">
          Online payment (Razorpay) isn't connected, so classes that are <strong>On website</strong> show "Ask about schedule &amp; fees" instead of a Book button, and
          enquiries come to Leads. An admin needs to add the Razorpay keys on the server (see docs/SETUP_RAZORPAY.md); booking opens straight away after that.
        </Callout>
      )}
      {payments.data?.configured && payments.data.mode === 'test' && (
        <Callout tone="blue" title="Online payment is in test mode">
          Bookings work, but no real money is taken. Switch to live Razorpay keys before taking real bookings.
        </Callout>
      )}
      {isLoading ? (
        <Loading />
      ) : !classes.length ? (
        <EmptyState title="No classes yet" action={canEdit && <Button onClick={() => setAdding(true)}>+ Add a class</Button>}>
          Add your first class: its prices, when it runs, and a short description for the website.
        </EmptyState>
      ) : (
        <>
          {groups.map((g) =>
            g.list.length ? (
              <section key={g.title} className="space-y-3">
                <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">
                  {g.title} <span className="font-normal normal-case tracking-normal">· shown in this order on the {g.page}</span>
                </h2>
                {g.list.map((c, i) => (
                  <ClassRow
                    key={c.id}
                    item={c}
                    canEdit={canEdit}
                    onEdit={(tab) => setEditing({ id: c.id, tab })}
                    onCopy={() => copy.mutate(c.id)}
                    onView={() => preview(c.type === 'TEACHER_TRAINING' ? '/teacher-training' : '/classes')}
                    onStudents={canSeeStudents ? () => setRoster({ id: c.id, name: c.name }) : undefined}
                    onUp={i > 0 ? () => move(g.list, i, -1) : undefined}
                    onDown={i < g.list.length - 1 ? () => move(g.list, i, 1) : undefined}
                    busy={reorder.isPending || copy.isPending}
                  />
                ))}
              </section>
            ) : null,
          )}
          {closed.length > 0 && (
            <section className="space-y-3">
              <button type="button" className="text-sm font-semibold text-slate-500 hover:text-slate-700" onClick={() => setShowClosed(!showClosed)}>
                {showClosed ? '▾' : '▸'} Closed classes ({closed.length})
              </button>
              {showClosed &&
                closed.map((c) => <ClassRow key={c.id} item={c} canEdit={canEdit} onEdit={(tab) => setEditing({ id: c.id, tab })} onCopy={() => copy.mutate(c.id)} busy={copy.isPending} />)}
            </section>
          )}
        </>
      )}
      {adding && <AddClass onClose={() => setAdding(false)} />}
      {roster && <ClassStudents classId={roster.id} name={roster.name} onClose={() => setRoster(null)} />}
      {editingItem && <EditClass key={editingItem.id} item={editingItem} canEdit={canEdit} startTab={editing?.tab} onClose={() => setEditing(null)} />}
    </div>
  );
}

function ClassRow({
  item,
  canEdit,
  onEdit,
  onCopy,
  onView,
  onStudents,
  onUp,
  onDown,
  busy,
}: {
  item: ClassItem;
  canEdit: boolean;
  onEdit: (tab?: 'about' | 'prices' | 'times' | 'website') => void;
  onCopy: () => void;
  onView?: () => void;
  /** Opens the list of current students (with health notes); missing for roles that can't see it. */
  onStudents?: () => void;
  onUp?: () => void;
  onDown?: () => void;
  busy: boolean;
}) {
  const s = STATUS[item.status];
  const deposit = item.depositPaise ? ` · ${inr(item.depositPaise)} deposit` : '';
  return (
    <Card className="!p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="text-left text-base font-semibold text-slate-900 hover:text-brand" onClick={() => onEdit()}>
              {item.name}
            </button>
            <Badge tone={s.tone}>{s.label}</Badge>
            <span className="text-xs text-slate-500">
              {item.where ? WHERE_LABEL[item.where] : 'Where: not set'}
              {item.discipline ? ` · ${DISCIPLINE_LABEL[item.discipline]}` : ''}
            </span>
          </div>
          <p className="text-sm text-slate-600">
            {item.prices.length ? (
              item.prices.map((p) => `${p.name} ${inr(p.totalPaise)}`).join(' · ') + deposit
            ) : (
              <button type="button" className="text-amber-700 hover:underline" onClick={() => onEdit('prices')}>
                No prices yet — add one
              </button>
            )}
          </p>
          {item.times.length ? (
            <ul className="space-y-0.5 text-sm">
              {item.times.map((t) => (
                <li key={t.id} className="flex flex-wrap items-center gap-2 text-slate-600">
                  <span>{t.name}</span>
                  <span className={`text-xs ${t.seats != null && t.booked >= t.seats ? 'font-semibold text-red-600' : 'text-slate-400'}`}>
                    {t.seats != null ? (t.booked >= t.seats ? `Full (${t.seats} seats)` : `${t.booked} of ${t.seats} booked`) : `${t.booked} booked · no seat limit`}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <button type="button" className="text-sm text-amber-700 hover:underline" onClick={() => onEdit('times')}>
              No {timeWord(item.type, true).toLowerCase()} yet — add one
            </button>
          )}
          {item.status !== 'LIVE' && item.status !== 'CLOSED' && item.missingToGoLive.length > 0 && (
            <p className="text-xs text-slate-500">To put it on the website: {item.missingToGoLive.join(', ').toLowerCase()}.</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {onStudents && (
            <Button variant="ghost" onClick={onStudents}>
              Students
            </Button>
          )}
          <Button variant="ghost" onClick={() => onEdit()}>
            {item.status === 'DRAFT' && item.missingToGoLive.length ? 'Finish setting up' : canEdit ? 'Edit' : 'View'}
          </Button>
          {item.type === 'TEACHER_TRAINING' && canEdit && item.status !== 'CLOSED' && (
            <Button variant="ghost" onClick={() => onEdit('times')}>
              Add next group
            </Button>
          )}
          {canEdit && (
            <Button variant="subtle" disabled={busy} onClick={onCopy}>
              Copy
            </Button>
          )}
          {onView && (item.status === 'LIVE' || item.status === 'PAUSED') && (
            <Button variant="subtle" onClick={onView}>
              See on website
            </Button>
          )}
          {canEdit && (onUp || onDown) && (
            <span className="ml-1 flex flex-col">
              <button type="button" aria-label={`Move ${item.name} up`} disabled={!onUp || busy} onClick={onUp} className="rounded px-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30">
                ▲
              </button>
              <button type="button" aria-label={`Move ${item.name} down`} disabled={!onDown || busy} onClick={onDown} className="rounded px-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30">
                ▼
              </button>
            </span>
          )}
        </div>
      </div>
    </Card>
  );
}
