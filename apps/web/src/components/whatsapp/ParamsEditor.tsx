import { MESSAGE_PLACEHOLDERS } from '@moksha/shared';
import { Field, Input } from '../ui';

/** Inputs for each {{n}} variable of a template, with placeholder chips. */
export function ParamsEditor({ template, params, onChange }: { template: { bodyText: string | null; variableCount: number } | undefined; params: string[]; onChange: (p: string[]) => void }) {
  if (!template) return null;
  if (!template.variableCount) return <p className="text-sm text-slate-500">This template has no variables.</p>;
  return (
    <div className="space-y-3">
      {template.bodyText && (
        <div className="whitespace-pre-wrap rounded-xl bg-[#e7f6e7] px-4 py-3 text-sm text-slate-800">
          {template.bodyText.replace(/\{\{(\d+)\}\}/g, (_m, n) => (params[Number(n) - 1] ? `[${params[Number(n) - 1]}]` : `{{${n}}}`))}
        </div>
      )}
      {Array.from({ length: template.variableCount }, (_, i) => (
        <Field key={i} label={`Value for {{${i + 1}}}`}>
          <Input value={params[i] ?? ''} onChange={(e) => onChange(Object.assign([...params], { [i]: e.target.value }))} placeholder="Text, or a placeholder such as {name}" />
        </Field>
      ))}
      <div className="flex flex-wrap gap-1.5">
        {MESSAGE_PLACEHOLDERS.map((p) => (
          <span key={p.token} title={p.label} className="rounded-full bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-600">
            {p.token}
          </span>
        ))}
      </div>
      <p className="text-xs text-slate-400">Placeholders are replaced for each student, e.g. {'{name}'} → their name, {'{end_date}'} → their enrolment end date.</p>
    </div>
  );
}
