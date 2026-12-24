import type { ReactNode } from 'react';
import { inr } from '../../lib/format';
import type { Tone } from '../ui';

// Shared pieces of the Classes page. All wording here is shown to staff, so keep it plain.

export type ClassStatus = 'DRAFT' | 'LIVE' | 'PAUSED' | 'CLOSED';
export type ClassType = 'REGULAR' | 'TEACHER_TRAINING';
export type Where = 'OFFLINE' | 'ONLINE' | 'HYBRID';

export interface ClassPrice {
  id: string;
  name: string;
  durationType: string;
  durationValue: number | null;
  pricePaise: string;
  totalPaise: string;
  depositPaise: string | null;
}
export interface ClassTime {
  id: string;
  name: string;
  days: string[];
  startTime: string | null;
  endTime: string | null;
  seats: number | null;
  startsOn: string | null;
  booked: number;
  started: boolean;
}
export interface ClassItem {
  id: string;
  name: string;
  type: ClassType;
  discipline: 'YOGA' | 'PILATES' | 'DANCE' | null;
  where: Where | null;
  status: ClassStatus;
  missingToGoLive: string[];
  webAddress: string | null;
  description: string | null;
  forWhom: string | null;
  imageUrl: string | null;
  order: number;
  minAge: number | null;
  depositPaise: string | null;
  prices: ClassPrice[];
  times: ClassTime[];
}

export const STATUS: Record<ClassStatus, { label: string; tone: Tone; help: string }> = {
  DRAFT: { label: 'Draft', tone: 'slate', help: 'Only staff can see it.' },
  LIVE: { label: 'On website', tone: 'green', help: 'Shown on the website; students can book.' },
  PAUSED: { label: 'Enquiries only', tone: 'amber', help: 'Shown on the website, but students send an enquiry instead of booking.' },
  CLOSED: { label: 'Closed', tone: 'red', help: 'Hidden. Past students keep their records.' },
};

export const TYPE_LABEL: Record<ClassType, string> = { REGULAR: 'Regular class', TEACHER_TRAINING: 'Teacher training course' };
export const WHERE_LABEL: Record<Where, string> = { OFFLINE: 'In the studio', ONLINE: 'Online', HYBRID: 'Studio or online' };
export const DISCIPLINE_LABEL = { YOGA: 'Yoga', PILATES: 'Pilates', DANCE: 'Dance' } as const;

/** "Class time" for regular classes, "Group" for teacher training. */
export const timeWord = (type: ClassType, plural = false) => (type === 'TEACHER_TRAINING' ? (plural ? 'Groups' : 'Group') : plural ? 'Class times' : 'Class time');

export const LENGTHS = [
  { value: 'MONTH_1', label: '1 month' },
  { value: 'MONTH_3', label: '3 months' },
  { value: 'MONTH_12', label: '12 months' },
  { value: 'HRS_200', label: '200 hours (about 2 months)' },
  { value: 'HRS_300', label: '300 hours (about 3 months)' },
  { value: 'HRS_600', label: '600 hours (about 6 months)' },
  { value: 'CUSTOM', label: 'Set number of days' },
];

export const DAYS = [
  { value: 'MON', label: 'Mon' },
  { value: 'TUE', label: 'Tue' },
  { value: 'WED', label: 'Wed' },
  { value: 'THU', label: 'Thu' },
  { value: 'FRI', label: 'Fri' },
  { value: 'SAT', label: 'Sat' },
  { value: 'SUN', label: 'Sun' },
];

// ── Names (same rules as the server, for the live preview) ──

function time12(hhmm: string, withMeridiem = true) {
  const [h, m] = hhmm.split(':').map(Number);
  const hh = ((h + 11) % 12) + 1;
  const base = m ? `${hh}:${String(m).padStart(2, '0')}` : `${hh}`;
  return withMeridiem ? `${base} ${h < 12 ? 'am' : 'pm'}` : base;
}
export function timeRange(start?: string | null, end?: string | null) {
  if (!start) return '';
  if (!end) return time12(start);
  const same = Number(start.slice(0, 2)) < 12 === Number(end.slice(0, 2)) < 12;
  return same ? `${time12(start, false)}–${time12(end)}` : `${time12(start)}–${time12(end)}`;
}
export function daysText(days: string[]) {
  const order = DAYS.map((d) => d.value).filter((d) => days.includes(d));
  if (order.length === 7) return 'Every day';
  if (order.join() === 'MON,TUE,WED,THU,FRI') return 'Mon–Fri';
  if (order.join() === 'MON,TUE,WED,THU,FRI,SAT') return 'Mon–Sat';
  return order.map((d) => DAYS.find((x) => x.value === d)!.label).join(', ');
}
export const shortDate = (iso: string) =>
  new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
