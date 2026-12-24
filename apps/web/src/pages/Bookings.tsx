import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiError, openProtected } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate, fmtDateTime, inr, timeAgo } from '../lib/format';
import { Badge, Button, Callout, Card, EmptyState, Field, Input, Loading, Modal, PageHeader, Pagination, Select, Tabs, Textarea, useFeedback, type Tone } from '../components/ui';

// Online bookings from the website. Bookings are confirmed when paid; the "Needs your OK" tab only
// appears if a booking is ever held for review (only a course flagged as needing a certificate, none today).

const STATUS: Record<string, { label: string; tone: Tone }> = {
  DRAFT: { label: 'Not finished', tone: 'slate' },
  PAYMENT_PENDING: { label: 'Paying', tone: 'blue' },
  UNDER_REVIEW: { label: 'Needs your OK', tone: 'amber' },
  CONFIRMED: { label: 'Confirmed', tone: 'green' },
  DECLINED: { label: 'Said no', tone: 'red' },
  CANCELLED: { label: 'Cancelled', tone: 'slate' },
  EXPIRED: { label: 'Expired', tone: 'slate' },
};
const REASON: Record<string, string> = { CERTIFICATE: 'Certificate', HEALTH: 'Health' };
const MANAGERS = ['SUPER_ADMIN', 'ADMIN', 'MANAGER'];
/** Where an unfinished booking stopped, in the words of the website's steps. */
const STOPPED_AT: Record<string, string> = { DETAILS: 'Their details', HEALTH: 'Health questions', TRAINING: 'Practice questions', SIGN: 'Agree & sign', PAY: 'Payment' };

type TabValue = 'REVIEW' | 'CONFIRMED' | 'PAYMENT_PENDING' | 'UNFINISHED' | 'DECLINED' | 'CANCELLED' | '';

