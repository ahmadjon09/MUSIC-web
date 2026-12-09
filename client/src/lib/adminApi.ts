import { apiGet, apiPatch, apiPost } from './api';

export interface AdminSample {
  at: number;
  cpu_percent: number | null;
  rss_mb: number | null;
  disk_used_percent: number | null;
  requests_per_second: number | null;
  errors_per_second: number | null;
  latency_ms: number | null;
}
export interface AdminDashboard {
  generated_at: number;
  uptime_seconds: number;
  cpu_cores: number | null;
  users: number;
  banned: number;
  sessions: number;
  plays: number;
  feeds: number;
  streamer: { state: string; uptime_seconds: number; stream_requests: number; cache_hits: number; cache_misses: number; cached_tracks: number; cached_bytes: number; cache_max_bytes: number };
  samples: AdminSample[];
  restarts: number[];
  components: { id: string; name: string; state: string; uptime_90d: number | null; latency_p50_ms: number | null; latency_p95_ms: number | null; latency_24h: [number, number | null][] }[];
  incidents: { id: number; title: string; started_at: number; resolved_at: number | null; component: string }[];
}
export interface AdminUser {
  id: string;
  email: string;
  display_name: string;
  avatar_url?: string;
  has_photo?: boolean;
  role: 'admin' | 'user';
  banned: number;
  reason: string;
  created_at: number;
  last_login_at: number | null;
  sessions: number;
}
export type AdminAction = 'ban' | 'unban' | 'promote' | 'demote' | 'revoke-sessions' | 'edit';
export interface AdminUserUpdate {
  email?: string;
  display_name?: string;
  password?: string;
  role?: 'admin' | 'user';
  banned?: boolean;
  reason?: string;
}
export interface AuditEntry { id: number; action: string; at: number; reason: string; actor_name: string | null; target_name: string | null; actor_id: string; target_id: string }
export const adminApi = {
  dashboard: () => apiGet<AdminDashboard>('/api/v1/admin/dashboard'),
  users: (q: string, offset: number) => apiGet<{ items: AdminUser[]; total: number }>(`/api/v1/admin/users?q=${encodeURIComponent(q)}&offset=${offset}&limit=20`),
  audit: () => apiGet<{ items: AuditEntry[] }>('/api/v1/admin/audit'),
  action: (id: string, action: AdminAction, reason: string) => apiPost<{ ok: boolean }>(`/api/v1/admin/users/${encodeURIComponent(id)}/action`, { action, reason }),
  updateUser: (id: string, data: AdminUserUpdate) => apiPatch<{ ok: boolean; user: AdminUser }>(`/api/v1/admin/users/${encodeURIComponent(id)}`, data),
};
