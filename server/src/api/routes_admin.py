"""Authenticated operator API. Never public or edge cached."""
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel, Field

from ..core.errors import AppError
from ..services.admin import AdminService, dashboard
from .deps import ServicesDep, UserDep, require_origin_header


async def require_admin(services: ServicesDep, user: UserDep):
    fresh = await services.accounts.fresh(user.id)
    if not fresh or fresh.banned or fresh.role != "admin":
        raise AppError("Administrator access required.", status=403, code="admin_required")
    return fresh


AdminDep = Annotated[object, Depends(require_admin)]
router = APIRouter(dependencies=[Depends(require_origin_header)])


def service(services):
    return AdminService(services.db, services.accounts, services.mirror)


class AccountAction(BaseModel):
    model_config = {"extra": "forbid"}
    action: Literal["ban", "unban", "promote", "demote", "revoke-sessions"]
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


@router.post("/admin/users/{user_id}/action")
async def user_action(services: ServicesDep, admin: AdminDep, response: Response, user_id: str, body: AccountAction):
    response.headers["Cache-Control"] = "private, no-store"
    return await service(services).change(admin.id, user_id, body.action, body.reason)


@router.get("/admin/audit")
async def audit_log(services: ServicesDep, admin: AdminDep, response: Response):
    response.headers["Cache-Control"] = "private, no-store"
    return {"items": await service(services).audit()}