export function timeName(t: { days: string[]; startTime?: string | null; endTime?: string | null; startsOn?: string | null }) {
  return [t.startsOn ? `Starts ${shortDate(t.startsOn)}` : null, t.days.length ? daysText(t.days) : null, timeRange(t.startTime, t.endTime) || null].filter(Boolean).join(' · ');
}

// ── Form rows ──

export interface PriceDraft {
  key: string;
  durationType: string;
  durationValue: string;
  priceRupees: string;
}
export interface TimeDraft {
  key: string;
  days: string[];
  startTime: string;
  endTime: string;
  seats: string;
  startsOn: string;
}
let seq = 0;
export const newKey = () => `k${++seq}`;
export const emptyPrice = (type: ClassType): PriceDraft => ({ key: newKey(), durationType: type === 'TEACHER_TRAINING' ? 'HRS_200' : 'MONTH_1', durationValue: '', priceRupees: '' });
export const emptyTime = (): TimeDraft => ({ key: newKey(), days: [], startTime: '', endTime: '', seats: '', startsOn: '' });

/** A plain problem with a price row, or null. */
export function priceProblem(p: PriceDraft) {
  if (!(Number(p.priceRupees) > 0)) return 'Enter the fee';
  if (p.durationType === 'CUSTOM' && !/^[1-9]\d*$/.test(p.durationValue)) return 'Enter the number of days';
  return null;
}
/** A plain problem with a class-time row, or null. */
export function timeProblem(t: TimeDraft, type: ClassType) {
  if (!t.days.length) return 'Choose the days';
  if (t.endTime && !t.startTime) return 'Add the start time';
  if (t.startTime && t.endTime && t.endTime <= t.startTime) return 'The end time must be after the start time';
  if (t.seats && !/^[1-9]\d*$/.test(t.seats)) return 'Seats must be a whole number';
  if (type === 'TEACHER_TRAINING' && !t.startsOn) return 'Choose the start date';
  return null;
}
export const priceBody = (p: PriceDraft) => ({
  durationType: p.durationType,
  ...(p.durationType === 'CUSTOM' ? { durationValue: Number(p.durationValue) } : {}),
  priceRupees: Number(p.priceRupees),
});
export const timeBody = (t: TimeDraft) => ({
  days: t.days,
  startTime: t.startTime || null,
  endTime: t.endTime || null,
  seats: t.seats ? Number(t.seats) : null,
  startsOn: t.startsOn || null,
});

const box = 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/20';

