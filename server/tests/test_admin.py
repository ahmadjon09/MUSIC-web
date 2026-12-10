"""Authorization, immediate revocation and measured-only operator data."""
import io
import time

from PIL import Image

from src.services.admin import Sampler


def operator(stack):
    auth = stack.register('operator@example.com')
    stack.services.db.write_sync(lambda c: c.execute(
        "INSERT INTO account_access(user_id,role,updated_at) VALUES (?,'admin',?)", (auth['user']['id'], int(time.time()))
    ))
    return auth


def test_admin_endpoints_require_server_side_authority(stack):
    assert stack.client.get('/api/v1/admin/users', headers=stack.headers).status_code == 401
    ordinary = stack.register('ordinary@example.com')
    assert ordinary['user']['role'] == 'user'
    for path in ('users', 'dashboard', 'audit'):
        result = stack.client.get('/api/v1/admin/' + path, headers=stack.auth(ordinary['token']))
        assert result.status_code == 403
    forged = stack.client.post('/api/v1/auth/register-v2', json={
        'email': 'forged@example.com', 'password': 'correct horse battery', 'display_name': 'Forged', 'terms_accepted': True, 'role': 'admin',
    }, headers=stack.headers)
    assert forged.status_code == 400


def test_initial_admin_bootstrap_requires_the_secret_and_closes_after_use(stack):
    from dataclasses import replace

    stack.services.settings = replace(
        stack.services.settings,
        admin_bootstrap_email="owner@example.com",
        admin_bootstrap_token="setup-key-" + "x" * 48,
    )
    owner = stack.register("owner@example.com")
    endpoint = "/api/v1/admin/bootstrap"
    wrong = stack.client.post(endpoint, headers=stack.headers, json={"token": "wrong-key-" + "x" * 48})
    assert wrong.status_code == 403
    assert stack.client.get("/api/v1/admin/users", headers=stack.auth(owner["token"])).status_code == 403

    result = stack.client.post(
        endpoint, headers=stack.headers, json={"token": "setup-key-" + "x" * 48}
    )
    assert result.status_code == 200 and result.json() == {"ok": True}
    assert stack.client.get("/api/v1/admin/users", headers=stack.auth(owner["token"])).status_code == 200
    closed = stack.client.post(
        endpoint, headers=stack.headers, json={"token": "setup-key-" + "x" * 48}
    )
    assert closed.status_code == 400
    assert stack.services.db.read_sync(
        lambda c: c.execute("SELECT COUNT(*) FROM admin_audit WHERE actor_id='bootstrap'").fetchone()[0]
    ) == 1


def test_initial_admin_bootstrap_is_disabled_without_a_long_secret(stack):
    from dataclasses import replace

    for secret in ("short", "x" * 257):
        stack.services.settings = replace(
            stack.services.settings,
            admin_bootstrap_email="owner@example.com",
            admin_bootstrap_token=secret,
        )
        response = stack.client.post(
            "/api/v1/admin/bootstrap", headers=stack.headers, json={"token": "x" * 32}
        )
        assert response.status_code == 404


def test_ban_revokes_cached_tokens_blocks_login_and_is_audited(stack):
    admin = operator(stack)
    target = stack.register('listener@example.com')
    headers = stack.auth(admin['token'])
    assert stack.client.get('/api/v1/me', headers=stack.auth(target['token'])).status_code == 200
    result = stack.client.post('/api/v1/admin/users/' + target['user']['id'] + '/action', headers=headers, json={'action': 'ban', 'reason': 'Repeated abuse'})
    assert result.status_code == 200
    assert result.headers['cache-control'] == 'private, no-store'
    assert stack.client.get('/api/v1/me', headers=stack.auth(target['token'])).status_code == 401
    login = stack.client.post('/api/v1/auth/login', headers=stack.headers, json={'email': 'listener@example.com', 'password': 'correct horse battery'})
    assert login.status_code == 403 and login.json()['error']['code'] == 'account_banned'
    rows = stack.client.get('/api/v1/admin/audit', headers=headers).json()['items']
    assert rows[0]['action'] == 'ban' and rows[0]['reason'] == 'Repeated abuse'
    stack.client.post('/api/v1/admin/users/' + target['user']['id'] + '/action', headers=headers, json={'action': 'unban'})
    login = stack.client.post('/api/v1/auth/login', headers=stack.headers, json={'email': 'listener@example.com', 'password': 'correct horse battery'})
    assert login.status_code == 200
    assert stack.client.get('/api/v1/me', headers=stack.auth(target['token'])).status_code == 401


