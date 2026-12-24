import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiError } from '../../lib/api';
import { Badge, Button, Callout, Field, Loading, Modal, Select, useFeedback } from '../ui';
import { ParamsEditor } from './ParamsEditor';

/** Roles that may send WhatsApp messages (the API's WhatsApp section is for managers and up). */
export const REMINDER_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MANAGER'];

interface ReminderTemplate {
  id: string;
  name: string;
  label: string;
  bodyText: string | null;
  variableCount: number;
  /** The values it is filled with per student; null = type them in. */
  params: string[] | null;
}
interface Recipient {
  studentId: string;
  fullName: string;
  mobile: string;
  optedIn: boolean;
  missing: string | null;
  text: string | null;
}

/**
 * "Send a reminder" by hand: choose an approved WhatsApp message, see exactly what each student
 * gets, and send it now. From a class's student list `courseId` makes {course}, {class_time},
 * {balance}… come from that class.
 */
export default function SendReminder({ students, courseId, to, onClose }: { students: { id: string }[]; courseId?: string; to: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast, confirm } = useFeedback();
  const options = useQuery({
    queryKey: ['wa-reminder-options'],
    queryFn: async () => (await api.get('/api/whatsapp/reminders/options')).data as { configured: boolean; templates: ReminderTemplate[] },
  });
  const templates = useMemo(() => options.data?.templates ?? [], [options.data]);
  const [templateId, setTemplateId] = useState('');
  const template = templates.find((t) => t.id === templateId);
  const [typed, setTyped] = useState<string[]>([]);
  const params = template?.params ?? typed;
  // Typed values are previewed after a short pause instead of on every key press.
  const [settledTyped, setSettledTyped] = useState<string[]>([]);
  useEffect(() => {
    const t = setTimeout(() => setSettledTyped(typed), 400);
    return () => clearTimeout(t);
  }, [typed]);
  const settled = template?.params ?? settledTyped;

  useEffect(() => {
    if (!templateId && templates.length) setTemplateId(templates[0].id);
  }, [templates, templateId]);

  const studentIds = useMemo(() => [...new Set(students.map((s) => s.id))], [students]);
  const complete = !!template && settled.length === template.variableCount && settled.every((p) => p?.trim());
  const preview = useQuery({
    queryKey: ['wa-reminder-preview', templateId, settled, studentIds, courseId],
    queryFn: async () =>
      (await api.post('/api/whatsapp/reminders/preview', { templateId, params: settled, studentIds, courseId })).data.recipients as Recipient[],
    enabled: complete,
  });
  const recipients = complete ? (preview.data ?? []) : [];
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => {
    const ok = (preview.data ?? []).filter((r) => r.optedIn && !r.missing);
    setSelected(new Set(ok.map((r) => r.studentId)));
    setShown((cur) => (cur && preview.data?.some((r) => r.studentId === cur) ? cur : (ok[0]?.studentId ?? preview.data?.[0]?.studentId ?? null)));
  }, [preview.data]);
  const sample = recipients.find((r) => r.studentId === shown);

  const send = useMutation({
    mutationFn: async () =>
      (
        await api.post('/api/whatsapp/campaigns', {
          name: `${template!.label} — ${to}`.slice(0, 120),
          templateId,
          params,
          studentIds: [...selected],
          courseId,
        })
      ).data,
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['wa-campaigns'] });
      qc.invalidateQueries({ queryKey: ['wa-status'] });
      const sent = r.delivery?.sent ?? 0;
      const waiting = r.queued - sent;
      toast(
        `${sent ? `Sent to ${sent} student${sent === 1 ? '' : 's'}` : 'Nothing sent yet'}${waiting > 0 ? ` · ${waiting} will go out shortly` : ''}${
          r.skipped ? ` · ${r.skipped} skipped (no WhatsApp opt-in)` : ''
        }${r.incomplete ? ` · ${r.incomplete} skipped (missing details)` : ''}. See WhatsApp → History for delivery.`,
        sent || waiting ? 'success' : 'info',
      );
      onClose();
    },
    onError: async (e) => toast(await apiError(e), 'error'),
  });

  const configured = !!options.data?.configured;
  const count = selected.size;
  const toggle = (id: string) =>
    setSelected((cur) => {
      const n = new Set(cur);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <Modal
      title="Send a WhatsApp reminder"
      onClose={onClose}
      wide
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!configured || !count || send.isPending || !complete || preview.isFetching}
            onClick={async () => {
              if (count > 1 && !(await confirm({ title: `Send this to ${count} students now?`, confirmLabel: 'Send' }))) return;
              send.mutate();
            }}
          >
            {send.isPending ? 'Sending…' : `Send to ${count} student${count === 1 ? '' : 's'}`}
          </Button>
        </>
      }
    >
      {options.isLoading ? (
        <Loading />
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">
            To: <span className="font-medium text-slate-900">{to}</span>
          </p>
          {!configured && (
            <Callout tone="amber" title="WhatsApp isn't connected yet">
              Nothing can be sent until the studio's WhatsApp is connected (see docs/SETUP_WHATSAPP.md). You can still see what would be sent.
            </Callout>
          )}
          {!templates.length ? (
            <Callout tone="blue" title="No messages are approved yet">
              On the <b>WhatsApp</b> page → Overview, press <b>Set up booking messages</b>. Meta usually approves them within a day; then they appear here.
            </Callout>
          ) : (
            <>
              <Field label="Message">
                <Select
                  value={templateId}
                  onChange={(e) => {
                    setTemplateId(e.target.value);
                    setTyped([]);
                    setSettledTyped([]);
                  }}
                >
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
                </Select>
              </Field>
              {template && template.params === null && <ParamsEditor template={template} params={typed} onChange={setTyped} />}

              {complete && preview.isLoading ? (
                <Loading />
              ) : sample ? (
                <div className="space-y-1.5">
                  <p className="text-xs font-medium uppercase tracking-wide text-slate-400">What {sample.fullName.split(/\s+/)[0]} will get</p>
                  {sample.text ? (
                    <div className="whitespace-pre-wrap rounded-xl bg-[#e7f6e7] px-4 py-3 text-sm text-slate-800">{sample.text}</div>
                  ) : (
                    <p className="text-sm text-slate-500">The wording of this message isn't stored here, so it can't be previewed.</p>
                  )}
                </div>
              ) : null}

              {recipients.length > 0 && (
                <div className="space-y-2">
                  <p className="text-sm text-slate-600">
                    {count} of {recipients.length} will get it
                    {recipients.length > 1 && <span className="text-xs text-slate-400"> · tap a name to see their message</span>}
                  </p>
                  <ul className="max-h-72 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200">
                    {recipients.map((r) => {
                      const can = r.optedIn && !r.missing;
                      return (
                        <li key={r.studentId} className={`flex items-center justify-between gap-2 px-3 py-2 text-sm ${shown === r.studentId ? 'bg-slate-50' : ''}`}>
                          <span className="flex min-w-0 items-center gap-2">
                            <input type="checkbox" aria-label={`Send to ${r.fullName}`} checked={selected.has(r.studentId)} disabled={!can} onChange={() => toggle(r.studentId)} />
                            <button type="button" className="truncate text-left hover:text-brand" onClick={() => setShown(r.studentId)}>
                              {r.fullName}
                            </button>
                            <span className="text-xs text-slate-400">{r.mobile}</span>
                          </span>
                          {!r.optedIn ? <Badge>No WhatsApp opt-in</Badge> : r.missing ? <Badge tone="amber">{r.missing}</Badge> : null}
                        </li>
                      );
                    })}
                  </ul>
                  {recipients.some((r) => !r.optedIn) && (
                    <p className="text-xs text-slate-500">
                      Students without a WhatsApp opt-in can't be messaged (Meta's rules and privacy law). Record their agreement on the WhatsApp page → Opt-ins.
                    </p>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
