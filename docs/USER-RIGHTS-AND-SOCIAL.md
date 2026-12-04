# User Rights, Privacy, and Social Features

This document describes what users can do in Auralis, what data is stored, and how social/messaging features behave.

## Account rights

- **Create account**: users can register with email/password and sign in immediately.
- **Profile**: users can set display name and avatar/profile photo.
- **Library control**: users can like tracks, keep history, sync local library to their account, and delete their account.
- **Account deletion**: deleting an account removes account-owned data from the active system (tokens/sessions/profile/library records) subject to normal backup/retention behavior.
- **Data portability/export intent**: account and library data live in PostgreSQL, so it can be exported on request in managed deployments.

## Storage (PostgreSQL)

- All account, library, social and uptime data lives in one PostgreSQL database, named by `DATABASE_URL`.
- The schema is numbered SQL files in `server/migrations/`, applied in order and recorded in `schema_migrations`, so the database can be rebuilt from nothing and inspected with ordinary SQL.
- Status and uptime probe history is kept alongside the rest: raw samples for 48 hours and daily rollups for 90 days.
- Because the data is in a database rather than on the Space's disk, a rebuilt or restarted instance does not lose it.

## Social/follow

- Users can follow/unfollow **internal users**.
- Users can follow/unfollow **artists** (including artist IDs from the discovery catalogue).
- Followers/following counts and lists are exposed through API endpoints.
- User search endpoint supports finding users by display name/email (for authenticated product flows; apply rate limits and abuse protections in production).

## Messaging

- Direct 1:1 conversations between users.
- Supported message types: text, shared track, image, audio/voice message.
- **Media retention**: image/audio media is stored with a 2-day TTL (`expires_at`) and removed by housekeeping cleanup. Expired media becomes unavailable.
- Users should only share content they have rights to share. Do not upload illegal, abusive, or infringing content.

## Privacy and safety

- Passwords are hashed with scrypt (RFC 7914) and a per-user salt; auth tokens are stored as hashes.
- Every cover and profile photo is uploaded to imgbb.com and served from that host's CDN; the API key stays on the server and never reaches the browser.
- Media files are served only to conversation participants through authenticated API routes.
- Rate limiting and origin checks apply to API routes.
- Operators should configure HTTPS, secure secrets, backups, and monitoring before production use.

## Recommended operator checks

- Verify `DATABASE_URL` is set in deployment and that the database accepts connections.
- Check `/api/v1/healthz` and `/api/v1/internal/storage` for the applied migrations.
- Ensure a persistent `DATA_DIR` is mounted for the audio cache.
- Run periodic database backups and verify the restore procedure.
- Review the logs for database and image-host errors.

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
