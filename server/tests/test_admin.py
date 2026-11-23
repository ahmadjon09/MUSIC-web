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


async def test_operator_command_promotes_only_an_existing_account(tmp_path, monkeypatch):
    from src import manage_admin
    from src.core.config import Settings
    from src.core.db import Database
    from src.services.accounts import AccountService
    cfg = Settings(session_secret='test', db_path=str(tmp_path / 'operator.db'))
    db = Database(cfg.database_path)
    accounts = AccountService(db, cfg)
    user, _, _ = await accounts.register('trusted@example.com', 'correct horse battery')
    monkeypatch.setattr(manage_admin, 'get_settings', lambda: cfg)
    monkeypatch.setattr('sys.argv', ['manage_admin', 'trusted@example.com'])
    manage_admin.main()
    assert (await accounts.fresh(user.id)).role == 'admin'
    assert db.read_sync(lambda c: c.execute('SELECT COUNT(*) FROM admin_audit').fetchone()[0]) == 1
    assert db.read_sync(lambda c: c.execute("SELECT COUNT(*) FROM mirror_outbox WHERE kind='documents'").fetchone()[0]) == 1
    db.close()
