import { useState, type ReactNode } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { WebsiteRefresh } from '@moksha/shared';
import { api, apiError } from '../lib/api';
import { fmtDateTime, timeAgo } from '../lib/format';
import { Badge, Button, Callout, Card, EmptyState, Input, Loading, PageHeader, Pagination, useFeedback } from '../components/ui';

export default function AuditLog() {
  const { toast } = useFeedback();
  const [action, setAction] = useState('');
  const [page, setPage] = useState(1);
  const jobs = useQuery({ queryKey: ['jobs'], queryFn: async () => (await api.get('/api/system/jobs')).data, refetchInterval: 60_000 });
  const { data, isLoading } = useQuery({
    queryKey: ['audit', action, page],
    queryFn: async () => (await api.get(`/api/system/audit?page=${page}${action ? `&action=${encodeURIComponent(action)}` : ''}`)).data,
  });
  const run = useMutation({
    mutationFn: async () => (await api.post('/api/system/jobs/run')).data.result,
    onSuccess: (r) => {
      jobs.refetch();
      toast(`Job runner finished in ${r.ms} ms`);
    },
    onError: async (e) => toast(await apiError(e), 'error'),
  });
  const lastTick = jobs.data?.markers?.find((m: any) => m.key === 'last-tick')?.value as string | undefined;
  const stale = !lastTick || Date.now() - new Date(lastTick).getTime() > 30 * 60_000;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Audit Log & Jobs"
        subtitle="Who changed what (content, payments, refunds, accounts, WhatsApp), the health of the background job runner, and the connection to the website."
      />
      <Card className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold">Background jobs</h2>
            <p className="text-sm text-slate-500">
              Sends scheduled WhatsApp messages, queues automatic reminders, runs the daily renewal check and confirms unfinished payments.
            </p>
          </div>
          <Button variant="ghost" disabled={run.isPending} onClick={() => run.mutate()}>
            {run.isPending ? 'Running…' : 'Run now'}
          </Button>
        </div>
        {jobs.data && (
          <>
            <p className="text-sm">
              Last run: <strong>{lastTick ? `${timeAgo(lastTick)} (${fmtDateTime(lastTick)})` : 'never'}</strong>
            </p>
            {stale && (
              <Callout tone="amber" title="The job runner has not run in the last 30 minutes">
                Scheduled messages and reminders wait until it runs. Set up a scheduler to call
                <code className="mx-1 break-all rounded bg-white px-1">POST {jobs.data.tickUrl}</code>
                every 5 minutes with header <code className="rounded bg-white px-1">x-cron-secret</code> (see DEPLOYMENT.md).
                {!jobs.data.cronSecretSet && <strong className="block">CRON_SECRET is not set on the server yet.</strong>}
              </Callout>
            )}
          </>
        )}
      </Card>
      <WebsiteConnection />
      <Card>
        <div className="mb-4">
          <Input placeholder="Filter by action, e.g. REFUND, CONTENT, ACCOUNT" value={action} onChange={(e) => (setAction(e.target.value), setPage(1))} />
        </div>
        {isLoading ? (
          <Loading />
        ) : !data?.logs?.length ? (
          <EmptyState title="No audit entries" />
        ) : (
          <>
            <ul className="divide-y divide-slate-100 text-sm">
              {data.logs.map((l: any) => (
                <li key={l.id} className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={/REFUND|SUSPEND|DELETE|RESET/.test(l.action) ? 'red' : /PUBLISH|LINK|CREATED/.test(l.action) ? 'green' : 'slate'}>{l.action.replace(/_/g, ' ').toLowerCase()}</Badge>
                      <span className="text-slate-600">{l.entity?.replace(/_/g, ' ')}</span>
                    </div>
                    {l.meta && <p className="mt-0.5 truncate font-mono text-xs text-slate-400">{JSON.stringify(l.meta)}</p>}
                  </div>
                  <div className="shrink-0 text-xs text-slate-500">
                    {l.user?.name ?? 'System'} · {fmtDateTime(l.createdAt)}
                  </div>
                </li>
              ))}
            </ul>
            <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
          </>
        )}
      </Card>
    </div>
  );
}

