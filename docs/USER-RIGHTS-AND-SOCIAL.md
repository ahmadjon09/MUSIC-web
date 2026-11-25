# User Rights, Privacy, and Social Features

This document describes what users can do in Auralis, what data is stored, and how social/messaging features behave.

## Account rights

- **Create account**: users can register with email/password and sign in immediately.
- **Profile**: users can set display name and avatar/profile photo.
- **Library control**: users can like tracks, keep history, sync local library to their account, and delete their account.
- **Account deletion**: deleting an account removes account-owned data from the active system (tokens/sessions/profile/library records) subject to normal backup/retention behavior.
- **Data portability/export intent**: account/library data is designed to be mirrored to durable storage (D1) when configured; operators should provide export on request in managed deployments.

## Durable sync (D1)

- When D1 is configured (`D1_ACCOUNT_ID`, `D1_DATABASE_ID`, `D1_API_TOKEN`), account/library data is queued and mirrored to D1.
- On boot, the service attempts to restore from D1 before serving, so rebuilt instances recover account data.
- Status/uptime probe history is intentionally local and is not mirrored to D1; it is reseeded as a realistic 89-day placeholder on boot and replaced by real probe samples.

## Social/follow

- Users can follow/unfollow **internal users**.
- Users can follow/unfollow **artists** (including discovery/SoundCloud-sourced artist IDs used by the app).
- Followers/following counts and lists are exposed through API endpoints.
- User search endpoint supports finding users by display name/email (for authenticated product flows; apply rate limits and abuse protections in production).

## Messaging

- Direct 1:1 conversations between users.
- Supported message types: text, shared track, image, audio/voice message.
- **Media retention**: image/audio media is stored with a 2-day TTL (`expires_at`) and removed by housekeeping cleanup. Expired media becomes unavailable.
- Users should only share content they have rights to share. Do not upload illegal, abusive, or infringing content.

## Privacy and safety

- Passwords are hashed (scrypt) with per-user salt; auth tokens are stored as hashes.
- Media files are served only to conversation participants through authenticated API routes.
- Rate limiting and origin checks apply to API routes.
- Operators should configure HTTPS, secure secrets, backups, and monitoring before production use.

## Recommended operator checks

- Verify D1 env vars are set in deployment.
- Check `/api/v1/healthz` and admin/diagnostics for mirror status.
- Ensure persistent `DATA_DIR` is mounted.
- Run periodic DB backups and verify restore procedures.
- Review logs for mirror flush/restore errors.

## API endpoints (current foundation)

- `GET /api/v1/users/search?q=...`
- `POST/DELETE /api/v1/users/{id}/follow`
- `GET /api/v1/users/{id}/follow-state`
- `POST/DELETE /api/v1/artists/{id}/follow`
- `GET /api/v1/artists/{id}/follow-state`
- `GET /api/v1/dm/conversations`
- `POST /api/v1/dm/conversations/with/{user_id}`
- `GET/POST /api/v1/dm/conversations/{id}/messages`
- `POST /api/v1/dm/conversations/{id}/media` (image/audio, 2-day TTL)
- `GET /api/v1/dm/media/{message_id}`