export function PriceRow({ value, onChange, onRemove, problem }: { value: PriceDraft; onChange: (v: PriceDraft) => void; onRemove?: () => void; problem?: string | null }) {
  return (
    <div className="rounded-xl border border-slate-200 p-3">
      <div className="grid gap-3 sm:grid-cols-[1fr_9rem_auto] sm:items-end">
        <label className="text-xs font-medium text-slate-600">
          How long
          <select className={`${box} mt-1`} value={value.durationType} onChange={(e) => onChange({ ...value, durationType: e.target.value })}>
            {LENGTHS.map((l) => (
              <option key={l.value} value={l.value}>
                {l.label}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs font-medium text-slate-600">
          Fee (₹)
          <input className={`${box} mt-1`} inputMode="decimal" placeholder="2500" value={value.priceRupees} onChange={(e) => onChange({ ...value, priceRupees: e.target.value.replace(/[^\d.]/g, '') })} />
        </label>
        {onRemove && (
          <button type="button" className="rounded-lg px-2 py-2 text-sm text-red-600 hover:bg-red-50" onClick={onRemove}>
            Remove
          </button>
        )}
      </div>
      {value.durationType === 'CUSTOM' && (
        <label className="mt-3 block text-xs font-medium text-slate-600">
          Number of days
          <input className={`${box} mt-1 w-32`} inputMode="numeric" placeholder="45" value={value.durationValue} onChange={(e) => onChange({ ...value, durationValue: e.target.value.replace(/\D/g, '') })} />
        </label>
      )}
      {problem && <p className="mt-2 text-xs text-red-600">{problem}</p>}
    </div>
  );
}

export function TimeRow({
  value,
  onChange,
  onRemove,
  type,
  problem,
}: {
  value: TimeDraft;
  onChange: (v: TimeDraft) => void;
  onRemove?: () => void;
  type: ClassType;
  problem?: string | null;
}) {
  const toggle = (d: string) => onChange({ ...value, days: value.days.includes(d) ? value.days.filter((x) => x !== d) : [...value.days, d] });
  const name = timeName({ ...value, startsOn: value.startsOn || null });
  return (
    <div className="space-y-3 rounded-xl border border-slate-200 p-3">
      {type === 'TEACHER_TRAINING' && (
        <label className="block text-xs font-medium text-slate-600">
          Everyone in this group starts on
          <input type="date" className={`${box} mt-1 w-48`} value={value.startsOn} onChange={(e) => onChange({ ...value, startsOn: e.target.value })} />
        </label>
      )}
      <div>
        <p className="mb-1 text-xs font-medium text-slate-600">Days</p>
        <div className="flex flex-wrap gap-1.5">
          {DAYS.map((d) => (
            <button
              key={d.value}
              type="button"
              aria-pressed={value.days.includes(d.value)}
              onClick={() => toggle(d.value)}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium transition ${value.days.includes(d.value) ? 'bg-brand text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
            >
              {d.label}
            </button>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-[8rem_8rem_8rem_auto] sm:items-end">
        <label className="text-xs font-medium text-slate-600">
          Starts at
          <input type="time" className={`${box} mt-1`} value={value.startTime} onChange={(e) => onChange({ ...value, startTime: e.target.value })} />
        </label>
        <label className="text-xs font-medium text-slate-600">
          Ends at
          <input type="time" className={`${box} mt-1`} value={value.endTime} onChange={(e) => onChange({ ...value, endTime: e.target.value })} />
        </label>
        <label className="text-xs font-medium text-slate-600">
          Seats
          <input className={`${box} mt-1`} inputMode="numeric" placeholder="No limit" value={value.seats} onChange={(e) => onChange({ ...value, seats: e.target.value.replace(/\D/g, '') })} />
        </label>
        {onRemove && (
          <button type="button" className="rounded-lg px-2 py-2 text-sm text-red-600 hover:bg-red-50" onClick={onRemove}>
            Remove
          </button>
        )}
      </div>
      {name && (
        <p className="text-xs text-slate-500">
          Students will see: <span className="font-medium text-slate-700">{name}</span>
        </p>
      )}
      {problem && <p className="text-xs text-red-600">{problem}</p>}
    </div>
  );
}

/** Two big choices side by side (type, where, payment). */
export function ChoiceCards<T extends string>({ value, onChange, options }: { value: T | ''; onChange: (v: T) => void; options: { value: T; title: string; hint?: string }[] }) {
  return (
    <div className={`grid gap-2 ${options.length === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`rounded-xl border p-3 text-left transition ${value === o.value ? 'border-brand bg-brand-soft ring-2 ring-brand/20' : 'border-slate-200 bg-white hover:border-slate-300'}`}
        >
          <span className="block text-sm font-semibold text-slate-800">{o.title}</span>
          {o.hint && <span className="mt-0.5 block text-xs text-slate-500">{o.hint}</span>}
        </button>
      ))}
    </div>
  );
}

/** Roughly how the class will look on the website. */
export function WebsitePreview({
  name,
  type,
  discipline,
  where,
  description,
  forWhom,
  prices,
}: {
  name: string;
  type: ClassType;
  discipline: string | null;
  where: Where | '' | null;
  description: string;
  forWhom: string;
  prices: { name: string; paise: number }[];
}) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-[#faf6f0] p-4">
      <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">How it looks on the website</p>
      <div className="rounded-2xl border border-emerald-900/10 bg-white p-5">
        <div className="flex flex-wrap gap-1.5 text-[11px] font-semibold">
          {discipline && <span className="rounded-full bg-emerald-950 px-2.5 py-0.5 text-white">{DISCIPLINE_LABEL[discipline as keyof typeof DISCIPLINE_LABEL]}</span>}
          {where && <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-emerald-900">{where === 'OFFLINE' ? 'Studio' : where === 'ONLINE' ? 'Online' : 'Studio & Online'}</span>}
          <span className="rounded-full border border-slate-200 px-2.5 py-0.5 text-slate-500">{type === 'TEACHER_TRAINING' ? 'Teacher Training page' : 'Classes page'}</span>
        </div>
        <p className="mt-3 font-serif text-xl text-slate-900">{name || 'Class name'}</p>
        <p className="mt-1 text-sm text-slate-600">{description || <span className="italic text-slate-400">Your short description appears here.</span>}</p>
        {forWhom && <p className="mt-1 text-xs text-slate-500">{forWhom}</p>}
        {prices.length > 0 && (
          <ul className="mt-3 space-y-1 border-t border-slate-100 pt-3 text-sm">
            {prices.map((p, i) => (
              <li key={i} className="flex items-center justify-between">
                <span className="text-slate-600">{p.name}</span>
                <span className="flex items-center gap-2">
                  <span className="font-semibold text-emerald-900">{inr(p.paise)}</span>
                  <span className="rounded-full bg-emerald-950 px-2.5 py-0.5 text-[11px] font-semibold text-white">Book</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export function Hint({ children }: { children: ReactNode }) {
  return <p className="text-xs text-slate-500">{children}</p>;
}

export const lengthLabel = (durationType: string, durationValue?: number | null) =>
  durationType === 'CUSTOM' ? `${durationValue ?? ''} days` : (LENGTHS.find((l) => l.value === durationType)?.label ?? durationType);
