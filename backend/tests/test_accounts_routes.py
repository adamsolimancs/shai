"""Accounts through the API against real PostgreSQL: sign in, read back, edit, conflicts."""

from __future__ import annotations

from uuid import uuid4

import pytest

ACCOUNTS = "user-accounts"


def _person(**changes):
    unique = uuid4().hex[:10]
    return {
        "auth_user_id": f"google-{unique}",
        "email": f"{unique}@example.com",
        "email_verified": True,
        "name": "Test Fan",
        "username": f"fan{unique}",
        **changes,
    }


async def _sync(api, person, expect=200):
    return await api.request("POST", f"{ACCOUNTS}/sync", expect, json=person)


@pytest.mark.asyncio
async def test_a_signed_in_person_can_be_found_by_id_and_username(api):
    person = _person()
    saved = (await _sync(api, person))["data"]
    expected = {key: person[key] for key in ("auth_user_id", "email", "name", "username")}
    assert saved == expected
    by_id = await api.get(f"{ACCOUNTS}/by-auth-user/{person['auth_user_id']}")
    by_name = await api.get(f"{ACCOUNTS}/lookup", username=person["username"].upper())
    assert by_id["data"] == by_name["data"] == expected


@pytest.mark.asyncio
async def test_a_saved_profile_survives_the_next_sign_in(api):
    person = _person()
    await _sync(api, person)
    path = f"{ACCOUNTS}/by-auth-user/{person['auth_user_id']}"
    chosen = f"new{uuid4().hex[:8]}"
    edited = await api.request("PATCH", path, json={"name": "Chosen Name", "username": chosen})
    assert (edited["data"]["name"], edited["data"]["username"]) == ("Chosen Name", chosen)
    # Google sends its own name on every sign-in.
    await _sync(api, {**person, "name": "Google Name", "username": None})
    assert (await api.get(path))["data"] == edited["data"]


@pytest.mark.asyncio
async def test_a_taken_username_is_a_conflict_and_changes_nothing(api):
    first, second = _person(), _person()
    await _sync(api, first)
    await _sync(api, second)
    path = f"{ACCOUNTS}/by-auth-user/{second['auth_user_id']}"
    body = await api.request(
        "PATCH", path, 409, json={"name": "Other", "username": first["username"]}
    )
    assert body["error"]["code"] == "CONFLICT"
    account = (await api.get(path))["data"]
    assert (account["name"], account["username"]) == (second["name"], second["username"])
    body = await _sync(api, _person(username=first["username"]), 409)
    assert body["error"]["code"] == "CONFLICT"


@pytest.mark.asyncio
async def test_one_email_cannot_open_a_second_account(api):
    first = _person()
    await _sync(api, first)
    await _sync(api, _person(email=first["email"].upper()), 409)


@pytest.mark.asyncio
async def test_unknown_people_and_incomplete_requests_are_refused(api):
    for method, path, body in (
        ("GET", f"{ACCOUNTS}/by-auth-user/nobody", None),
        ("PATCH", f"{ACCOUNTS}/by-auth-user/nobody", {"name": "A", "username": "nobody1"}),
        ("GET", f"{ACCOUNTS}/lookup?username=nobody-has-this", None),
    ):
        answer = await api.request(method, path, 404, json=body)
        assert answer["error"]["code"] == "NOT_FOUND"
    blank = await _sync(api, _person(email="  "), 400)
    assert blank["error"]["code"] == "INVALID_REQUEST"


@pytest.mark.asyncio
@pytest.mark.parametrize("dev_api", ["no database"], indirect=True)
async def test_accounts_need_a_database(dev_api):
    for method, path, body in (
        ("GET", f"{ACCOUNTS}/by-auth-user/a", None),
        ("GET", f"{ACCOUNTS}/lookup?username=a", None),
        ("PATCH", f"{ACCOUNTS}/by-auth-user/a", {"name": "A"}),
        ("POST", f"{ACCOUNTS}/sync", _person()),
    ):
        answer = await dev_api.request(method, path, 503, json=body)
        assert answer["error"]["code"] == "DB_UNAVAILABLE"
        assert answer["error"]["retryable"] is True