def test_admin_cannot_ban_or_demote_self(stack):
    admin = operator(stack)
    for action in ('ban', 'demote', 'revoke-sessions'):
        response = stack.client.post('/api/v1/admin/users/' + admin['user']['id'] + '/action', headers=stack.auth(admin['token']), json={'action': action, 'reason': 'test'})
        assert response.status_code == 400
    assert stack.client.get('/api/v1/me', headers=stack.auth(admin['token'])).json()['user']['role'] == 'admin'


def test_promote_demote_and_revoke_are_enforced_immediately(stack):
    admin = operator(stack)
    target = stack.register('second@example.com')
    url = '/api/v1/admin/users/' + target['user']['id'] + '/action'
    stack.client.post(url, headers=stack.auth(admin['token']), json={'action': 'promote'})
    assert stack.client.get('/api/v1/admin/users', headers=stack.auth(target['token'])).status_code == 200
    stack.client.post(url, headers=stack.auth(admin['token']), json={'action': 'demote'})
    assert stack.client.get('/api/v1/admin/users', headers=stack.auth(target['token'])).status_code == 401
    login = stack.client.post('/api/v1/auth/login', headers=stack.headers, json={'email': 'second@example.com', 'password': 'correct horse battery'}).json()
    assert stack.client.get('/api/v1/admin/users', headers=stack.auth(login['token'])).status_code == 403


def test_users_search_pagination_and_limits(stack):
    admin = operator(stack)
    stack.register('reader@example.com')
    headers = stack.auth(admin['token'])
    response = stack.client.get('/api/v1/admin/users?q=reader&limit=1', headers=headers)
    assert response.json()['total'] == 1
    assert response.json()['items'][0]['email'] == 'reader@example.com'
    assert response.json()['items'][0]['avatar_url'].startswith('/api/v1/avatar/')
    assert response.json()['items'][0]['has_photo'] is False
    assert stack.client.get('/api/v1/admin/users?limit=1000', headers=headers).status_code == 400
    assert stack.client.get('/api/v1/admin/users?q=%25', headers=headers).json()['total'] == 0


async def test_operator_dashboard_never_invents_samples(stack):
    admin = operator(stack)
    headers = stack.auth(admin['token'])
    empty = stack.client.get('/api/v1/admin/dashboard', headers=headers)
    assert empty.status_code == 200 and empty.json()['samples'] == []
    sampler = Sampler(stack.services)
    await sampler.sample()
    data = stack.client.get('/api/v1/admin/dashboard', headers=headers).json()
    assert len(data['samples']) == 1
    assert data['samples'][0]['cpu_percent'] is None
    assert data['samples'][0]['rss_mb'] > 0
    assert data['users'] == 1
    assert empty.headers['cache-control'] == 'private, no-store'


def test_new_default_cover_and_og_use_generated_assets(stack):
    from src.services.artwork import generated_cover
    art = generated_cover()
    assert art.content_type == 'image/jpeg' and not art.real
    with Image.open(io.BytesIO(art.body)) as image:
        assert image.size == (600, 600)
    response = stack.client.get('/api/v1/og.png')
    assert response.status_code == 200
    with Image.open(io.BytesIO(response.content)) as image:
        assert image.size == (1200, 630)

    from src.api.routes_seo import render_card
    card = render_card(
        'A very long track title that needs clean wrapping across multiple lines without ugly clipping',
        'Gulsanam Mamazoitova',
        art.body,
        badge='TRACK · 03:54 · UZBEK POP',
        subtitle='12.4K plays',
    )
    with Image.open(io.BytesIO(card)) as image:
        assert image.size == (1200, 630)

    sitemap_resp = stack.client.get('/api/v1/sitemap.xml')
    assert sitemap_resp.status_code == 200
    assert sitemap_resp.headers['content-type'].startswith('application/xml')
    assert '<urlset' in sitemap_resp.text
    assert 'https://kyum.uz/genre/uzbek' in sitemap_resp.text
    assert 'https://kyum.uz/privacy' in sitemap_resp.text
    assert '/legal/privacy' not in sitemap_resp.text

    legacy_sitemap = stack.client.get('/api/v1/sitemap.xml?site=https://auralis.vebox.uz')
    assert legacy_sitemap.status_code == 200
    assert 'https://auralis.vebox.uz/genre/uzbek' in legacy_sitemap.text

    page_og = stack.client.get('/api/v1/og.png?kind=page&id=charts')
    assert page_og.status_code == 200
    genre_og = stack.client.get('/api/v1/og.png?kind=genre&id=uzbek')
    assert genre_og.status_code == 200