/** "Test website connection": asks the website to refresh now and explains the answer in plain words. */
function WebsiteConnection() {
  const { toast } = useFeedback();
  const check = useMutation({
    mutationFn: async () => (await api.post('/api/system/website-check')).data as { websiteUrl: string | null; result: WebsiteRefresh },
    onError: async (e) => toast(await apiError(e), 'error'),
  });
  return (
    <Card className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-semibold">Website connection</h2>
          <p className="text-sm text-slate-500">
            When you publish, the admin panel tells the website to show the change straight away. If that fails, the website still picks it up on its own
            within 5 minutes.
          </p>
        </div>
        <Button variant="ghost" disabled={check.isPending} onClick={() => check.mutate()}>
          {check.isPending ? 'Testing…' : 'Test website connection'}
        </Button>
      </div>
      {check.data && <WebsiteCheckResult url={check.data.websiteUrl} result={check.data.result} />}
    </Card>
  );
}

const Code = ({ children }: { children: ReactNode }) => <code className="break-all rounded bg-white px-1">{children}</code>;

function WebsiteCheckResult({ url, result }: { url: string | null; result: WebsiteRefresh }) {
  const at = <Code>{url}</Code>;
  const setUrl = (
    <span className="mt-1 block">
      Fix: on Render (moksha-api → Environment) set <Code>WEBSITE_URL</Code> to the address the live website actually opens on — copy it from the browser’s
      address bar.
    </span>
  );
  const later = <span className="mt-1 block">Until this is fixed, published changes take up to 5 minutes to appear on the website.</span>;

  if (result.status === 'refreshed') {
    return (
      <Callout tone="green" title="Connected">
        The website at {at} refreshed in {(result.ms / 1000).toFixed(1)} s. Published changes appear on the next page view.
      </Callout>
    );
  }
  if (result.status === 'not_configured') {
    return (
      <Callout tone="amber" title="Instant refresh is not set up">
        {result.missing.map((m, i) => (
          <span key={m}>
            {i > 0 && ' and '}
            <Code>{m}</Code>
          </span>
        ))}{' '}
        {result.missing.length > 1 ? 'are' : 'is'} empty on the API server, so published changes take up to 5 minutes to appear.
        <span className="mt-1 block">
          Fix: on Render (moksha-api → Environment) set <Code>WEBSITE_URL</Code> to the address the live website opens on, and{' '}
          <Code>WEBSITE_REVALIDATE_SECRET</Code> to the same value as <Code>REVALIDATE_SECRET</Code> in the website’s Vercel settings.
        </span>
      </Callout>
    );
  }
  switch (result.problem) {
    case 'secret_rejected':
      return (
        <Callout tone="red" title="The website rejected the secret">
          The website at {at} answered, but did not accept the shared secret.
          <span className="mt-1 block">
            Fix: <Code>WEBSITE_REVALIDATE_SECRET</Code> on Render must be exactly the same as <Code>REVALIDATE_SECRET</Code> in the website’s Vercel settings,
            and both must be set. After changing it on Vercel, redeploy the website.
          </span>
          {later}
        </Callout>
      );
    case 'not_website':
      return (
        <Callout tone="red" title="This address is not the Moksha website">
          {result.redirectTo ? (
            <>
              {at} redirects to <Code>{result.redirectTo}</Code>, so the refresh never reaches the website.
            </>
          ) : (
            <>
              Something answered at {at}
              {result.httpStatus ? ` (HTTP ${result.httpStatus})` : ''}, but it is not the Moksha website — for example, a domain that is not connected to
              Vercel yet shows a parking page.
            </>
          )}
          {setUrl}
          {later}
        </Callout>
      );
    case 'unreachable':
      return (
        <Callout tone="red" title="Could not reach the website">
          Nothing answered at {at}. Check <Code>WEBSITE_URL</Code> on Render for typos, and that the website is online in Vercel.
          {later}
        </Callout>
      );
    case 'timeout':
      return (
        <Callout tone="red" title="The website did not answer in time">
          {at} did not answer within 8 seconds. Try again; if it keeps happening, check the website in Vercel.
          {later}
        </Callout>
      );
    default:
      return (
        <Callout tone="red" title="The website answered with an error">
          {at} answered with HTTP {result.httpStatus}. Check the website’s logs in Vercel.
          {later}
        </Callout>
      );
  }
}
