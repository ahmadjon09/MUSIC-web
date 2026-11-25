"""Social routes: follow users/artists and search users."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query

from ..core.errors import InvalidRequest
from .deps import ServicesDep, UserDep, require_origin_header, _need

router = APIRouter(dependencies=[Depends(require_origin_header)])


def _social(services: ServicesDep):
    return _need(services.social, "social")


@router.get("/users/search")
async def search_users(
    services: ServicesDep,
    q: str = Query("", min_length=0, max_length=80),
    limit: int = Query(20, ge=1, le=50),
    viewer: str | None = Query(None),
) -> dict[str, Any]:
    social = _social(services)
    # viewer is optional; if auth token is passed, deps can be extended later.
    return {"items": await social.search_users(q, viewer_id=viewer, limit=limit)}


@router.post("/users/{user_id}/follow")
async def follow_user(user_id: str, services: ServicesDep, user: UserDep) -> dict[str, Any]:
    social = _social(services)
    try:
        result = await social.follow(user.id, "user", user_id)
    except ValueError as exc:
        raise InvalidRequest(str(exc)) from exc
    return {"ok": True, **result}


@router.delete("/users/{user_id}/follow")
async def unfollow_user(user_id: str, services: ServicesDep, user: UserDep) -> dict[str, Any]:
    social = _social(services)
    result = await social.unfollow(user.id, "user", user_id)
    return {"ok": True, **result}


@router.get("/users/{user_id}/followers")
async def followers(user_id: str, services: ServicesDep, limit: int = Query(50, ge=1, le=100)) -> dict[str, Any]:
    social = _social(services)
    return {"items": await social.list_followers(user_id, limit=limit)}


@router.get("/users/{user_id}/following")
async def following(user_id: str, services: ServicesDep, limit: int = Query(50, ge=1, le=100)) -> dict[str, Any]:
    social = _social(services)
    return {"items": await social.list_following(user_id, limit=limit)}


@router.get("/users/{user_id}/follow-state")
async def follow_state(user_id: str, services: ServicesDep, user: UserDep) -> dict[str, Any]:
    social = _social(services)
    return {
        "is_following": await social.is_following(user.id, "user", user_id),
        **(await social.counts("user", user_id)),
    }


@router.post("/artists/{artist_id}/follow")
async def follow_artist(artist_id: str, services: ServicesDep, user: UserDep) -> dict[str, Any]:
    social = _social(services)
    try:
        result = await social.follow(user.id, "artist", artist_id)
    except ValueError as exc:
        raise InvalidRequest(str(exc)) from exc
    return {"ok": True, **result}


@router.delete("/artists/{artist_id}/follow")
async def unfollow_artist(artist_id: str, services: ServicesDep, user: UserDep) -> dict[str, Any]:
    social = _social(services)
    result = await social.unfollow(user.id, "artist", artist_id)
    return {"ok": True, **result}


@router.get("/artists/{artist_id}/follow-state")
async def artist_follow_state(artist_id: str, services: ServicesDep, user: UserDep) -> dict[str, Any]:
    social = _social(services)
    return {
        "is_following": await social.is_following(user.id, "artist", artist_id),
        **(await social.counts("artist", artist_id)),
    }
