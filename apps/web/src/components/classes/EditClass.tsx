import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { WebsiteRefresh } from '@moksha/shared';
import { api, apiError } from '../../lib/api';
import { inr } from '../../lib/format';
import MediaPicker from '../MediaPicker';
import { Badge, Button, Callout, Field, Input, Modal, Tabs, Textarea, useFeedback } from '../ui';
import { useWebsiteToast } from '../../pages/cms/shared';
import {
  ChoiceCards,
  emptyPrice,
  emptyTime,
  Hint,
  newKey,
  priceBody,
  priceProblem,
  PriceRow,
  STATUS,
  timeBody,
  timeProblem,
  TimeRow,
  timeWord,
  WebsitePreview,
  type ClassItem,
  type ClassStatus,
  type ClassType,
  type PriceDraft,
  type TimeDraft,
  type Where,
} from './parts';

type Tab = 'about' | 'prices' | 'times' | 'website';

/** One call that changes the class, refreshes the list and says whether the website picked it up. */
function useClassChange() {
  const qc = useQueryClient();
  const { toast } = useFeedback();
  const websiteToast = useWebsiteToast();
  return useMutation({
    mutationFn: async (v: { method: 'post' | 'put' | 'delete'; url: string; body?: unknown; done: string }) => (await api.request({ method: v.method, url: v.url, data: v.body })).data as { class?: ClassItem; website?: WebsiteRefresh },
    onSuccess: (r, v) => {
      qc.invalidateQueries({ queryKey: ['classes'] });
      qc.invalidateQueries({ queryKey: ['courses'] });
      websiteToast(v.done, r.website, !!r.website);
    },
    onError: async (e) => toast(await apiError(e), 'error'),
  });
}

