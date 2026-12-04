import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ApiError } from '../lib/api';
import { assetUrl } from '../lib/assets';
import { adminApi, type AdminAction, type AdminSample, type AdminUser, type AdminUserUpdate } from '../lib/adminApi';
import { formatCount, formatDateTime, formatDuration } from '../lib/format';
import { localeTag, t } from '../lib/i18n';
import { useAccount } from '../stores/account';
import { toast } from '../stores/toast';
import { Button } from '../ui/Button';
import { Field } from '../ui/Field';
import { PageHeader, usePageTitle } from '../ui/Page';
import { ErrorState } from '../ui/States';

const actions: Record<AdminAction, string> = { ban: 'Suspend account', unban: 'Restore account', promote: 'Grant admin access', demote: 'Remove admin access', 'revoke-sessions': 'Revoke sessions', edit: 'Edit account' };
const display = (value: number | null | undefined, suffix = '') => value == null ? '—' : `${new Intl.NumberFormat(localeTag(), { maximumFractionDigits: 2 }).format(value)}${suffix}`;

function Chart({ title, samples, series, unit = '' }: { title: string; samples: AdminSample[]; series: { key: keyof AdminSample; label: string; color: string }[]; unit?: string }) {
  const points: AdminSample[] = [];
  for (const sample of samples) {
    const previous = points.at(-1);
    if (previous && sample.at - previous.at > 15) points.push({ at: previous.at + 5, cpu_percent: null, rss_mb: null, disk_used_percent: null, requests_per_second: null, errors_per_second: null, latency_ms: null });
    points.push(sample);
  }
  return <section className="min-w-0 rounded-2xl border border-line bg-surface-1 p-4" aria-label={title}>
    <h2 className="mb-1 font-semibold">{title}</h2>
    <p className="mb-5 text-xs text-ink-2">{t('Measured every 5 seconds. Gaps mean no data.')}</p>
    <div className="h-56 w-full min-w-0" role="img" aria-label={title}>
      {!samples.length ? <div className="grid h-full place-items-center text-sm text-ink-2">{t('Waiting for measured samples')}</div> : <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        <LineChart data={points} margin={{ top: 8, right: 8, bottom: 4, left: -20 }}>
          <CartesianGrid stroke="var(--color-line)" strokeDasharray="3 5" vertical={false} />
          <XAxis type="number" domain={['dataMin', 'dataMax']} dataKey="at" minTickGap={45} tickFormatter={(v: number) => new Date(v * 1000).toLocaleTimeString(localeTag(), { hour: '2-digit', minute: '2-digit' })} tick={{ fontSize: 11, fill: 'var(--color-ink-2)' }} axisLine={false} tickLine={false} />
          <YAxis tick={{ fontSize: 11, fill: 'var(--color-ink-2)' }} axisLine={false} tickLine={false} />
          <Tooltip labelFormatter={(v) => formatDateTime(Number(v))} formatter={(v) => display(Number(v), unit)} contentStyle={{ background: 'var(--color-surface-2)', border: '1px solid var(--color-line)', borderRadius: 12, color: 'var(--color-ink-0)' }} />
          {series.map((line) => <Line key={line.key} type="monotone" dataKey={line.key} name={t(line.label)} stroke={line.color} strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />)}
        </LineChart>
      </ResponsiveContainer>}
    </div>
    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2">{series.map((line) => <span key={line.key} className="flex items-center gap-2"><span className="size-2 rounded-full" style={{ backgroundColor: line.color }} />{t(line.label)}</span>)}</div>
  </section>;
}

export default function Admin() {
  usePageTitle(t('Admin panel'));
  const user = useAccount((s) => s.user);
  if (!user || user.role !== 'admin') return <section className="mx-4 my-6 rounded-2xl border border-line bg-surface-1 p-6"><ShieldCheck className="mb-4 text-ink-2" /><h1 className="text-xl font-bold">{t('Administrator access required.')}</h1><p className="mt-2 text-sm text-ink-2">{t('Sign in with an operator-approved administrator account.')}</p></section>;
  return <AdminContent owner={user.id} />;
}