export default function Bookings() {
  const [tab, setTab] = useState<TabValue>('CONFIRMED');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);
  const params = new URLSearchParams({ page: String(page), ...(tab && { status: tab }), ...(q && { q }) });
  const { data, isLoading } = useQuery({ queryKey: ['bookings', params.toString()], queryFn: async () => (await api.get(`/api/bookings?${params}`)).data });
  const counts = data?.counts ?? {};
  const unfinished = tab === 'UNFINISHED';

  return (
    <div className="space-y-6">
      <PageHeader
        title="Bookings"
        subtitle="Bookings made on the website. Every booking is confirmed as soon as it is paid, including teacher training. If a student tells us about a health condition, the trainer gets a note to adapt their practice; the booking is not held."
      />
      <Tabs<TabValue>
        value={tab}
        onChange={(v) => (setTab(v), setPage(1))}
        tabs={[
          ...(counts.UNDER_REVIEW || tab === 'REVIEW' ? [{ value: 'REVIEW' as const, label: 'Needs your OK', count: counts.UNDER_REVIEW ?? 0 }] : []),
          { value: 'CONFIRMED', label: 'Confirmed', count: counts.CONFIRMED ?? 0 },
          { value: 'PAYMENT_PENDING', label: 'Paying now' },
          { value: 'UNFINISHED', label: "Didn't finish", count: counts.UNFINISHED ?? 0 },
          { value: 'DECLINED', label: 'Said no' },
          { value: 'CANCELLED', label: 'Cancelled' },
          { value: '', label: 'All' },
        ]}
      />
      <Card>
        {unfinished && (
          <Callout tone="blue" title="Started a booking but didn't pay">
            The last 30 days, most recent first. These students chose a class and signed up, so a quick call often helps — they may have a question, or a problem paying. Rows marked{' '}
            <strong>Booked since</strong> have already booked that class, so there is no need to call.
          </Callout>
        )}
        <div className={`mb-4 ${unfinished ? 'mt-4' : ''}`}>
          <Input placeholder="Search booking number, name, mobile or course" value={q} onChange={(e) => (setQ(e.target.value), setPage(1))} />
        </div>
        {isLoading ? (
          <Loading />
        ) : !data?.bookings?.length ? (
          <EmptyState title={tab === 'REVIEW' ? 'Nothing needs your OK' : unfinished ? 'Everyone who started a booking finished it' : 'No bookings here'}>
            {tab === 'REVIEW' ? 'Bookings that need your OK appear here, oldest first.' : undefined}
          </EmptyState>
        ) : (
          <>
            <div className="-mx-5 overflow-x-auto">
              <table className="w-full min-w-[760px] text-sm">
                <thead>
                  <tr className="border-b border-slate-100 text-left text-xs uppercase tracking-wide text-slate-400">
                    <th className="px-5 py-2 font-medium">Booking</th>
                    <th className="py-2 font-medium">Student</th>
                    <th className="py-2 font-medium">Class</th>
                    <th className="py-2 font-medium">Starts</th>
                    {unfinished ? (
                      <>
                        <th className="py-2 font-medium">Stopped at</th>
                        <th className="px-5 py-2 font-medium">Last active</th>
                      </>
                    ) : (
                      <>
                        <th className="py-2 text-right font-medium">Paid</th>
                        <th className="px-5 py-2 font-medium">Status</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {data.bookings.map((b: any) => {
                    const waitingHours = b.reviewStartedAt ? (Date.now() - new Date(b.reviewStartedAt).getTime()) / 3_600_000 : 0;
                    return (
                      <tr key={b.id} className="cursor-pointer border-b border-slate-50 hover:bg-slate-50" onClick={() => setOpenId(b.id)}>
                        <td className="px-5 py-2.5 font-mono text-xs">{b.bookingNo}</td>
                        <td className="py-2.5">
                          <div className="font-medium">{b.account.fullName}</div>
                          {unfinished ? (
                            <a href={`tel:${b.account.mobile}`} onClick={(e) => e.stopPropagation()} className="font-mono text-xs text-brand hover:underline">
                              {b.account.mobile}
                            </a>
                          ) : (
                            <div className="font-mono text-xs text-slate-400">{b.account.mobile}</div>
                          )}
                        </td>
                        <td className="py-2.5">
                          <div>{b.course}</div>
                          <div className="text-xs text-slate-500">
                            {b.plan}
                            {b.batch ? ` · ${b.batch}` : ''}
                            {b.mode === 'ONLINE' ? ' · Online' : ''}
                          </div>
                        </td>
                        <td className="py-2.5">{fmtDate(b.startDate)}</td>
                        {unfinished ? (
                          <>
                            <td className="py-2.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span>{STOPPED_AT[b.stoppedAt] ?? '—'}</span>
                                {b.bookedSince && <Badge tone="green">Booked since</Badge>}
                              </div>
                            </td>
                            <td className="px-5 py-2.5">
                              <div>{timeAgo(b.updatedAt)}</div>
                              {b.status === 'EXPIRED' && <div className="text-xs text-slate-400">no longer open</div>}
                            </td>
                          </>
                        ) : (
                          <>
                            <td className="py-2.5 text-right">
                              {b.amountDuePaise ? inr(b.amountDuePaise) : '—'}
                              {b.isDeposit && <div className="text-xs text-slate-400">deposit</div>}
                            </td>
                            <td className="px-5 py-2.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <Badge tone={STATUS[b.status]?.tone}>{STATUS[b.status]?.label ?? b.status}</Badge>
                                {b.status === 'UNDER_REVIEW' &&
                                  b.reviewReasons.map((r: string) => (
                                    <Badge key={r} tone="blue">
                                      {REASON[r] ?? r}
                                    </Badge>
                                  ))}
                                {b.status === 'UNDER_REVIEW' && b.repliedAt && <Badge tone="green">Replied</Badge>}
                                {b.status === 'UNDER_REVIEW' && b.hasOffer && <Badge>Offer sent</Badge>}
                              </div>
                              {b.status === 'UNDER_REVIEW' && b.reviewStartedAt && (
                                <div className={`mt-0.5 text-xs ${waitingHours >= 48 ? 'font-medium text-red-600' : 'text-slate-400'}`}>waiting {timeAgo(b.reviewStartedAt).replace(' ago', '')}</div>
                              )}
                            </td>
                          </>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
          </>
        )}
      </Card>
      {openId && <BookingDetail id={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}

// ───────────────────────── Detail ─────────────────────────

type Action = 'approve' | 'info' | 'offer' | 'decline' | null;

function BookingDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const { user } = useAuth();
  const { toast } = useFeedback();
  const [action, setAction] = useState<Action>(null);
  const { data, isLoading } = useQuery({ queryKey: ['booking', id], queryFn: async () => (await api.get(`/api/bookings/${id}`)).data });
  const b = data?.booking;
  const role = user?.role ?? '';
  const manager = MANAGERS.includes(role);
  const canApprove = manager || (role === 'TRAINER' && b?.reviewReasons.every((r: string) => r === 'HEALTH'));
  const open = (path: string) => openProtected(path).catch(async (e) => toast(await apiError(e), 'error'));

  return (
    <Modal title={b ? `Booking ${b.bookingNo}` : 'Booking'} onClose={onClose} wide>
      {isLoading || !b ? (
        <Loading />
      ) : (
        <div className="space-y-6 text-sm">
          <StatusCallout b={b} />

          <Section title="Booking">
            <Grid>
              <Info label="Student" value={`${b.account.fullName} · ${b.account.mobile}`} />
              <Info label="Class" value={`${b.course.name} — ${b.plan.title}`} />
              <Info label="Class time / group" value={b.batch ? b.batch.label : b.mode === 'ONLINE' ? 'Online' : '—'} />
              <Info label="Period" value={`${fmtDate(b.startDate)} to ${fmtDate(b.endDate)}`} />
              {b.feePaise && <Info label="Fee" value={inr(b.feePaise)} />}
              {b.amountDuePaise && <Info label={b.isDeposit ? 'Deposit' : 'Amount'} value={inr(b.amountDuePaise)} />}
            </Grid>
            <div className="mt-3 flex flex-wrap gap-3">
              {b.studentId && (
                <Link to={`/students/${b.studentId}`} className="font-medium text-brand hover:underline">
                  Open student profile →
                </Link>
              )}
              {b.consentFormId && (
                <button type="button" className="font-medium text-brand hover:underline" onClick={() => open(`/api/consent/forms/${b.consentFormId}/pdf`)}>
                  Open signed consent form →
                </button>
              )}
              {b.leadId && (
                <Link to="/leads" className="font-medium text-brand hover:underline">
                  Lead created — call before booking →
                </Link>
              )}
            </div>
          </Section>

          {b.details && (
            <Section title="About the student">
              <Grid>
                <Info label="Date of birth" value={`${fmtDate(b.details.dob)} (age ${age(b.details.dob, b.startDate)})`} />
                {b.details.gender && <Info label="Gender" value={b.details.gender} />}
                <Info label="Address" value={b.details.address} />
                <Info label="Emergency contact" value={`${b.details.emergencyContact.name} (${b.details.emergencyContact.relation}) · ${b.details.emergencyContact.phone}`} />
              </Grid>
            </Section>
          )}

          {b.health && (
            <Section title="Health">
              <HealthAnswers b={b} />
            </Section>
          )}

          {b.training && (
            <Section title="Teacher training answers">
              <Grid>
                <Info label="Practice" value={`${b.training.practiceMonths} months${b.training.practiceMonths < 6 ? ' (less than 6)' : ''}`} />
                {b.training.styles && <Info label="Styles" value={b.training.styles} />}
                {b.training.attendAll !== undefined && <Info label="Can attend every session" value={b.training.attendAll ? 'Yes' : 'No'} />}
                {b.training.goals && <Info label="Hopes to get" value={b.training.goals} />}
              </Grid>
            </Section>
          )}

          {b.documents.length > 0 && (
            <Section title="Files">
              <ul className="space-y-2">
                {b.documents.map((d: any) => (
                  <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2">
                    <span>
                      <Badge tone="blue">{d.kind === 'CERTIFICATE' ? 'Certificate' : "Doctor's note"}</Badge> <span className="ml-1">{d.fileName ?? d.mimeType}</span>
                      <span className="ml-2 text-xs text-slate-400">{fmtDateTime(d.createdAt)}</span>
                    </span>
                    <Button variant="ghost" onClick={() => open(`/api/bookings/${b.id}/documents/${d.id}/file`)}>
                      Open
                    </Button>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {(b.studentMessage || b.studentReply) && (
            <Section title="Messages">
              {b.studentMessage && (
                <p className="rounded-xl bg-slate-50 px-3 py-2">
                  <span className="text-xs text-slate-500">
                    To the student
                    {b.infoRequestedAt ? ` · ${fmtDateTime(b.infoRequestedAt)}` : ''}:
                  </span>
                  <br />
                  {b.studentMessage}
                </p>
              )}
              {b.studentReply && (
                <p className="mt-2 rounded-xl bg-green-50 px-3 py-2">
                  <span className="text-xs text-slate-500">Student replied · {fmtDateTime(b.repliedAt)}:</span>
                  <br />
                  {b.studentReply}
                </p>
              )}
            </Section>
          )}

          {b.signature && (
            <Section title="Signature">
              <p className="text-slate-700">
                {b.signature.method === 'DRAWN' ? 'Drawn' : 'Typed'} by {b.signature.name} on {fmtDateTime(b.signature.at)}
                {b.signature.ip ? ` · IP ${b.signature.ip}` : ''}
              </p>
              {b.signature.guardian && (
                <p className="mt-1 text-slate-700">
                  Guardian: {b.signature.guardian.name} ({b.signature.guardian.relation}) · {b.signature.guardian.phone}
                </p>
              )}
            </Section>
          )}

          {data.payment && (
            <Section title="Payment">
              <p className="text-slate-700">
                {inr(data.payment.amountPaise)} · {data.payment.status.toLowerCase().replace('_', ' ')}
                {data.payment.paidAt ? ` · ${fmtDateTime(data.payment.paidAt)}` : ''}
              </p>
              {data.payment.transactions.map((t: any) => (
                <p key={t.id} className="mt-1 text-xs text-slate-500">
                  {t.gatewayPaymentId} · {t.method ?? '—'} · {t.status}
                  {Number(t.refundedPaise) > 0 ? ` · refunded ${inr(t.refundedPaise)}` : ''}
                </p>
              ))}
            </Section>
          )}

          {b.reviewNote && (
            <Section title="Note for the teaching team">
              <p>{b.reviewNote}</p>
            </Section>
          )}

          {b.status === 'UNDER_REVIEW' && (
            <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-4">
              {canApprove && !b.offer && <Button onClick={() => setAction('approve')}>Approve</Button>}
              <Button variant="ghost" onClick={() => setAction('info')}>
                Ask for more info
              </Button>
              {manager && !b.offer && (
                <Button variant="ghost" onClick={() => setAction('offer')}>
                  Offer another class
                </Button>
              )}
              {manager && (
                <Button variant="danger" onClick={() => setAction('decline')}>
                  Say no and refund
                </Button>
              )}
              {!canApprove && <p className="w-full text-xs text-slate-500">A manager needs to check the certificate on this booking.</p>}
            </div>
          )}
        </div>
      )}
      {b && action === 'approve' && <ApproveForm b={b} onClose={() => setAction(null)} />}
      {b && action === 'info' && <MessageForm b={b} kind="info" onClose={() => setAction(null)} />}
      {b && action === 'decline' && <MessageForm b={b} kind="decline" onClose={() => setAction(null)} />}
      {b && action === 'offer' && <OfferForm b={b} onClose={() => setAction(null)} />}
    </Modal>
  );
}

function StatusCallout({ b }: { b: any }) {
  if (b.status === 'UNDER_REVIEW' && b.offer) {
    return (
      <Callout tone="blue" title="Waiting for the student to answer your offer">
        {b.offer.course} — {b.offer.plan}, starting {fmtDate(b.offer.startDate)}. They can accept (confirmed straight away) or take a full refund.
      </Callout>
    );
  }
  if (b.status === 'UNDER_REVIEW') {
    return (
      <Callout tone="amber" title={`Check the ${b.reviewReasons.map((r: string) => (REASON[r] ?? r).toLowerCase()).join(' and ')}`}>
        Paid {inr(b.amountDuePaise)}{b.isDeposit ? ' deposit' : ''}, held until you decide. The seat is kept for this student meanwhile. Waiting {timeAgo(b.reviewStartedAt).replace(' ago', '')}.
      </Callout>
    );
  }
  if (b.status === 'CONFIRMED') {
    return (
      <Callout tone="green" title="Confirmed">
        The student, enrolment, invoice, receipt and signed consent form were created{b.confirmedAt ? ` on ${fmtDateTime(b.confirmedAt)}` : ''}.
      </Callout>
    );
  }
  if (b.status === 'DECLINED') return <Callout tone="red" title="You said no — payment refunded">{b.studentMessage}</Callout>;
  return null;
}

function HealthAnswers({ b }: { b: any }) {
  const ticked = Object.keys(b.health.flags).filter((k) => b.health.flags[k]);
  const conditions = ticked.filter((k) => k !== 'none_fit');
  return (
    <div className="space-y-2">
      {conditions.length === 0 ? (
        <p className="text-green-700">Declared fit to participate — no conditions ticked.</p>
      ) : (
        <ul className="space-y-1.5">
          {conditions.map((k) => (
            <li key={k} className={`rounded-xl px-3 py-2 ${b.highRisk.includes(k) ? 'bg-red-50' : 'bg-amber-50'}`}>
              <span className="font-medium">{b.healthLabels[k] ?? k}</span>
              {b.highRisk.includes(k) && <Badge tone="red">needs doctor's clearance</Badge>}
              {b.health.notes?.[k] && <span className="block text-slate-600">{b.health.notes[k]}</span>}
            </li>
          ))}
        </ul>
      )}
      {b.health.doctorClearance !== undefined && b.health.doctorClearance !== null && (
        <p>Doctor's clearance to exercise: <strong>{b.health.doctorClearance ? 'Yes' : 'No'}</strong></p>
      )}
      {b.health.other && (
        <p>
          <span className="text-slate-500">Other:</span> {b.health.other}
        </p>
      )}
    </div>
  );
}

function useBookingAction(b: any, onDone: () => void, success: string) {
  const qc = useQueryClient();
  const { toast } = useFeedback();
  const [error, setError] = useState('');
  const m = useMutation({
    mutationFn: async ({ path, body }: { path: string; body: unknown }) => (await api.post(`/api/bookings/${b.id}/${path}`, body)).data,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['bookings'] });
      qc.invalidateQueries({ queryKey: ['booking', b.id] });
      toast(success);
      onDone();
    },
    onError: async (e) => setError(await apiError(e)),
  });
  return { run: (path: string, body: unknown) => m.mutate({ path, body }), pending: m.isPending, error };
}

function ApproveForm({ b, onClose }: { b: any; onClose: () => void }) {
  const [note, setNote] = useState('');
  const act = useBookingAction(b, onClose, 'Booking confirmed — the student has been told');
  return (
    <Modal
      title="Approve booking"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={act.pending} onClick={() => act.run('approve', { note: note.trim() || undefined })}>
            {act.pending ? 'Confirming…' : 'Approve and confirm'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-slate-600">
          This confirms the place: the student record, enrolment in {b.batch?.label ?? 'the class'}, invoice{b.isDeposit ? ' (balance due a week before the start)' : ''}, receipt and signed
          consent form are created now.
        </p>
        {b.reviewReasons.includes('HEALTH') && (
          <Field label="Note for the teaching team (optional)" hint="Shown with the student's health review, e.g. modifications to offer.">
            <Textarea rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Avoid deep forward folds; offer props" />
          </Field>
        )}
        {act.error && <p className="text-sm text-red-600">{act.error}</p>}
      </div>
    </Modal>
  );
}

function MessageForm({ b, kind, onClose }: { b: any; kind: 'info' | 'decline'; onClose: () => void }) {
  const [text, setText] = useState('');
  const decline = kind === 'decline';
  const act = useBookingAction(b, onClose, decline ? 'Done — the payment is being refunded' : 'Message saved for the student');
  return (
    <Modal
      title={decline ? 'Say no and refund' : 'Ask the student for more'}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={decline ? 'danger' : 'primary'} disabled={act.pending || text.trim().length < 5} onClick={() => act.run(decline ? 'decline' : 'request-info', decline ? { reason: text.trim() } : { message: text.trim() })}>
            {act.pending ? 'Saving…' : decline ? `Say no and refund ${inr(b.amountDuePaise)}` : 'Send'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {decline ? (
          <Callout tone="amber">
            The full {inr(b.amountDuePaise)} goes back to the student through Razorpay (usually 5–7 working days) and the seat is released. Razorpay keeps its fee on refunds. Consider offering
            another class first.
          </Callout>
        ) : (
          <p className="text-sm text-slate-600">
            The student sees this on their booking page and can reply or upload a file. Also tell them on WhatsApp or by phone ({b.account.mobile}) — the website does not message them.
          </p>
        )}
        <Field label={decline ? 'Reason (the student sees it)' : 'Message'}>
          <Textarea rows={4} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
        {act.error && <p className="text-sm text-red-600">{act.error}</p>}
      </div>
    </Modal>
  );
}

function OfferForm({ b, onClose }: { b: any; onClose: () => void }) {
  const { data } = useQuery({ queryKey: ['courses', 'active'], queryFn: async () => (await api.get('/api/courses?active=true')).data.courses as any[] });
  const [courseId, setCourseId] = useState('');
  const [planId, setPlanId] = useState('');
  const [timingId, setTimingId] = useState('');
  const [startDate, setStartDate] = useState('');
  const [mode, setMode] = useState<'STUDIO' | 'ONLINE'>('STUDIO');
  const [message, setMessage] = useState('');
  const act = useBookingAction(b, onClose, 'Offer sent — the student can accept it on their booking page');
  const course = data?.find((c) => c.id === courseId);
  const plans = (course?.plans ?? []).filter((p: any) => Number(p.pricePaise) >= Number(b.amountDuePaise));
  const timing = course?.timings.find((t: any) => t.id === timingId);
  const needsDate = !timing?.startsOn;
  const ready = planId && (!course?.timings.length || timingId) && (!needsDate || startDate) && message.trim().length >= 5;

  return (
    <Modal
      title="Offer another class"
      wide
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={act.pending || !ready}
            onClick={() =>
              act.run('offer', {
                coursePlanId: planId,
                classTimingId: timingId || null,
                startDate: needsDate ? startDate : null,
                mode: course?.deliveryMode === 'HYBRID' ? mode : null,
                message: message.trim(),
              })
            }
          >
            {act.pending ? 'Sending…' : 'Send offer'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-slate-600">
          The student's {inr(b.amountDuePaise)} payment moves to the class you offer. If they accept, the booking is confirmed straight away; if not, they are refunded in full. Only prices of at
          least what they paid are listed.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Class">
            <Select value={courseId} onChange={(e) => (setCourseId(e.target.value), setPlanId(''), setTimingId(''))}>
              <option value="">Choose…</option>
              {data?.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Price">
            <Select value={planId} onChange={(e) => setPlanId(e.target.value)} disabled={!course}>
              <option value="">Choose…</option>
              {plans.map((p: any) => (
                <option key={p.id} value={p.id}>
                  {p.title} · {inr(p.pricePaise)}
                </option>
              ))}
            </Select>
          </Field>
          {course?.timings.length > 0 && (
            <Field label="Class time / group">
              <Select value={timingId} onChange={(e) => setTimingId(e.target.value)}>
                <option value="">Choose…</option>
                {course.timings.map((t: any) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                    {t.startsOn ? ` · starts ${fmtDate(t.startsOn)}` : ''}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {needsDate && (
            <Field label="Start date">
              <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            </Field>
          )}
          {course?.deliveryMode === 'HYBRID' && (
            <Field label="Studio or online">
              <Select value={mode} onChange={(e) => setMode(e.target.value as 'STUDIO' | 'ONLINE')}>
                <option value="STUDIO">In the studio</option>
                <option value="ONLINE">Online</option>
              </Select>
            </Field>
          )}
        </div>
        <Field label="Message to the student" hint="Why you are suggesting it — they see this with the offer.">
          <Textarea
            rows={3}
            maxLength={1000}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Your certificate is for 50 hours; the 300-hour course needs a 200-hour one. The 200-hour course starting soon is a great fit."
          />
        </Field>
        {act.error && <p className="text-sm text-red-600">{act.error}</p>}
      </div>
    </Modal>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 font-semibold text-slate-900">{title}</h3>
      {children}
    </section>
  );
}
function Grid({ children }: { children: React.ReactNode }) {
  return <div className="grid gap-4 sm:grid-cols-2">{children}</div>;
}
function Info({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs uppercase tracking-wide text-slate-400">{label}</div>
      <div className="mt-0.5 break-words text-slate-800">{value}</div>
    </div>
  );
}
function age(dob: string, on: string) {
  const [by, bm, bd] = dob.split('-').map(Number);
  const [y, m, d] = on.slice(0, 10).split('-').map(Number);
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}