export default function EditClass({ item, canEdit, onClose, startTab = 'about' }: { item: ClassItem; canEdit: boolean; onClose: () => void; startTab?: Tab }) {
  const [tab, setTab] = useState<Tab>(startTab);
  const change = useClassChange();
  const { confirm } = useFeedback();

  const setStatus = async (status: ClassStatus) => {
    if (status === 'CLOSED' && !(await confirm({ title: `Close "${item.name}"?`, body: 'It disappears from the website and can no longer be booked or chosen at the desk. Students already in it keep their records. You can open it again later.', confirmLabel: 'Close class', danger: true }))) return;
    change.mutate({ method: 'put', url: `/api/classes/${item.id}/status`, body: { status }, done: { DRAFT: 'Moved to drafts', LIVE: 'On the website — students can book', PAUSED: 'Now enquiries only', CLOSED: 'Class closed' }[status] });
  };

  return (
    <Modal title={item.name} wide onClose={onClose}>
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 p-3">
          <div>
            <Badge tone={STATUS[item.status].tone}>{STATUS[item.status].label}</Badge>
            <span className="ml-2 text-sm text-slate-600">{STATUS[item.status].help}</span>
          </div>
          {canEdit && (
            <div className="flex flex-wrap gap-2">
              {item.status !== 'LIVE' && (
                <Button disabled={change.isPending || item.missingToGoLive.length > 0} onClick={() => setStatus('LIVE')}>
                  {item.status === 'PAUSED' ? 'Let students book' : 'Put on website'}
                </Button>
              )}
              {item.status === 'LIVE' && (
                <Button variant="ghost" disabled={change.isPending} onClick={() => setStatus('PAUSED')}>
                  Enquiries only
                </Button>
              )}
              {(item.status === 'LIVE' || item.status === 'PAUSED') && (
                <Button variant="ghost" disabled={change.isPending} onClick={() => setStatus('DRAFT')}>
                  Take off website
                </Button>
              )}
              {item.status !== 'CLOSED' ? (
                <Button variant="ghost" disabled={change.isPending} onClick={() => setStatus('CLOSED')}>
                  Close class
                </Button>
              ) : (
                <Button variant="ghost" disabled={change.isPending} onClick={() => setStatus('DRAFT')}>
                  Reopen as draft
                </Button>
              )}
            </div>
          )}
        </div>
        {item.status !== 'LIVE' && item.missingToGoLive.length > 0 && (
          <Callout tone="blue" title="Before it can go on the website">
            <ul className="list-disc pl-5">
              {item.missingToGoLive.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </Callout>
        )}

        <Tabs<Tab>
          value={tab}
          onChange={setTab}
          tabs={[
            { value: 'about', label: 'About' },
            { value: 'prices', label: 'Prices', count: item.prices.length },
            { value: 'times', label: timeWord(item.type, true), count: item.times.length },
            { value: 'website', label: 'On the website' },
          ]}
        />
        {tab === 'about' && <AboutTab item={item} canEdit={canEdit} />}
        {tab === 'prices' && <PricesTab item={item} canEdit={canEdit} />}
        {tab === 'times' && <TimesTab item={item} canEdit={canEdit} />}
        {tab === 'website' && <WebsiteTab item={item} canEdit={canEdit} />}
      </div>
    </Modal>
  );
}

function AboutTab({ item, canEdit }: { item: ClassItem; canEdit: boolean }) {
  const change = useClassChange();
  const [name, setName] = useState(item.name);
  const [type, setType] = useState<ClassType>(item.type);
  const [discipline, setDiscipline] = useState(item.discipline ?? 'YOGA');
  const [where, setWhere] = useState<Where | ''>(item.where ?? '');
  const dirty = name !== item.name || type !== item.type || discipline !== item.discipline || where !== (item.where ?? '');
  return (
    <fieldset disabled={!canEdit} className="space-y-5">
      <Field label="Class name">
        <Input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
      </Field>
      <div>
        <p className="mb-2 text-sm font-medium text-slate-700">What kind of class is it?</p>
        <ChoiceCards<ClassType>
          value={type}
          onChange={setType}
          options={[
            { value: 'REGULAR', title: 'Regular class', hint: 'Classes page' },
            { value: 'TEACHER_TRAINING', title: 'Teacher training course', hint: 'Teacher Training page' },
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
      {canEdit && (
        <Button disabled={!dirty || change.isPending || name.trim().length < 2 || !where} onClick={() => change.mutate({ method: 'put', url: `/api/classes/${item.id}`, body: { name: name.trim(), type, discipline, where }, done: 'Saved' })}>
          Save
        </Button>
      )}
    </fieldset>
  );
}

const toDraft = (p: ClassItem['prices'][number]): PriceDraft => ({
  key: p.id,
  durationType: p.durationType,
  durationValue: p.durationValue ? String(p.durationValue) : '',
  priceRupees: String(Number(p.pricePaise) / 100),
});

function PricesTab({ item, canEdit }: { item: ClassItem; canEdit: boolean }) {
  const change = useClassChange();
  const { confirm } = useFeedback();
  const [rows, setRows] = useState<Record<string, PriceDraft>>(() => Object.fromEntries(item.prices.map((p) => [p.id, toDraft(p)])));
  const [adding, setAdding] = useState<PriceDraft | null>(null);
  const [payment, setPayment] = useState<'FULL' | 'DEPOSIT'>(item.depositPaise ? 'DEPOSIT' : 'FULL');
  const [deposit, setDeposit] = useState(item.depositPaise ? String(Number(item.depositPaise) / 100) : '');

  return (
    <div className="space-y-5">
      {!item.prices.length && !adding && <Hint>No prices yet. Add one so students can book.</Hint>}
      {item.prices.map((p) => {
        const row = rows[p.id] ?? toDraft(p);
        const dirty = JSON.stringify(row) !== JSON.stringify(toDraft(p));
        return (
          <div key={p.id}>
            <PriceRow value={row} onChange={(v) => setRows({ ...rows, [p.id]: v })} problem={dirty ? priceProblem(row) : null} />
            {canEdit && (
              <div className="mt-1 flex gap-2">
                {dirty && (
                  <Button variant="subtle" disabled={!!priceProblem(row) || change.isPending} onClick={() => change.mutate({ method: 'put', url: `/api/classes/prices/${p.id}`, body: priceBody(row), done: 'Price saved' })}>
                    Save change
                  </Button>
                )}
                <Button
                  variant="subtle"
                  className="!text-red-600"
                  disabled={change.isPending}
                  onClick={async () =>
                    (await confirm({ title: `Remove the "${p.name}" price?`, body: 'Students who already paid for it keep it. It just cannot be booked any more.', confirmLabel: 'Remove', danger: true })) &&
                    change.mutate({ method: 'delete', url: `/api/classes/prices/${p.id}`, done: 'Price removed' })
                  }
                >
                  Remove
                </Button>
              </div>
            )}
          </div>
        );
      })}
      {adding && (
        <div>
          <PriceRow value={adding} onChange={setAdding} onRemove={() => setAdding(null)} problem={priceProblem(adding)} />
          <Button
            className="mt-2"
            disabled={!!priceProblem(adding) || change.isPending}
            onClick={() =>
              change.mutate(
                { method: 'post', url: `/api/classes/${item.id}/prices`, body: priceBody(adding), done: 'Price added' },
                { onSuccess: () => setAdding(null) },
              )
            }
          >
            Add this price
          </Button>
        </div>
      )}
      {canEdit && !adding && (
        <Button variant="subtle" onClick={() => setAdding({ ...emptyPrice(item.type), key: newKey() })}>
          + Add a price
        </Button>
      )}

      {item.prices.length > 0 && (
        <div className="border-t border-slate-100 pt-5">
          <p className="mb-2 text-sm font-medium text-slate-700">How do students pay?</p>
          <fieldset disabled={!canEdit}>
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
                <Field label="Deposit (₹)">
                  <Input inputMode="decimal" value={deposit} onChange={(e) => setDeposit(e.target.value.replace(/[^\d.]/g, ''))} />
                </Field>
              </div>
            )}
          </fieldset>
          {canEdit && (
            <Button
              className="mt-3"
              disabled={change.isPending || (payment === 'DEPOSIT' && !(Number(deposit) > 0)) || (payment === 'FULL' && !item.depositPaise) || (payment === 'DEPOSIT' && String(Number(item.depositPaise ?? 0) / 100) === deposit)}
              onClick={() => change.mutate({ method: 'put', url: `/api/classes/${item.id}`, body: { depositRupees: payment === 'DEPOSIT' ? Number(deposit) : null }, done: payment === 'DEPOSIT' ? `Deposit set to ${inr(Number(deposit) * 100)}` : 'Students now pay in full' })}
            >
              Save how students pay
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

const toTimeDraft = (t: ClassItem['times'][number]): TimeDraft => ({
  key: t.id,
  days: t.days,
  startTime: t.startTime ?? '',
  endTime: t.endTime ?? '',
  seats: t.seats ? String(t.seats) : '',
  startsOn: t.startsOn ?? '',
});

function TimesTab({ item, canEdit }: { item: ClassItem; canEdit: boolean }) {
  const change = useClassChange();
  const { confirm } = useFeedback();
  const [rows, setRows] = useState<Record<string, TimeDraft>>(() => Object.fromEntries(item.times.map((t) => [t.id, toTimeDraft(t)])));
  const [adding, setAdding] = useState<TimeDraft | null>(null);
  const word = timeWord(item.type).toLowerCase();

  return (
    <div className="space-y-5">
      <Hint>
        {item.type === 'TEACHER_TRAINING'
          ? 'Each group is one intake; everyone in it starts on the same date. Add the next intake as a new group.'
          : 'Students pick one of these when booking. Bookings stop when the seats are full.'}
      </Hint>
      {item.times.map((t) => {
        const row = rows[t.id] ?? toTimeDraft(t);
        const dirty = JSON.stringify(row) !== JSON.stringify(toTimeDraft(t));
        return (
          <div key={t.id}>
            <div className="mb-1 flex flex-wrap items-center gap-2 text-sm">
              <span className="font-medium text-slate-800">{t.name}</span>
              <Badge tone={t.seats != null && t.booked >= t.seats ? 'red' : 'slate'}>{t.seats != null ? `${t.booked} of ${t.seats} booked` : `${t.booked} booked · no seat limit`}</Badge>
              {t.started && <Badge>started</Badge>}
            </div>
            <TimeRow type={item.type} value={row} onChange={(v) => setRows({ ...rows, [t.id]: v })} problem={dirty ? timeProblem(row, item.type) : null} />
            {canEdit && (
              <div className="mt-1 flex gap-2">
                {dirty && (
                  <Button variant="subtle" disabled={!!timeProblem(row, item.type) || change.isPending} onClick={() => change.mutate({ method: 'put', url: `/api/classes/times/${t.id}`, body: timeBody(row), done: 'Saved' })}>
                    Save change
                  </Button>
                )}
                <Button
                  variant="subtle"
                  className="!text-red-600"
                  disabled={change.isPending}
                  onClick={async () =>
                    (await confirm({ title: `Remove "${t.name}"?`, body: 'Students already in it keep their place. It just cannot be booked any more.', confirmLabel: 'Remove', danger: true })) &&
                    change.mutate({ method: 'delete', url: `/api/classes/times/${t.id}`, done: 'Removed' })
                  }
                >
                  Remove
                </Button>
              </div>
            )}
          </div>
        );
      })}
      {adding && (
        <div>
          <TimeRow type={item.type} value={adding} onChange={setAdding} onRemove={() => setAdding(null)} problem={timeProblem(adding, item.type)} />
          <Button
            className="mt-2"
            disabled={!!timeProblem(adding, item.type) || change.isPending}
            onClick={() => change.mutate({ method: 'post', url: `/api/classes/${item.id}/times`, body: timeBody(adding), done: `${timeWord(item.type)} added` }, { onSuccess: () => setAdding(null) })}
          >
            Add this {word}
          </Button>
        </div>
      )}
      {canEdit && !adding && (
        <Button variant="subtle" onClick={() => setAdding(emptyTime())}>
          + Add {item.type === 'TEACHER_TRAINING' ? 'the next group' : 'a class time'}
        </Button>
      )}
    </div>
  );
}

function WebsiteTab({ item, canEdit }: { item: ClassItem; canEdit: boolean }) {
  const change = useClassChange();
  const [description, setDescription] = useState(item.description ?? '');
  const [forWhom, setForWhom] = useState(item.forWhom ?? '');
  const [imageUrl, setImageUrl] = useState(item.imageUrl ?? '');
  const [minAge, setMinAge] = useState(item.minAge ? String(item.minAge) : '');
  const [webAddress, setWebAddress] = useState(item.webAddress ?? '');
  const [more, setMore] = useState(false);
  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_18rem]">
      <fieldset disabled={!canEdit} className="space-y-4">
        <Field label="Short description" hint={`${description.length}/500 · what the class is like`}>
          <Textarea rows={3} maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label="Who it's for (optional)">
          <Input maxLength={300} value={forWhom} onChange={(e) => setForWhom(e.target.value)} />
        </Field>
        <MediaPicker value={imageUrl} onChange={(v) => setImageUrl(v ?? '')} label="Photo (optional)" />
        <Field label="Youngest age that can book online (optional)" hint="Under-18s always need a parent or guardian to sign too">
          <Input className="w-28" inputMode="numeric" value={minAge} onChange={(e) => setMinAge(e.target.value.replace(/\D/g, '').slice(0, 2))} />
        </Field>
        <button type="button" className="text-sm font-medium text-brand hover:underline" onClick={() => setMore(!more)}>
          {more ? 'Fewer options' : 'More options'}
        </button>
        {more && (
          <Field label="Web address" hint={`themokshawellness.com/book/${webAddress || '…'} — changing it breaks links people already have`}>
            <Input value={webAddress} onChange={(e) => setWebAddress(e.target.value.toLowerCase())} />
          </Field>
        )}
        {canEdit && (
          <Button
            disabled={change.isPending}
            onClick={() =>
              change.mutate({
                method: 'put',
                url: `/api/classes/${item.id}`,
                body: {
                  description: description.trim(),
                  forWhom: forWhom.trim(),
                  imageUrl: imageUrl || null,
                  minAge: minAge ? Number(minAge) : null,
                  ...(webAddress && webAddress !== item.webAddress ? { webAddress } : {}),
                },
                done: 'Saved',
              })
            }
          >
            Save
          </Button>
        )}
      </fieldset>
      <WebsitePreview
        name={item.name}
        type={item.type}
        discipline={item.discipline}
        where={item.where}
        description={description}
        forWhom={forWhom}
        prices={item.status === 'LIVE' ? item.prices.map((p) => ({ name: p.name, paise: Number(p.totalPaise) })) : []}
      />
    </div>
  );
}
