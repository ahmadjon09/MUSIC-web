"""Operator API, including a secret-gated one-time first-admin setup."""
import hmac
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel, Field

from ..core.errors import AppError, InvalidRequest, NotFound
from ..services.accounts import normalise_email
from ..services.admin import AdminService, dashboard
from .deps import ClientDep, ServicesDep, UserDep, require_origin_header


async def require_admin(services: ServicesDep, user: UserDep):
    fresh = await services.accounts.fresh(user.id)
    if not fresh or fresh.banned or fresh.role != "admin":
        raise AppError("Administrator access required.", status=403, code="admin_required")
    return fresh


AdminDep = Annotated[object, Depends(require_admin)]
router = APIRouter(dependencies=[Depends(require_origin_header)])


def service(services):
    return AdminService(services.db, services.accounts)


class BootstrapRequest(BaseModel):
    model_config = {"extra": "forbid"}
    token: str = Field(min_length=32, max_length=256)


@router.post("/admin/bootstrap")
async def bootstrap_admin(services: ServicesDep, client: ClientDep, body: BootstrapRequest, response: Response):
    settings = services.settings
    if not settings.admin_bootstrap_email or not 32 <= len(settings.admin_bootstrap_token) <= 256:
        raise NotFound()
    if services.auth_limiter:
        services.auth_limiter.check(f"admin-bootstrap:{client.ip}")
    try:
        email = normalise_email(settings.admin_bootstrap_email)
    except InvalidRequest as exc:
        raise NotFound() from exc
    if not hmac.compare_digest(body.token.encode(), settings.admin_bootstrap_token.encode()):
        raise AppError("The setup key is incorrect.", status=403, code="admin_bootstrap_invalid")
    response.headers["Cache-Control"] = "private, no-store"
    return await service(services).bootstrap(email)


class AccountAction(BaseModel):
    model_config = {"extra": "forbid"}
    action: Literal["ban", "unban", "promote", "demote", "revoke-sessions"]
    reason: str = Field(default="", max_length=300)


class AdminUserUpdate(BaseModel):
    model_config = {"extra": "forbid"}
    email: str | None = Field(default=None, max_length=254)
    display_name: str | None = Field(default=None, max_length=48)
    password: str | None = Field(default=None, max_length=128)
    role: Literal["user", "admin"] | None = None
    banned: bool | None = None
    reason: str = Field(default="", max_length=300)


@router.get("/admin/dashboard")
async def get_dashboard(services: ServicesDep, admin: AdminDep, response: Response):
    response.headers["Cache-Control"] = "private, no-store"
    return await dashboard(services)


@router.get("/admin/users")
async def list_users(services: ServicesDep, admin: AdminDep, response: Response,
                     q: str = Query(default="", max_length=100), offset: int = Query(default=0, ge=0), limit: int = Query(default=30, ge=1, le=100)):
    response.headers["Cache-Control"] = "private, no-store"
    return await service(services).users(q, offset, limit)


@router.patch("/admin/users/{user_id}")
async def update_user(services: ServicesDep, admin: AdminDep, response: Response, user_id: str, body: AdminUserUpdate):
    response.headers["Cache-Control"] = "private, no-store"
    return await service(services).update_user(
        admin.id,
        user_id,
        email=body.email,
        display_name=body.display_name,
        password=body.password,
        role=body.role,
        banned=body.banned,
        reason=body.reason,
    )


@router.post("/admin/users/{user_id}/action")
async def user_action(services: ServicesDep, admin: AdminDep, response: Response, user_id: str, body: AccountAction):
    response.headers["Cache-Control"] = "private, no-store"
    return await service(services).change(admin.id, user_id, body.action, body.reason)


@router.get("/admin/audit")
async def audit_log(services: ServicesDep, admin: AdminDep, response: Response):
    response.headers["Cache-Control"] = "private, no-store"
    return {"items": await service(services).audit()}
