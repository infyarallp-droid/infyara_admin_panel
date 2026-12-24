import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { fmtDate } from '../../lib/format';
import { useAuth } from '../../lib/auth';
import { Badge, Button, EmptyState, Loading, Modal } from '../ui';
import { HealthNote, hasHealthNote, type HealthSummary } from '../HealthNote';
import SendReminder, { REMINDER_ROLES } from '../whatsapp/SendReminder';

/** Roles the API shows a class's students (with health notes) to: not accountants. */
export const ROSTER_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'FRONT_DESK', 'TRAINER'];

interface RosterRow {
  enrollmentId: string;
  student: { id: string; fullName: string; mobile: string; status: string };
  plan: string;
  startDate: string;
  endDate: string;
  isNew: boolean;
  health: HealthSummary | null;
}
interface Roster {
  class: { id: string; name: string };
  total: number;
  withHealthNotes: number;
  groups: { timeId: string | null; name: string; students: RosterRow[] }[];
}

const todayISO = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

/** Who is in a class right now, per class time, with what they told us about their health first. */
export default function ClassStudents({ classId, name, onClose }: { classId: string; name: string; onClose: () => void }) {
  const key = ['class-students', classId];
  const { data, isLoading } = useQuery({ queryKey: key, queryFn: async () => (await api.get(`/api/classes/${classId}/students`)).data as Roster });
  const today = todayISO();
  const { user } = useAuth();
  const canRemind = REMINDER_ROLES.includes(user?.role ?? '');
  const [remind, setRemind] = useState<{ to: string; students: { id: string }[] } | null>(null);
  const everyone = (data?.groups ?? []).flatMap((g) => g.students.map((r) => r.student));
  return (
    <Modal title={`Students — ${name}`} onClose={onClose} wide>
      {remind && <SendReminder students={remind.students} courseId={classId} to={remind.to} onClose={() => setRemind(null)} />}
      {isLoading || !data ? (
        <Loading />
      ) : data.total === 0 ? (
        <EmptyState title="No current students">Students appear here once they are enrolled, at the desk or by booking on the website.</EmptyState>
      ) : (
        <div className="space-y-5">
          {canRemind && (
            <div className="flex justify-end">
              <Button variant="ghost" onClick={() => setRemind({ to: `Everyone in ${name} (${everyone.length})`, students: everyone })}>
                Send a WhatsApp reminder
              </Button>
            </div>
          )}
          <p className="text-sm text-slate-600">
            {data.total} {data.total === 1 ? 'student' : 'students'}
            {data.withHealthNotes > 0 ? (
              <>
                {' '}
                · <span className="font-medium text-amber-700">{data.withHealthNotes} with health notes</span> — please read these before class and adapt the practice.
              </>
            ) : (
              ' · nobody has told us about a health condition.'
            )}
          </p>
          {data.groups.map((g) => (
            <section key={g.timeId ?? 'none'} className="space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-400">
                  {g.name} <span className="font-normal normal-case tracking-normal">· {g.students.length}</span>
                </h3>
                {canRemind && data.groups.length > 1 && (
                  <button
                    type="button"
                    className="text-xs font-medium text-brand hover:underline"
                    onClick={() => setRemind({ to: `${name} · ${g.name} (${g.students.length})`, students: g.students.map((r) => r.student) })}
                  >
                    Remind this group
                  </button>
                )}
              </div>
              <ul className="divide-y divide-slate-100 rounded-xl border border-slate-100">
                {g.students.map((r) => (
                  <li key={r.enrollmentId} className="space-y-2 px-3 py-2.5">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <Link to={`/students/${r.student.id}`} className="font-medium text-slate-900 hover:text-brand" onClick={onClose}>
                        {r.student.fullName}
                      </Link>
                      <a href={`tel:${r.student.mobile}`} className="text-xs text-slate-500 hover:underline">
                        {r.student.mobile}
                      </a>
                      <span className="text-xs text-slate-400">{r.plan}</span>
                      {r.startDate > today ? <Badge tone="blue">Starts {fmtDate(r.startDate)}</Badge> : r.isNew ? <Badge tone="blue">New</Badge> : null}
                    </div>
                    {hasHealthNote(r.health) ? (
                      <HealthNote health={r.health} invalidate={[key]} compact />
                    ) : (
                      <p className="text-xs text-slate-400">{r.health ? 'Fit — nothing to tell' : 'No signed form yet'}</p>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </Modal>
  );
}
