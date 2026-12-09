import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Ban,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Clock,
  Cpu,
  Disc3,
  Gauge,
  HardDrive,
  ListMusic,
  LogOut,
  Pencil,
  Play,
  RefreshCw,
  Search,
  Server,
  Shield,
  ShieldCheck,
  ShieldOff,
  Sparkles,
  TrendingUp,
  UserCheck,
  Users,
  UserX,
  X,
  Zap,
} from 'lucide-react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Link } from 'react-router';
import { flattenTracks, useCharts, useGenres } from '../data/queries';
import { ApiError } from '../lib/api';
import { assetUrl } from '../lib/assets';
import { adminApi, type AdminAction, type AdminSample, type AdminUser, type AdminUserUpdate } from '../lib/adminApi';
import { formatCount, formatDateTime, formatDuration } from '../lib/format';
import { localeTag, t } from '../lib/i18n';
import { genreColors } from '../ui/Cards';
import { useAccount } from '../stores/account';
import { toast } from '../stores/toast';
import { Artwork } from '../ui/Artwork';
import { Avatar } from '../ui/Avatar';
import { Button, IconButton } from '../ui/Button';
import { Field } from '../ui/Field';
import { usePageTitle } from '../ui/Page';
import { Badge } from '../ui/shadcn/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/shadcn/card';
import { Progress } from '../ui/shadcn/progress';
import { Separator } from '../ui/shadcn/separator';
import { StatCard } from '../ui/shadcn/stat';
import { Tabs } from '../ui/shadcn/tabs';
import { ErrorState } from '../ui/States';

const actions: Record<AdminAction, string> = {
  ban: 'Suspend account',
  unban: 'Restore account',
  promote: 'Grant admin access',
  demote: 'Remove admin access',
  'revoke-sessions': 'Revoke sessions',
  edit: 'Edit account',
};

const display = (value: number | null | undefined, suffix = '') =>
  value == null ? '—' : `${new Intl.NumberFormat(localeTag(), { maximumFractionDigits: 2 }).format(value)}${suffix}`;

type Tab = 'overview' | 'people' | 'catalogue' | 'audit';

function LivePill() {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-ok/15 px-2.5 py-1 text-[11px] font-bold uppercase tracking-[0.08em] text-ok">
      <span className="relative flex size-1.5">
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-ok opacity-70" />
        <span className="relative inline-flex size-1.5 rounded-full bg-ok" />
      </span>
      {t('Live')}
    </span>
  );
}