function AdminContent({ owner }: { owner: string }) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [pending, setPending] = useState<{ user: AdminUser; action: AdminAction } | null>(null);
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [editing, setEditing] = useState<AdminUser | null>(null);
  const [editName, setEditName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editPassword, setEditPassword] = useState('');
  const [editRole, setEditRole] = useState<'admin' | 'user'>('user');
  const [editBanned, setEditBanned] = useState(false);
  const [editReason, setEditReason] = useState('');
  const dashboard = useQuery({ queryKey: ['admin', owner, 'dashboard'], queryFn: adminApi.dashboard, gcTime: 0, refetchInterval: 5000, refetchIntervalInBackground: false });
  const users = useQuery({ queryKey: ['admin', owner, 'users', query, offset], queryFn: () => adminApi.users(query, offset), gcTime: 0, refetchInterval: 5000 });
  const audit = useQuery({ queryKey: ['admin', owner, 'audit'], queryFn: adminApi.audit, gcTime: 0, refetchInterval: 5000 });
  const mutation = useMutation({
    mutationFn: () => adminApi.action(pending!.user.id, pending!.action, reason),
    onSuccess: () => { setPending(null); toast.success(t('Account access updated')); void queryClient.invalidateQueries({ queryKey: ['admin', owner] }); },
  });
  const editMutation = useMutation({
    mutationFn: (payload: AdminUserUpdate) => adminApi.updateUser(editing!.id, payload),
    onSuccess: () => {
      const wasSelf = editing?.id === owner;
      setEditing(null);
      setEditPassword('');
      toast.success(t('Account updated'));
      void queryClient.invalidateQueries({ queryKey: ['admin', owner] });
      if (wasSelf) void useAccount.getState().refresh();
    },
  });
  const requestAction = (target: AdminUser, action: AdminAction) => { setEditing(null); setPending({ user: target, action }); setReason(''); setConfirmed(false); mutation.reset(); };
  const startEdit = (target: AdminUser) => {
    setPending(null);
    setEditing(target);
    setEditName(target.display_name);
    setEditEmail(target.email);
    setEditPassword('');
    setEditRole(target.role);
    setEditBanned(Boolean(target.banned));
    setEditReason(target.reason || '');
    editMutation.reset();
  };
  const submitEdit = (event: FormEvent) => {
    event.preventDefault();
    if (!editing) return;
    const payload: AdminUserUpdate = {
      display_name: editName.trim(),
      email: editEmail.trim(),
      reason: editReason.trim(),
    };
    if (editPassword) payload.password = editPassword;
    if (editing.id !== owner) {
      payload.role = editRole;
      payload.banned = editBanned;
    }
    editMutation.mutate(payload);
  };
  const submitSearch = (event: FormEvent) => { event.preventDefault(); setOffset(0); setQuery(search); };
  const data = dashboard.data;
  const latest = data?.samples.at(-1);
  if (dashboard.error instanceof ApiError && [401, 403].includes(dashboard.error.status)) return <section className="p-6"><h1 className="text-xl font-bold">{t('Administrator access required.')}</h1></section>;
  return <div className="pb-6">
    <PageHeader title={t('Admin panel')} sub={t('Live operations and account controls')} actions={<Button variant="ghost" aria-label={t('Refresh dashboard')} onClick={() => void queryClient.invalidateQueries({ queryKey: ['admin', owner] })}><RefreshCw size={18} className={dashboard.isFetching ? 'animate-spin' : ''} /></Button>} />
    <div className="space-y-6 px-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface-1 px-4 py-3 text-sm"><span className="flex items-center gap-2"><Activity size={16} className="text-accent-text" />{t('Actual measurements only')}</span><span className="text-ink-2">{data ? t('Updated {time}', { time: formatDateTime(data.generated_at) }) : t('Loading')}</span></div>
      {latest && Date.now() / 1000 - latest.at > 20 && <p role="status" className="rounded-lg bg-surface-2 p-3 text-sm text-warn">{t('Telemetry is delayed. Last measurements are shown.')}</p>}
      {dashboard.isError && <ErrorState error={dashboard.error} onRetry={() => void dashboard.refetch()} />}
      {data && <>
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[
          [t('Users'), formatCount(data.users)], [t('Active sessions'), formatCount(data.sessions)], [t('Suspended accounts'), formatCount(data.banned)], [t('Server uptime'), formatDuration(data.uptime_seconds * 1000)],
          [t('Process memory'), display(latest?.rss_mb, ' MB')], [t('Process CPU · one core'), display(latest?.cpu_percent, '%')], [t('Disk used'), display(latest?.disk_used_percent, '%')], [t('Recorded plays'), formatCount(data.plays)],
        ].map(([label, value]) => <div key={label} className="min-w-0 rounded-xl border border-line bg-surface-1 p-4"><dt className="text-xs text-ink-2">{label}</dt><dd className="mt-2 truncate text-2xl font-bold tabular-nums">{value}</dd></div>)}</dl>
        <div className="grid min-w-0 gap-4 lg:grid-cols-2">
          <Chart title={t('Request traffic')} samples={data.samples} series={[{ key: 'requests_per_second', label: 'Requests / second', color: '#e8a33d' }, { key: 'errors_per_second', label: 'Server errors / second', color: '#ef6a6a' }]} />
          <Chart title={t('HTTP response time')} samples={data.samples} series={[{ key: 'latency_ms', label: 'Rolling average latency', color: '#71b6e8' }]} unit=" ms" />
          <Chart title={t('Process CPU · one core')} samples={data.samples} series={[{ key: 'cpu_percent', label: 'CPU usage', color: '#b49aef' }]} unit="%" />
          <Chart title={t('Process memory')} samples={data.samples} series={[{ key: 'rss_mb', label: 'Resident memory', color: '#80c5a7' }]} unit=" MB" />
        </div>
        <section aria-label={t('Services')}><h2 className="mb-3 text-xl font-bold">{t('Services')}</h2><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{data.components.map((component) => <article key={component.id} className="rounded-xl border border-line bg-surface-1 p-4"><div className="flex items-center justify-between gap-3"><h3 className="font-semibold">{t(component.name)}</h3><span className="rounded-full bg-surface-3 px-2 py-1 text-xs">{t(component.state === 'ok' ? 'Operational' : component.state === 'down' ? 'Unavailable' : component.state === 'degraded' ? 'Degraded' : 'Collecting data')}</span></div><p className="mt-3 text-sm text-ink-2">{t('Measured uptime')}: {display(component.uptime_90d, '%')}</p><p className="mt-1 text-xs text-ink-2">p50 {display(component.latency_p50_ms, ' ms')} · p95 {display(component.latency_p95_ms, ' ms')}</p></article>)}</div></section>
      </>}
      <section aria-labelledby="admin-users"><div className="mb-3 flex flex-wrap items-center justify-between gap-3"><h2 id="admin-users" className="text-xl font-bold">{t('User management')}</h2><span className="text-sm text-ink-2">{t('Total: {count}', { count: users.data?.total ?? 0 })}</span></div>
        <form onSubmit={submitSearch} className="mb-4 flex items-end gap-2"><Field className="min-w-0 flex-1" label={t('Search users')} placeholder={t('Name or email')} value={search} onChange={(e) => setSearch(e.target.value)} maxLength={100} /><Button type="submit" aria-label={t('Search users')} className="mb-0.5"><Search size={18} /></Button></form>
        {users.isError && <ErrorState error={users.error} onRetry={() => void users.refetch()} />}
        {pending && <form className="mb-4 space-y-3 rounded-xl border border-accent/50 bg-surface-2 p-4" onSubmit={(e) => { e.preventDefault(); if (confirmed) mutation.mutate(); }}>
          <h3 className="font-semibold">{t(actions[pending.action])}</h3><p className="break-all text-sm text-ink-2">{pending.user.email}</p>
          {pending.action === 'ban' && <Field label={t('Suspension reason')} value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={300} />}
          <label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" className="size-5 shrink-0 accent-amber-500" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />{t('I confirm this account action.')}</label>
          {mutation.isError && <p role="alert" className="text-sm text-danger">{t('Could not update account access. Refresh and try again.')}</p>}
          <div className="flex flex-wrap gap-2"><Button type="submit" variant={pending.action === 'ban' ? 'danger' : 'primary'} loading={mutation.isPending} disabled={!confirmed || (pending.action === 'ban' && !reason.trim())}>{t('Confirm action')}</Button><Button disabled={mutation.isPending} onClick={() => setPending(null)}>{t('Cancel')}</Button></div>
        </form>}
        {editing && <form className="mb-4 space-y-3 rounded-xl border border-accent/50 bg-surface-2 p-4" onSubmit={submitEdit}>
          <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">{t('Edit account')}</h3><span className="break-all text-xs text-ink-2">{editing.email}</span></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('Display name')} value={editName} onChange={(e) => setEditName(e.target.value)} required maxLength={48} />
            <Field label={t('Email')} type="email" value={editEmail} onChange={(e) => setEditEmail(e.target.value)} required maxLength={254} />
            <Field label={t('New password')} type="password" value={editPassword} onChange={(e) => setEditPassword(e.target.value)} placeholder={t('Leave blank to keep current')} minLength={8} maxLength={128} autoComplete="new-password" />
            <label className="block space-y-1 text-sm">
              <span className="font-medium text-ink-1">{t('Role')}</span>
              <select className="h-11 w-full rounded-xl border border-line bg-surface-1 px-3 text-ink-0 disabled:opacity-60" value={editRole} disabled={editing.id === owner} onChange={(e) => setEditRole(e.target.value as 'admin' | 'user')}>
                <option value="user">{t('Listener')}</option>
                <option value="admin">{t('Administrator')}</option>
              </select>
            </label>
          </div>
          {editing.id !== owner && <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-sm">
              <span className="font-medium text-ink-1">{t('Account status')}</span>
              <select className="h-11 w-full rounded-xl border border-line bg-surface-1 px-3 text-ink-0" value={editBanned ? 'banned' : 'active'} onChange={(e) => setEditBanned(e.target.value === 'banned')}>
                <option value="active">{t('Active')}</option>
                <option value="banned">{t('Suspended')}</option>
              </select>
            </label>
            <Field label={editBanned ? t('Suspension reason') : t('Note (optional)')} value={editReason} onChange={(e) => setEditReason(e.target.value)} maxLength={300} />
          </div>}
          {editMutation.isError && <p role="alert" className="text-sm text-danger">{editMutation.error instanceof ApiError ? editMutation.error.message : t('Could not update account. Refresh and try again.')}</p>}
          <div className="flex flex-wrap gap-2"><Button type="submit" variant="primary" loading={editMutation.isPending}>{t('Save changes')}</Button><Button type="button" disabled={editMutation.isPending} onClick={() => setEditing(null)}>{t('Cancel')}</Button></div>
        </form>}
        <ul className="space-y-3">{users.data?.items.map((target) => { const avatarSrc = assetUrl(target.avatar_url); return <li key={target.id} className="rounded-xl border border-line bg-surface-1 p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div className="flex min-w-0 items-start gap-3">{avatarSrc ? <img src={avatarSrc} alt={target.display_name} className="size-11 shrink-0 rounded-full bg-surface-3 object-cover" /> : <span className="grid size-11 shrink-0 place-items-center rounded-full bg-surface-3 text-sm font-bold text-ink-1">{target.display_name.slice(0, 1).toUpperCase()}</span>}<div className="min-w-0"><h3 className="break-words font-semibold">{target.display_name} <span className="text-xs text-ink-2">{t(target.role === 'admin' ? 'Administrator' : 'Listener')}</span></h3><p className="break-all text-sm text-ink-2">{target.email}</p><p className="mt-1 text-xs text-ink-2">{t('Active sessions')}: {target.sessions} · {t('Joined {time}', { time: formatDateTime(target.created_at) })}</p>{Boolean(target.banned) && <p className="mt-2 break-words text-sm text-danger">{t('Suspended')}: {target.reason}</p>}</div></div><div className="flex flex-wrap gap-2"><Button variant="secondary" onClick={() => startEdit(target)}>{t('Edit account')}</Button>{target.id !== owner && <><Button variant={target.banned ? 'secondary' : 'danger'} onClick={() => requestAction(target, target.banned ? 'unban' : 'ban')}>{t(target.banned ? 'Restore account' : 'Suspend account')}</Button><Button onClick={() => requestAction(target, 'revoke-sessions')}>{t('Revoke sessions')}</Button><Button disabled={Boolean(target.banned)} onClick={() => requestAction(target, target.role === 'admin' ? 'demote' : 'promote')}>{t(target.role === 'admin' ? 'Remove admin access' : 'Grant admin access')}</Button></>}</div></div></li>; })}</ul>
        {users.data?.total === 0 && <p className="py-4 text-sm text-ink-2">{t('No users found')}</p>}
        <div className="mt-3 flex justify-between gap-3"><Button disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 20))}>{t('Previous')}</Button><Button disabled={!users.data || offset + 20 >= users.data.total} onClick={() => setOffset(offset + 20)}>{t('Next')}</Button></div>
      </section>
      <section aria-labelledby="admin-audit"><h2 id="admin-audit" className="mb-3 text-xl font-bold">{t('Audit log')}</h2>{audit.isError && <ErrorState error={audit.error} onRetry={() => void audit.refetch()} />}<ul className="divide-y divide-line rounded-xl border border-line bg-surface-1 px-4">{audit.data?.items.map((entry) => <li key={entry.id} className="py-3 text-sm"><p>{t(actions[entry.action as AdminAction] ?? entry.action)} · {entry.target_name ?? entry.target_id}</p><p className="mt-1 text-xs text-ink-2">{entry.actor_name ?? t('Server operator')} · {formatDateTime(entry.at)}</p>{entry.reason && <p className="mt-1 break-words text-xs text-ink-2">{entry.reason}</p>}</li>)}</ul>{audit.data?.items.length === 0 && <p className="text-sm text-ink-2">{t('No administrative actions yet')}</p>}</section>
      {data && <section><h2 className="mb-3 text-xl font-bold">{t('Server starts')}</h2><div className="flex flex-wrap gap-2">{data.restarts.map((at, i) => <span key={`${at}-${i}`} className="rounded-lg bg-surface-2 px-3 py-2 text-xs text-ink-2">{formatDateTime(at)}</span>)}</div></section>}
      <p className="text-xs text-ink-2">{t('Metrics describe this API process and its filesystem, not every machine at the hosting provider.')}</p>
    </div>
  </div>;
}