async def test_operator_command_promotes_only_an_existing_account(tmp_path, monkeypatch):
    from src import manage_admin
    from src.core.config import Settings
    from src.core.db import Database
    from src.services.accounts import AccountService
    cfg = Settings(session_secret='test', environment='test', db_path=str(tmp_path / 'operator.db'))
    db = Database(cfg.database_path)
    accounts = AccountService(db, cfg)
    user, _, _ = await accounts.register('trusted@example.com', 'correct horse battery')
    monkeypatch.setattr(manage_admin, 'get_settings', lambda: cfg)
    monkeypatch.setattr('sys.argv', ['manage_admin', 'trusted@example.com'])
    manage_admin.main()
    assert (await accounts.fresh(user.id)).role == 'admin'
    assert db.read_sync(lambda c: c.execute('SELECT COUNT(*) FROM admin_audit').fetchone()[0]) == 1
    db.close()


async def test_auto_admin_creates_only_when_none_exists_and_allows_login(stack):
    from src.services.admin import AdminService

    admin_svc = AdminService(stack.services.db, stack.services.accounts)
    created = await admin_svc.ensure_initial_admin()
    assert created is not None
    assert created['created'] is True
    assert created['email'] == 'admin@auralis.vebox.uz'
    assert created['password']

    login = stack.client.post(
        '/api/v1/auth/login',
        headers=stack.headers,
        json={'email': created['email'], 'password': created['password']},
    )
    assert login.status_code == 200
    assert login.json()['user']['role'] == 'admin'

    # Second run does nothing once an active admin exists
    assert await admin_svc.ensure_initial_admin() is None


def test_admin_can_full_edit_user_including_password_email_name_and_role(stack):
    admin = operator(stack)
    target = stack.register('member@example.com')
    other = stack.register('taken@example.com')
    headers = stack.auth(admin['token'])

    # Non-admin forbidden
    assert stack.client.patch(
        f"/api/v1/admin/users/{target['user']['id']}",
        headers=stack.auth(other['token']),
        json={'display_name': 'Hacked'},
    ).status_code == 403

    # Duplicate email rejected
    dup = stack.client.patch(
        f"/api/v1/admin/users/{target['user']['id']}",
        headers=headers,
        json={'email': 'taken@example.com'},
    )
    assert dup.status_code == 409

    # Full edit: email, display_name, password, role
    updated = stack.client.patch(
        f"/api/v1/admin/users/{target['user']['id']}",
        headers=headers,
        json={
            'email': 'updated-member@example.com',
            'display_name': 'Updated Member',
            'password': 'brand-new-strong-password',
            'role': 'admin',
            'banned': False,
            'reason': 'Verified operator edit',
        },
    )
    assert updated.status_code == 200
    body = updated.json()
    assert body['ok'] is True
    assert body['user']['email'] == 'updated-member@example.com'
    assert body['user']['display_name'] == 'Updated Member'
    assert body['user']['role'] == 'admin'

    # Old token was revoked and old password no longer works
    assert stack.client.get('/api/v1/me', headers=stack.auth(target['token'])).status_code == 401
    assert stack.client.post(
        '/api/v1/auth/login',
        headers=stack.headers,
        json={'email': 'updated-member@example.com', 'password': 'correct horse battery'},
    ).status_code == 401
    new_login = stack.client.post(
        '/api/v1/auth/login',
        headers=stack.headers,
        json={'email': 'updated-member@example.com', 'password': 'brand-new-strong-password'},
    )
    assert new_login.status_code == 200
    assert new_login.json()['user']['role'] == 'admin'

    # Admin can update their own display_name/password, but cannot self-demote or self-ban
    assert stack.client.patch(
        f"/api/v1/admin/users/{admin['user']['id']}",
        headers=headers,
        json={'role': 'user'},
    ).status_code == 400
    assert stack.client.patch(
        f"/api/v1/admin/users/{admin['user']['id']}",
        headers=headers,
        json={'banned': True, 'reason': 'self'},
    ).status_code == 400
    self_edit = stack.client.patch(
        f"/api/v1/admin/users/{admin['user']['id']}",
        headers=headers,
        json={'display_name': 'Root Operator', 'password': 'new-operator-password-123'},
    )
    assert self_edit.status_code == 200
    assert self_edit.json()['user']['display_name'] == 'Root Operator'

    audit_items = stack.client.get('/api/v1/admin/audit', headers=headers).json()['items']
    assert audit_items[0]['action'] == 'edit'