function Chart({
  title,
  description,
  samples,
  series,
  unit = '',
}: {
  title: string;
  description?: string;
  samples: AdminSample[];
  series: { key: keyof AdminSample; label: string; color: string }[];
  unit?: string;
}) {
  const points: AdminSample[] = [];
  for (const sample of samples) {
    const previous = points.at(-1);
    if (previous && sample.at - previous.at > 15) {
      points.push({ at: previous.at + 5, cpu_percent: null, rss_mb: null, disk_used_percent: null, requests_per_second: null, errors_per_second: null, latency_ms: null });
    }
    points.push(sample);
  }
  const id = `grad-${series[0]?.key ?? 'line'}`;
  return (
    <Card>
      <CardHeader>
        <div className="min-w-0">
          <CardTitle>{title}</CardTitle>
          <CardDescription>{description ?? t('Measured every 5 seconds. Gaps mean no data.')}</CardDescription>
        </div>
        <Badge variant="outline" className="hidden sm:inline-flex">
          <Activity size={11} aria-hidden /> {t('Live')}
        </Badge>
      </CardHeader>
      <CardContent className="pt-4">
        <div className="h-48 w-full min-w-0" role="img" aria-label={title}>
          {!samples.length ? (
            <div className="grid h-full place-items-center text-sm text-ink-2">{t('Waiting for measured samples')}</div>
          ) : (
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <AreaChart data={points} margin={{ top: 8, right: 8, bottom: 4, left: -20 }}>
                <defs>
                  {series.map((line) => (
                    <linearGradient key={line.key} id={`${id}-${line.key}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={line.color} stopOpacity={0.32} />
                      <stop offset="100%" stopColor={line.color} stopOpacity={0.02} />
                    </linearGradient>
                  ))}
                </defs>
                <CartesianGrid stroke="var(--color-line)" strokeDasharray="3 5" vertical={false} />
                <XAxis
                  type="number"
                  domain={['dataMin', 'dataMax']}
                  dataKey="at"
                  minTickGap={45}
                  tickFormatter={(v: number) => new Date(v * 1000).toLocaleTimeString(localeTag(), { hour: '2-digit', minute: '2-digit' })}
                  tick={{ fontSize: 11, fill: 'var(--color-ink-2)' }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis tick={{ fontSize: 11, fill: 'var(--color-ink-2)' }} axisLine={false} tickLine={false} width={44} />
                <Tooltip
                  labelFormatter={(v) => formatDateTime(Number(v))}
                  formatter={(v) => display(Number(v), unit)}
                  contentStyle={{ background: 'var(--color-surface-2)', border: '1px solid var(--color-line)', borderRadius: 12, color: 'var(--color-ink-0)', fontSize: 12 }}
                />
                {series.map((line) => (
                  <Area
                    key={line.key}
                    type="monotone"
                    dataKey={line.key}
                    name={t(line.label)}
                    stroke={line.color}
                    strokeWidth={2}
                    fill={`url(#${id}-${line.key})`}
                    dot={false}
                    connectNulls={false}
                    isAnimationActive={false}
                  />
                ))}
              </AreaChart>
            </ResponsiveContainer>
          )}
        </div>
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2">
          {series.map((line) => (
            <span key={line.key} className="flex items-center gap-2">
              <span className="size-2 rounded-full" style={{ backgroundColor: line.color }} />
              {t(line.label)}
            </span>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

function SectionTitle({ title, sub, action }: { title: string; sub?: string; action?: ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-[20px] font-bold tracking-tight">{title}</h2>
        {sub && <p className="mt-0.5 text-[13px] text-ink-2">{sub}</p>}
      </div>
      {action}
    </div>
  );
}

function UserRow({
  target,
  owner,
  onEdit,
  onAction,
}: {
  target: AdminUser;
  owner: string;
  onEdit: (user: AdminUser) => void;
  onAction: (user: AdminUser, action: AdminAction) => void;
}) {
  const avatar = assetUrl(target.avatar_url) ?? undefined;
  const admin = target.role === 'admin';
  return (
    <li className="group flex min-w-0 items-center gap-3 px-4 py-3 transition-colors hover:bg-surface-2/60">
      <Avatar src={avatar} name={target.display_name} size={40} className="shrink-0 ring-2 ring-surface-3" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <p className="truncate text-[14px] font-semibold leading-snug">{target.display_name}</p>
          {admin && <Badge variant="accent">{t('Admin')}</Badge>}
          {target.banned ? <Badge variant="danger">{t('Suspended')}</Badge> : admin ? null : <Badge variant="secondary">{t('Listener')}</Badge>}
        </div>
        <p className="truncate text-[12.5px] text-ink-2">{target.email}</p>
        <p className="mt-0.5 truncate text-[11.5px] text-ink-2 md:hidden">
          {t('Joined {time}', { time: formatDateTime(target.created_at) })} · {target.sessions} {t('sessions')}
        </p>
      </div>
      <div className="hidden w-20 shrink-0 text-right text-[12px] tabular-nums text-ink-1 md:block">
        {target.sessions > 0 ? <Badge variant="success">{target.sessions}</Badge> : <span className="text-ink-2">0</span>}
        <p className="mt-1 text-[10.5px] uppercase tracking-wide text-ink-2">{t('sessions')}</p>
      </div>
      <div className="hidden w-28 shrink-0 text-right text-[11.5px] leading-snug text-ink-2 lg:block">
        <p>{formatDateTime(target.last_login_at ?? target.created_at)}</p>
        <p className="text-[10.5px] uppercase tracking-wide">{t('Last sign-in')}</p>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <IconButton label={t('Edit account')} onClick={() => onEdit(target)}>
          <Pencil size={17} aria-hidden />
        </IconButton>
        {target.id !== owner && (
          <>
            <IconButton
              label={t(target.banned ? 'Restore account' : 'Suspend account')}
              onClick={() => onAction(target, target.banned ? 'unban' : 'ban')}
              className={target.banned ? 'text-ok' : 'text-ink-2 hover:text-danger'}
            >
              {target.banned ? <UserCheck size={18} aria-hidden /> : <Ban size={17} aria-hidden />}
            </IconButton>
            <IconButton label={t('Revoke sessions')} onClick={() => onAction(target, 'revoke-sessions')} className="hidden lg:grid">
              <LogOut size={17} aria-hidden />
            </IconButton>
            <IconButton
              label={t(target.role === 'admin' ? 'Remove admin access' : 'Grant admin access')}
              onClick={() => onAction(target, target.role === 'admin' ? 'demote' : 'promote')}
              className="hidden lg:grid"
            >
              <Shield size={17} aria-hidden />
            </IconButton>
          </>
        )}
      </div>
    </li>
  );
}

export default function Admin() {
  usePageTitle(t('Admin panel'), { noindex: true, description: t('Live operations and account controls.') });
  const user = useAccount((s) => s.user);
  if (!user || user.role !== 'admin') {
    return (
      <section className="mx-4 my-6 rounded-2xl border border-line bg-surface-1 p-6">
        <ShieldCheck className="mb-4 text-ink-2" />
        <h1 className="text-xl font-bold">{t('Administrator access required.')}</h1>
        <p className="mt-2 text-sm text-ink-2">{t('Sign in with an operator-approved administrator account.')}</p>
      </section>
    );
  }
  return <AdminContent owner={user.id} />;
}

function AdminContent({ owner }: { owner: string }) {
  const queryClient = useQueryClient();
  const account = useAccount((s) => s.user);
  const [tab, setTab] = useState<Tab>('overview');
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

  const dashboard = useQuery({
    queryKey: ['admin', owner, 'dashboard'],
    queryFn: adminApi.dashboard,
    gcTime: 0,
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
  });
  const users = useQuery({
    queryKey: ['admin', owner, 'users', query, offset],
    queryFn: () => adminApi.users(query, offset),
    gcTime: 0,
    refetchInterval: 5000,
  });
  const audit = useQuery({ queryKey: ['admin', owner, 'audit'], queryFn: adminApi.audit, gcTime: 0, refetchInterval: 5000 });
  const genres = useGenres();
  const charts = useCharts();
  const topTracks = useMemo(() => flattenTracks(charts.data).slice(0, 6), [charts.data]);
  const genreCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const track of flattenTracks(charts.data)) {
      const name = track.genre?.trim();
      if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return counts;
  }, [charts.data]);

  const mutation = useMutation({
    mutationFn: () => adminApi.action(pending!.user.id, pending!.action, reason),
    onSuccess: () => {
      setPending(null);
      toast.success(t('Account access updated'));
      void queryClient.invalidateQueries({ queryKey: ['admin', owner] });
    },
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

  const requestAction = (target: AdminUser, action: AdminAction) => {
    setEditing(null);
    setPending({ user: target, action });
    setReason('');
    setConfirmed(false);
    mutation.reset();
  };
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
  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    setOffset(0);
    setQuery(search);
  };

  const data = dashboard.data;
  const latest = data?.samples.at(-1);
  const delayed = Boolean(latest && Date.now() / 1000 - latest.at > 20);
  const denied = dashboard.error instanceof ApiError && [401, 403].includes(dashboard.error.status);
  if (denied) {
    return (
      <section className="p-6">
        <h1 className="text-xl font-bold">{t('Administrator access required.')}</h1>
      </section>
    );
  }

  const refreshing = dashboard.isFetching || users.isFetching || audit.isFetching;
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['admin', owner] });
  const adminAvatar = account?.avatar_url;

  return (
    <div className="pb-10">
      <header className="relative mx-4 mt-3 overflow-hidden rounded-3xl border border-line bg-surface-1 p-5 sm:p-6">
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(90%_140%_at_100%_0%,var(--color-accent-soft),transparent_65%)]" />
        <div aria-hidden className="pointer-events-none absolute -right-10 -top-16 size-56 rounded-full bg-accent/10 blur-3xl" />
        <div className="relative flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.18em] text-accent-text">
              <Sparkles size={13} aria-hidden /> {t('Control room')}
            </p>
            <h1 className="mt-2 text-[30px] font-bold leading-tight tracking-tight sm:text-[36px]">{t('Admin panel')}</h1>
            <p className="mt-1 max-w-xl text-[14px] leading-relaxed text-ink-1">
              {t('Live operations, people and catalogue — every number below is measured, never guessed.')}
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2 text-[12px] text-ink-2">
              <LivePill />
              <span>{data ? t('Updated {time}', { time: formatDateTime(data.generated_at) }) : t('Loading')}</span>
              <Separator vertical className="h-3" />
              <span>{t('Actual measurements only')}</span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-2.5 rounded-full border border-line bg-surface-2 py-1 pl-1 pr-3">
              <Avatar src={adminAvatar} name={account?.display_name} size={34} />
              <div className="min-w-0">
                <p className="max-w-32 truncate text-[12.5px] font-semibold leading-tight">{account?.display_name}</p>
                <p className="text-[10.5px] uppercase tracking-wide text-accent-text">{t('Administrator')}</p>
              </div>
            </div>
            <IconButton label={t('Refresh dashboard')} onClick={refresh} tone="solid">
              <RefreshCw size={18} className={refreshing ? 'animate-spin' : ''} aria-hidden />
            </IconButton>
          </div>
        </div>
      </header>

      <div className="mx-4 mt-4">
        <Tabs<Tab>
          value={tab}
          onChange={setTab}
          label={t('Admin sections')}
          options={[
            { value: 'overview', label: t('Overview'), icon: <Gauge size={15} aria-hidden /> },
            { value: 'people', label: t('People'), icon: <Users size={15} aria-hidden />, count: users.data?.total },
            { value: 'catalogue', label: t('Catalogue'), icon: <Disc3 size={15} aria-hidden /> },
            { value: 'audit', label: t('Audit'), icon: <ListMusic size={15} aria-hidden /> },
          ]}
          className="w-fit max-w-full"
        />
      </div>

      <div className="mt-5 space-y-6 px-4">
        {delayed && (
          <p role="status" className="rounded-xl bg-surface-2 px-4 py-3 text-sm text-warn">
            {t('Telemetry is delayed. Last measurements are shown.')}
          </p>
        )}
        {dashboard.isError && <ErrorState error={dashboard.error} onRetry={() => void dashboard.refetch()} />}

        {tab === 'overview' && (
          <>
            {data ? (
              <>
                <section aria-label={t('Key numbers')}>
                  <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                    <StatCard label={t('Users')} value={formatCount(data.users)} hint={t('Accounts on this server')} icon={<Users size={16} aria-hidden />} tone="accent" />
                    <StatCard label={t('Active sessions')} value={formatCount(data.sessions)} hint={t('Signed-in right now')} icon={<Zap size={16} aria-hidden />} tone="ok" />
                    <StatCard label={t('Suspended')} value={formatCount(data.banned)} hint={t('Access is blocked')} icon={<UserX size={16} aria-hidden />} tone={data.banned > 0 ? 'danger' : 'neutral'} />
                    <StatCard label={t('Recorded plays')} value={formatCount(data.plays)} hint={t('Listening events kept')} icon={<Play size={16} aria-hidden />} />
                    <StatCard label={t('Server uptime')} value={formatDuration(data.uptime_seconds * 1000)} hint={t('Since the last start')} icon={<Clock size={16} aria-hidden />} />
                    <StatCard label={t('Process memory')} value={display(latest?.rss_mb, ' MB')} hint={t('Resident set size')} icon={<Server size={16} aria-hidden />} />
                    <StatCard label={t('Process CPU')} value={display(latest?.cpu_percent, '%')} hint={t('One core')} icon={<Cpu size={16} aria-hidden />} tone={(latest?.cpu_percent ?? 0) > 80 ? 'warn' : 'neutral'} />
                    <StatCard label={t('Disk used')} value={display(latest?.disk_used_percent, '%')} hint={t('This API filesystem')} icon={<HardDrive size={16} aria-hidden />} tone={(latest?.disk_used_percent ?? 0) > 85 ? 'danger' : 'neutral'} />
                  </div>
                </section>

                <section aria-label={t('Second server statistics')}>
                  <SectionTitle title={t('Second server')} sub={t('Live health and cache statistics for audio streaming.')} />
                  <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                    <StatCard label={t('Second server uptime')} value={data.streamer.state === 'ok' ? formatDuration(data.streamer.uptime_seconds * 1000) : t('Unavailable')} hint={t('Since the last start')} icon={<Clock size={16} aria-hidden />} tone={data.streamer.state === 'ok' ? 'ok' : 'danger'} />
                    <StatCard label={t('Stream requests')} value={formatCount(data.streamer.stream_requests)} hint={t('Handled by the second server')} icon={<Play size={16} aria-hidden />} />
                    <StatCard label={t('Cached tracks')} value={formatCount(data.streamer.cached_tracks)} hint={`${(data.streamer.cached_bytes / 1024 / 1024).toFixed(1)} MB / ${(data.streamer.cache_max_bytes / 1024 / 1024).toFixed(0)} MB`} icon={<HardDrive size={16} aria-hidden />} />
                    <StatCard label={t('Cache hits / misses')} value={`${formatCount(data.streamer.cache_hits)} / ${formatCount(data.streamer.cache_misses)}`} hint={data.streamer.state === 'ok' ? t('Streamer is connected') : t('Check Space configuration')} icon={<Server size={16} aria-hidden />} tone={data.streamer.state === 'ok' ? 'ok' : 'danger'} />
                  </div>
                </section>

                <section className="grid min-w-0 gap-4 xl:grid-cols-2" aria-label={t('Traffic and health')}>
                  <Chart
                    title={t('Request traffic')}
                    samples={data.samples}
                    series={[
                      { key: 'requests_per_second', label: 'Requests / second', color: 'var(--color-accent)' },
                      { key: 'errors_per_second', label: 'Server errors / second', color: 'var(--color-danger)' },
                    ]}
                  />
                  <Chart
                    title={t('HTTP response time')}
                    samples={data.samples}
                    series={[{ key: 'latency_ms', label: 'Rolling average latency', color: '#71b6e8' }]}
                    unit=" ms"
                  />
                  <Chart
                    title={t('Process CPU · one core')}
                    samples={data.samples}
                    series={[{ key: 'cpu_percent', label: 'CPU usage', color: '#b49aef' }]}
                    unit="%"
                  />
                  <Chart
                    title={t('Process memory')}
                    samples={data.samples}
                    series={[{ key: 'rss_mb', label: 'Resident memory', color: '#80c5a7' }]}
                    unit=" MB"
                  />
                </section>

                <section aria-label={t('Services')}>
                  <SectionTitle title={t('Services')} sub={t('The parts this player depends on, measured from the server.')} />
                  <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {data.components.map((component) => {
                      const state = component.state;
                      const tone = state === 'ok' ? 'success' : state === 'down' ? 'danger' : state === 'degraded' ? 'warning' : 'secondary';
                      return (
                        <Card key={component.id} className="p-4">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <h3 className="truncate text-[14px] font-semibold">{t(component.name)}</h3>
                              <p className="mt-0.5 text-[11.5px] text-ink-2">p50 {display(component.latency_p50_ms, ' ms')} · p95 {display(component.latency_p95_ms, ' ms')}</p>
                            </div>
                            <Badge variant={tone}>
                              <CircleDot size={10} aria-hidden />
                              {t(state === 'ok' ? 'Operational' : state === 'down' ? 'Unavailable' : state === 'degraded' ? 'Degraded' : 'Collecting data')}
                            </Badge>
                          </div>
                          <div className="mt-3 flex items-center gap-2">
                            <Progress value={component.uptime_90d ?? 0} tone={state === 'ok' ? 'ok' : state === 'down' ? 'danger' : 'warn'} label={t('Measured uptime')} />
                            <span className="w-12 shrink-0 text-right text-[11.5px] tabular-nums text-ink-1">{display(component.uptime_90d, '%')}</span>
                          </div>
                          <p className="mt-1.5 text-[10.5px] uppercase tracking-wide text-ink-2">{t('Measured uptime')} · 90d</p>
                        </Card>
                      );
                    })}
                  </div>
                </section>

                {data.incidents.length > 0 && (
                  <section aria-label={t('Incidents')}>
                    <SectionTitle title={t('Incidents')} />
                    <div className="space-y-2">
                      {data.incidents.map((incident) => (
                        <Card key={incident.id} className="flex items-start gap-3 p-4">
                          <AlertTriangle size={18} className={incident.resolved_at ? 'text-ink-2' : 'text-warn'} aria-hidden />
                          <div className="min-w-0 flex-1">
                            <p className="text-[14px] font-semibold">{incident.title}</p>
                            <p className="text-[12px] text-ink-2">
                              {t(incident.component)} · {formatDateTime(incident.started_at)}
                              {incident.resolved_at ? ` → ${formatDateTime(incident.resolved_at)}` : ` · ${t('Ongoing')}`}
                            </p>
                          </div>
                          <Badge variant={incident.resolved_at ? 'secondary' : 'warning'}>{t(incident.resolved_at ? 'Resolved' : 'Ongoing')}</Badge>
                        </Card>
                      ))}
                    </div>
                  </section>
                )}

                <section>
                  <SectionTitle title={t('Server starts')} sub={t('When this API process last restarted.')} />
                  <div className="flex flex-wrap gap-2">
                    {data.restarts.length === 0 ? (
                      <p className="text-sm text-ink-2">{t('No restarts recorded')}</p>
                    ) : (
                      data.restarts.map((at, i) => (
                        <span key={`${at}-${i}`} className="rounded-lg bg-surface-2 px-3 py-2 text-xs tabular-nums text-ink-2">
                          {formatDateTime(at)}
                        </span>
                      ))
                    )}
                  </div>
                </section>
              </>
            ) : (
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                {Array.from({ length: 8 }, (_, i) => (
                  <div key={i} className="skeleton h-28 rounded-2xl" />
                ))}
              </div>
            )}
            <p className="text-[11px] text-ink-2">{t('Metrics describe this API process and its filesystem, not every machine at the hosting provider.')}</p>
          </>
        )}

        {tab === 'people' && (
          <section aria-labelledby="admin-users">
            <SectionTitle
              title={t('People')}
              sub={t('Accounts, access and sessions. Every change is written to the audit log.')}
              action={<Badge variant="outline">{t('Total: {count}', { count: users.data?.total ?? 0 })}</Badge>}
            />

            <form onSubmit={submitSearch} role="search" className="mb-4 flex items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <Search size={18} aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-2" />
                <input
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  aria-label={t('Search users')}
                  placeholder={t('Search by name or email')}
                  maxLength={100}
                  className="h-11 w-full rounded-xl border border-line bg-surface-1 pl-10 pr-10 text-[15px] placeholder:text-ink-2 focus:border-accent/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 [&::-webkit-search-cancel-button]:hidden"
                />
                {search && (
                  <button type="button" aria-label={t('Clear search')} onClick={() => { setSearch(''); setQuery(''); setOffset(0); }} className="absolute right-0 top-0 grid size-11 place-items-center text-ink-2 hover:text-ink-0">
                    <X size={17} aria-hidden />
                  </button>
                )}
              </div>
              <Button type="submit" variant="primary" className="shrink-0 px-4">
                {t('Search')}
              </Button>
            </form>

            {editing && (
              <Card className="mb-4 border-accent/40">
                <CardHeader>
                  <div className="flex min-w-0 items-center gap-3">
                    <Avatar src={assetUrl(editing.avatar_url) ?? undefined} name={editing.display_name} size={40} />
                    <div className="min-w-0">
                      <CardTitle>{t('Edit account')}</CardTitle>
                      <CardDescription className="truncate">{editing.email}</CardDescription>
                    </div>
                  </div>
                  <IconButton label={t('Close')} onClick={() => setEditing(null)}>
                    <X size={18} aria-hidden />
                  </IconButton>
                </CardHeader>
                <form onSubmit={submitEdit}>
                  <CardContent className="grid gap-3 sm:grid-cols-2">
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
                    {editing.id !== owner && (
                      <>
                        <label className="block space-y-1 text-sm">
                          <span className="font-medium text-ink-1">{t('Account status')}</span>
                          <select className="h-11 w-full rounded-xl border border-line bg-surface-1 px-3 text-ink-0" value={editBanned ? 'banned' : 'active'} onChange={(e) => setEditBanned(e.target.value === 'banned')}>
                            <option value="active">{t('Active')}</option>
                            <option value="banned">{t('Suspended')}</option>
                          </select>
                        </label>
                        <Field label={editBanned ? t('Suspension reason') : t('Note (optional)')} value={editReason} onChange={(e) => setEditReason(e.target.value)} maxLength={300} />
                      </>
                    )}
                  </CardContent>
                  {editMutation.isError && (
                    <p role="alert" className="px-4 pb-2 text-sm text-danger">
                      {editMutation.error instanceof ApiError ? editMutation.error.message : t('Could not update account. Refresh and try again.')}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2 px-4 pb-4">
                    <Button type="submit" variant="primary" loading={editMutation.isPending}>
                      {t('Save changes')}
                    </Button>
                    <Button type="button" disabled={editMutation.isPending} onClick={() => setEditing(null)}>
                      {t('Cancel')}
                    </Button>
                  </div>
                </form>
              </Card>
            )}

            {pending && (
              <Card className="mb-4 border-accent/40">
                <CardHeader>
                  <div className="min-w-0">
                    <CardTitle>{t(actions[pending.action])}</CardTitle>
                    <CardDescription className="break-all">{pending.user.display_name} · {pending.user.email}</CardDescription>
                  </div>
                  <IconButton label={t('Cancel')} onClick={() => setPending(null)}>
                    <X size={18} aria-hidden />
                  </IconButton>
                </CardHeader>
                <form onSubmit={(e) => { e.preventDefault(); if (confirmed) mutation.mutate(); }}>
                  <CardContent className="space-y-3">
                    {pending.action === 'ban' && <Field label={t('Suspension reason')} value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={300} />}
                    <label className="flex min-h-11 items-center gap-3 text-sm">
                      <input type="checkbox" className="size-5 shrink-0 accent-[var(--c-accent)]" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                      {t('I confirm this account action.')}
                    </label>
                    {mutation.isError && <p role="alert" className="text-sm text-danger">{t('Could not update account access. Refresh and try again.')}</p>}
                  </CardContent>
                  <div className="flex flex-wrap gap-2 px-4 pb-4">
                    <Button type="submit" variant={pending.action === 'ban' ? 'danger' : 'primary'} loading={mutation.isPending} disabled={!confirmed || (pending.action === 'ban' && !reason.trim())}>
                      {t('Confirm action')}
                    </Button>
                    <Button disabled={mutation.isPending} onClick={() => setPending(null)}>
                      {t('Cancel')}
                    </Button>
                  </div>
                </form>
              </Card>
            )}

            {users.isError && <ErrorState error={users.error} onRetry={() => void users.refetch()} />}

            <Card className="overflow-hidden">
              <div className="hidden grid-cols-[minmax(0,1fr)_80px_112px_auto] gap-3 border-b border-line px-4 py-2.5 text-[10.5px] font-bold uppercase tracking-[0.1em] text-ink-2 md:grid">
                <span>{t('Account')}</span>
                <span className="text-right">{t('Sessions')}</span>
                <span className="text-right">{t('Last sign-in')}</span>
                <span className="text-right">{t('Actions')}</span>
              </div>
              {users.isPending ? (
                <div className="space-y-2 p-4">
                  {Array.from({ length: 6 }, (_, i) => (
                    <div key={i} className="flex items-center gap-3">
                      <div className="skeleton size-10 rounded-full" />
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="skeleton h-3.5 w-40 rounded" />
                        <div className="skeleton h-3 w-56 rounded" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : users.data && users.data.items.length > 0 ? (
                <ul className="divide-y divide-line">
                  {users.data.items.map((target) => (
                    <UserRow key={target.id} target={target} owner={owner} onEdit={startEdit} onAction={requestAction} />
                  ))}
                </ul>
              ) : (
                <div className="grid place-items-center gap-2 px-4 py-12 text-center">
                  <Users size={28} className="text-ink-2" aria-hidden />
                  <p className="text-[14px] font-semibold">{t('No users found')}</p>
                  <p className="max-w-xs text-[12.5px] text-ink-2">{t('Try a different name or email address.')}</p>
                </div>
              )}
              <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-3">
                <p className="text-[12px] text-ink-2">
                  {users.data ? t('{from}–{to} of {total}', { from: users.data.items.length ? offset + 1 : 0, to: offset + users.data.items.length, total: users.data.total }) : '—'}
                </p>
                <div className="flex items-center gap-1">
                  <IconButton label={t('Previous')} disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 20))}>
                    <ChevronLeft size={20} aria-hidden />
                  </IconButton>
                  <IconButton label={t('Next')} disabled={!users.data || offset + 20 >= users.data.total} onClick={() => setOffset(offset + 20)}>
                    <ChevronRight size={20} aria-hidden />
                  </IconButton>
                </div>
              </div>
            </Card>
          </section>
        )}

        {tab === 'catalogue' && (
          <>
            <section aria-labelledby="catalogue-genres">
              <SectionTitle
                title={t('Genres')}
                sub={t('The public genre pages. Each one has its own title, keywords and share card.')}
                action={<Link to="/genres" className="inline-flex min-h-9 items-center gap-1 rounded-full px-3 text-[13px] font-semibold text-accent-text hover:bg-surface-2">{t('Open catalogue')} <ArrowUpRight size={14} aria-hidden /></Link>}
              />
              {genres.isPending ? (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                  {Array.from({ length: 8 }, (_, i) => <div key={i} className="skeleton h-20 rounded-xl" />)}
                </div>
              ) : genres.isError ? (
                <ErrorState error={genres.error} onRetry={() => void genres.refetch()} compact />
              ) : (
                <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                  {(genres.data ?? []).map((genre) => {
                    const [start, end] = genreColors(genre.slug);
                    const count = genreCounts.get(genre.name) ?? 0;
                    return (
                      <li key={genre.slug}>
                        <Link
                          to={`/genre/${genre.slug}`}
                          className="group relative flex min-h-20 flex-col justify-between overflow-hidden rounded-xl p-3.5 text-white shadow-1 transition-transform active:scale-[0.98]"
                          style={{ backgroundImage: `linear-gradient(140deg, ${start}, ${end})` }}
                        >
                          <span aria-hidden className="absolute -right-4 -top-6 size-16 rounded-full border border-white/15 bg-white/10" />
                          <span className="relative text-[15px] font-bold leading-tight">{t(genre.name)}</span>
                          <span className="relative flex items-center justify-between text-[11px] font-semibold text-white/75">
                            {count > 0 ? t('{count} in charts', { count }) : t('Browse')}
                            <ArrowUpRight size={14} aria-hidden className="opacity-0 transition-opacity group-hover:opacity-100" />
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section aria-labelledby="catalogue-tracks">
              <SectionTitle
                title={t('Trending in the catalogue')}
                sub={t('What listeners are playing right now.')}
                action={<Link to="/charts" className="inline-flex min-h-9 items-center gap-1 rounded-full px-3 text-[13px] font-semibold text-accent-text hover:bg-surface-2">{t('Charts')} <ArrowUpRight size={14} aria-hidden /></Link>}
              />
              <Card className="overflow-hidden">
                {charts.isPending ? (
                  <div className="space-y-3 p-4">
                    {Array.from({ length: 4 }, (_, i) => <div key={i} className="skeleton h-12 rounded-lg" />)}
                  </div>
                ) : topTracks.length === 0 ? (
                  <p className="px-4 py-8 text-center text-sm text-ink-2">{t('The charts are warming up')}</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {topTracks.map((track, index) => (
                      <li key={track.id} className="flex items-center gap-3 px-4 py-2.5">
                        <span className="w-5 shrink-0 text-center text-[13px] font-bold tabular-nums text-ink-2">{index + 1}</span>
                        <Artwork art={track.artwork} seed={track.id} sizes="40px" className="size-10 shrink-0" />
                        <div className="min-w-0 flex-1">
                          <Link to={`/track/${track.id}`} className="block truncate text-[13.5px] font-semibold hover:underline">{track.title}</Link>
                          <p className="truncate text-[12px] text-ink-2">{track.artist.username}</p>
                        </div>
                        <span className="hidden text-[11.5px] tabular-nums text-ink-2 sm:block">{formatCount(track.playback_count)} {t('plays')}</span>
                        <Link to={`/track/${track.id}`} aria-label={t('Open {v0}', { v0: track.title })} className="grid size-9 shrink-0 place-items-center rounded-full text-ink-2 hover:bg-surface-2 hover:text-ink-0">
                          <ArrowUpRight size={16} aria-hidden />
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </section>

            <section>
              <SectionTitle title={t('Catalogue tools')} sub={t('Jump straight to a public surface, or check what it reports.')} />
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {[
                  { to: '/charts', icon: TrendingUp, title: t('Charts'), body: t('The most played songs right now.') },
                  { to: '/genres', icon: Disc3, title: t('All genres'), body: t('Every genre page with its own metadata.') },
                  { to: '/status', icon: Activity, title: t('Status'), body: t('What the API says about itself.') },
                ].map((item) => (
                  <Link key={item.to} to={item.to} className="group flex items-start gap-3 rounded-2xl border border-line bg-surface-1 p-4 transition-colors hover:bg-surface-2">
                    <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-text"><item.icon size={18} aria-hidden /></span>
                    <span className="min-w-0">
                      <span className="flex items-center gap-1 text-[14px] font-semibold">{item.title} <ArrowUpRight size={13} aria-hidden className="text-ink-2 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" /></span>
                      <span className="mt-0.5 block text-[12.5px] leading-snug text-ink-2">{item.body}</span>
                    </span>
                  </Link>
                ))}
              </div>
            </section>
          </>
        )}

        {tab === 'audit' && (
          <section aria-labelledby="admin-audit">
            <SectionTitle title={t('Audit log')} sub={t('Every administrative action, newest first.')} />
            {audit.isError && <ErrorState error={audit.error} onRetry={() => void audit.refetch()} />}
            <Card className="overflow-hidden">
              {audit.isPending ? (
                <div className="space-y-3 p-4">
                  {Array.from({ length: 5 }, (_, i) => <div key={i} className="skeleton h-14 rounded-lg" />)}
                </div>
              ) : audit.data && audit.data.items.length > 0 ? (
                <ul className="divide-y divide-line">
                  {audit.data.items.map((entry) => {
                    const label = actions[entry.action as AdminAction] ?? entry.action;
                    return (
                      <li key={entry.id} className="flex items-start gap-3 px-4 py-3.5">
                        <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-full bg-surface-2 text-ink-1">
                          {entry.action.includes('ban') || entry.action.includes('revoke') ? <ShieldOff size={15} aria-hidden /> : entry.action.includes('promote') ? <ShieldCheck size={15} aria-hidden /> : <Pencil size={15} aria-hidden />}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-[13.5px] font-semibold leading-snug">
                            {t(label)}
                            <span className="font-normal text-ink-2"> · {entry.target_name ?? entry.target_id}</span>
                          </p>
                          <p className="mt-0.5 text-[11.5px] text-ink-2">
                            {entry.actor_name ?? t('Server operator')} · {formatDateTime(entry.at)}
                          </p>
                          {entry.reason && <p className="mt-1 break-words rounded-lg bg-surface-2 px-2.5 py-1.5 text-[12px] text-ink-1">{entry.reason}</p>}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <div className="grid place-items-center gap-2 px-4 py-12 text-center">
                  <ShieldCheck size={28} className="text-ink-2" aria-hidden />
                  <p className="text-[14px] font-semibold">{t('No administrative actions yet')}</p>
                  <p className="max-w-xs text-[12.5px] text-ink-2">{t('Account changes you make will appear here.')}</p>
                </div>
              )}
            </Card>
          </section>
        )}
      </div>
    </div>
  );
}
