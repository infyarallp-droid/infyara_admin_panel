import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, apiError } from '../../lib/api';
import MediaPicker from '../MediaPicker';
import { Button, Callout, Field, Input, Modal, Textarea } from '../ui';
import { useWebsiteToast } from '../../pages/cms/shared';
import {
  ChoiceCards,
  emptyPrice,
  emptyTime,
  Hint,
  lengthLabel,
  priceBody,
  priceProblem,
  PriceRow,
  timeBody,
  timeProblem,
  TimeRow,
  timeWord,
  WebsitePreview,
  type ClassType,
  type PriceDraft,
  type TimeDraft,
  type Where,
} from './parts';

const STEPS = ['About the class', 'Prices', 'Class times', 'On the website'] as const;
const todayISO = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

/** "Add a class": four short steps, saved in one go as a draft or straight onto the website. */
export default function AddClass({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const websiteToast = useWebsiteToast();
  const [step, setStep] = useState(0);
  const [showProblems, setShowProblems] = useState(false);
  const [error, setError] = useState('');

  const [name, setName] = useState('');
  const [type, setType] = useState<ClassType | ''>('');
  const [discipline, setDiscipline] = useState<'YOGA' | 'PILATES' | 'DANCE' | ''>('');
  const [where, setWhere] = useState<Where | ''>('');
  const [prices, setPrices] = useState<PriceDraft[]>([emptyPrice('REGULAR')]);
  const [payment, setPayment] = useState<'FULL' | 'DEPOSIT'>('FULL');
  const [deposit, setDeposit] = useState('');
  const [times, setTimes] = useState<TimeDraft[]>([emptyTime()]);
  const [description, setDescription] = useState('');
  const [forWhom, setForWhom] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [minAge, setMinAge] = useState('');

  const t = (type || 'REGULAR') as ClassType;
  const minPrice = Math.min(...prices.map((p) => Number(p.priceRupees) || Infinity));

  const problems = (s: number): string[] => {
    if (s === 0) {
      return [
        name.trim().length < 2 && 'Enter the class name',
        !type && 'Choose regular class or teacher training',
        !discipline && 'Choose Yoga, Pilates or Dance',
        !where && 'Choose where the class happens',
      ].filter(Boolean) as string[];
    }
    if (s === 1) {
      const out = prices.map(priceProblem).filter(Boolean) as string[];
      if (payment === 'DEPOSIT' && !(Number(deposit) > 0)) out.push('Enter the deposit');
      if (payment === 'DEPOSIT' && Number(deposit) >= minPrice) out.push('The deposit must be less than every price');
      return out;
    }
    if (s === 2) {
      const out = times.map((x) => timeProblem(x, t)).filter(Boolean) as string[];
      if (times.some((x) => x.startsOn && x.startsOn < todayISO())) out.push('A group cannot start in the past');
      return out;
    }
    return [];
  };

  // What "Put on website" still needs (drafts can be saved without these).
  const missingToGoLive = [
    !description.trim() && 'a short description',
    prices.length === 0 && 'a price',
    times.length === 0 && (t === 'TEACHER_TRAINING' ? 'a group' : 'a class time'),
  ].filter(Boolean) as string[];

  const save = useMutation({
    mutationFn: async (goLive: boolean) =>
      (
        await api.post('/api/classes', {
          name: name.trim(),
          type,
          discipline,
          where,
          prices: prices.map(priceBody),
          depositRupees: payment === 'DEPOSIT' ? Number(deposit) : null,
          times: times.map(timeBody),
          website: {
            description: description.trim() || undefined,
            forWhom: forWhom.trim() || undefined,
            imageUrl: imageUrl || null,
            minAge: minAge ? Number(minAge) : null,
          },
          goLive,
        })
      ).data,
    onSuccess: (r, goLive) => {
      qc.invalidateQueries({ queryKey: ['classes'] });
      qc.invalidateQueries({ queryKey: ['courses'] });
      websiteToast(goLive ? `"${name}" is on the website` : `"${name}" saved as a draft`, r.website, goLive);
      onClose();
    },
    onError: async (e) => setError(await apiError(e)),
  });

  const next = () => {
    if (problems(step).length) return setShowProblems(true);
    setShowProblems(false);
    setStep(step + 1);
  };
  const current = problems(step);

  return (
    <Modal
      title="Add a class"
      wide
      onClose={onClose}
      footer={
        <>
          {step > 0 && (
            <Button variant="ghost" onClick={() => (setShowProblems(false), setStep(step - 1))}>
              Back
            </Button>
          )}
          {step < 3 ? (
            <Button onClick={next}>Next: {step === 1 ? timeWord(t, true).toLowerCase() : STEPS[step + 1].toLowerCase()}</Button>
          ) : (
            <>
              <Button variant="ghost" disabled={save.isPending} onClick={() => save.mutate(false)}>
                Save as draft
              </Button>
              <Button disabled={save.isPending || missingToGoLive.length > 0} onClick={() => save.mutate(true)}>
                {save.isPending ? 'Saving…' : 'Put on website'}
              </Button>
            </>
          )}
        </>
      }
    >
      <ol className="mb-5 flex flex-wrap gap-2 text-xs font-semibold" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s} className={`rounded-full px-3 py-1 ${i === step ? 'bg-brand text-white' : i < step ? 'bg-brand-soft text-brand' : 'bg-slate-100 text-slate-400'}`}>
            {i + 1}. {i === 2 ? timeWord(t, true) : s}
          </li>
        ))}
      </ol>

      {step === 0 && (
        <div className="space-y-5">
          <Field label="Class name" hint="What students see, e.g. Morning Hatha Yoga">
            <Input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} autoFocus />
          </Field>
          <div>
            <p className="mb-2 text-sm font-medium text-slate-700">What kind of class is it?</p>
            <ChoiceCards<ClassType>
              value={type}
              onChange={(v) => {
                setType(v);
                setPrices((ps) => (ps.length === 1 && !ps[0].priceRupees ? [emptyPrice(v)] : ps));
              }}
              options={[
                { value: 'REGULAR', title: 'Regular class', hint: 'Shown on the Classes page' },
                { value: 'TEACHER_TRAINING', title: 'Teacher training course', hint: 'Shown on the Teacher Training page' },
              ]}
            />
          </div>
          <div>
            <p className="mb-2 text-sm font-medium text-slate-700">Yoga, Pilates or Dance?</p>
            <ChoiceCards
              value={discipline}
              onChange={setDiscipline}
              options={[
                { value: 'YOGA', title: 'Yoga' },
                { value: 'PILATES', title: 'Pilates' },
                { value: 'DANCE', title: 'Dance' },
              ]}
            />
          </div>
          <div>
            <p className="mb-2 text-sm font-medium text-slate-700">Where does it happen?</p>
            <ChoiceCards<Where>
              value={where}
              onChange={setWhere}
              options={[
                { value: 'OFFLINE', title: 'In the studio' },
                { value: 'ONLINE', title: 'Online', hint: 'Live on Zoom' },
                { value: 'HYBRID', title: 'Both', hint: 'Students choose when booking' },
              ]}
            />
          </div>
        </div>
      )}

      {step === 1 && (
        <div className="space-y-5">
          <div className="space-y-3">
            <p className="text-sm font-medium text-slate-700">Price options</p>
            {prices.map((p) => (
              <PriceRow
                key={p.key}
                value={p}
                onChange={(v) => setPrices(prices.map((x) => (x.key === p.key ? v : x)))}
                onRemove={prices.length > 1 ? () => setPrices(prices.filter((x) => x.key !== p.key)) : undefined}
                problem={showProblems ? priceProblem(p) : null}
              />
            ))}
            <Button variant="subtle" onClick={() => setPrices([...prices, emptyPrice(t)])}>
              + Add another price
            </Button>
          </div>
          <div>
            <p className="mb-2 text-sm font-medium text-slate-700">How do students pay?</p>
            <ChoiceCards<'FULL' | 'DEPOSIT'>
              value={payment}
              onChange={setPayment}
              options={[
                { value: 'FULL', title: 'The full amount when booking' },
                { value: 'DEPOSIT', title: 'A deposit when booking', hint: 'The rest is due a week before the start' },
              ]}
            />
            {payment === 'DEPOSIT' && (
              <div className="mt-3 max-w-xs">
                <Field label="Deposit (₹)" hint="The same for every price of this class">
                  <Input inputMode="decimal" placeholder="10000" value={deposit} onChange={(e) => setDeposit(e.target.value.replace(/[^\d.]/g, ''))} />
                </Field>
              </div>
            )}
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="space-y-3">
          <Hint>
            {t === 'TEACHER_TRAINING'
              ? 'A group is one intake: everyone starts on the same date. Add the next intake as another group.'
              : 'Add each time this class runs. Students pick one when booking, and bookings stop when the seats are full.'}
          </Hint>
          {times.map((x) => (
            <TimeRow
              key={x.key}
              type={t}
              value={x}
              onChange={(v) => setTimes(times.map((y) => (y.key === x.key ? v : y)))}
              onRemove={times.length > 1 ? () => setTimes(times.filter((y) => y.key !== x.key)) : undefined}
              problem={showProblems ? timeProblem(x, t) : null}
            />
          ))}
          <Button variant="subtle" onClick={() => setTimes([...times, emptyTime()])}>
            + Add another {timeWord(t).toLowerCase()}
          </Button>
        </div>
      )}

      {step === 3 && (
        <div className="grid gap-5 lg:grid-cols-[1fr_18rem]">
          <div className="space-y-4">
            <Field label="Short description" hint={`${description.length}/500 · what the class is like, in one or two sentences`}>
              <Textarea
                rows={3}
                maxLength={500}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="A gentle, steady practice for all levels — posture, breath and rest, taught in person."
              />
            </Field>
            <Field label="Who it's for (optional)">
              <Input maxLength={300} value={forWhom} onChange={(e) => setForWhom(e.target.value)} placeholder="Beginners and anyone returning to yoga" />
            </Field>
            <MediaPicker value={imageUrl} onChange={(v) => setImageUrl(v ?? '')} label="Photo (optional)" />
            <Field label="Youngest age that can book online (optional)" hint="Under-18s always need a parent or guardian to sign too">
              <Input className="w-28" inputMode="numeric" value={minAge} onChange={(e) => setMinAge(e.target.value.replace(/\D/g, '').slice(0, 2))} />
            </Field>
          </div>
          <div className="space-y-3">
            <WebsitePreview
              name={name}
              type={t}
              discipline={discipline || null}
              where={where}
              description={description}
              forWhom={forWhom}
              prices={prices.filter((p) => Number(p.priceRupees) > 0).map((p) => ({ name: lengthLabel(p.durationType, Number(p.durationValue)), paise: Number(p.priceRupees) * 100 }))}
            />
            {missingToGoLive.length > 0 && <Callout tone="blue">To put it on the website, add {missingToGoLive.join(' and ')}. You can also save it as a draft and finish later.</Callout>}
          </div>
        </div>
      )}

      {showProblems && current.length > 0 && (
        <Callout tone="red" title="Please fix:">
          <ul className="list-disc pl-5">
            {[...new Set(current)].map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Callout>
      )}
      {error && <p className="mt-4 text-sm text-red-600">{error}</p>}
    </Modal>
  );
}
