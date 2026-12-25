"""Shared utility helpers."""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Sequence
from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import TypeVar

from fastapi import HTTPException, status

from .schemas import PaginationMeta

SEASON_REGEX = re.compile(r"(?P<start>[0-9]{4})-(?P<end>[0-9]{2})")

T = TypeVar("T")

# Letters that Unicode decomposition leaves alone, unlike accented ones.
_PLAIN_LETTERS = str.maketrans({"đ": "d", "ø": "o", "ł": "l", "ı": "i"})
_PUNCTUATION = str.maketrans({"-": " ", **dict.fromkeys(".'’,?!")})


def fold_name(value: str) -> str:
    """Lowercase a name and drop its accents, so "Jokic" finds "Jokić"."""
    # PostgreSQL text cannot hold a NUL character.
    decomposed = unicodedata.normalize("NFKD", value.replace("\0", "")).lower()
    plain = "".join(char for char in decomposed if not unicodedata.combining(char))
    return plain.translate(_PLAIN_LETTERS).strip()


def search_words(value: str) -> str:
    """Fold a name and its punctuation: "oneal" finds O'Neal, "cj" C.J., "alexander" a hyphen."""
    return " ".join(fold_name(value).translate(_PUNCTUATION).split())


def round_half_up(value: float, digits: int) -> float:
    """Round as the NBA prints a number: 23.15 is 23.2, which round() makes 23.1."""
    # repr() gives the short decimal a float stands for, without its binary error.
    return float(Decimal(repr(float(value))).quantize(Decimal(1).scaleb(-digits), ROUND_HALF_UP))


def like_literal(value: str) -> str:
    """Escape the wildcards of SQL LIKE."""
    return re.sub(r"([\\%_])", r"\\\1", value)


def validate_season(season: str) -> str:
    match = SEASON_REGEX.fullmatch(season or "")
    if not match:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={
                "code": "INVALID_SEASON",
                "message": "Season must be formatted as YYYY-YY.",
                "retryable": False,
            },
        )
    start_year = int(match.group("start"))
    end_suffix = int(match.group("end"))
    expected_end = (start_year + 1) % 100
    if expected_end != end_suffix:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={
                "code": "INVALID_SEASON",
                "message": "Season end year must match start+1 (e.g. 2024-25).",
                "retryable": False,
            },
        )
    return season


def parse_date(value: str | None, field: str) -> date | None:
    if not value:
        return None
    try:
        parsed = datetime.strptime(value, "%Y-%m-%d").date()
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={
                "code": "INVALID_DATE",
                "message": f"{field} must use YYYY-MM-DD.",
                "retryable": False,
            },
        ) from exc
    return parsed


def validate_date_range(date_from: date | None, date_to: date | None) -> None:
    if date_from and date_to and date_from > date_to:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={
                "code": "INVALID_RANGE",
                "message": "date_from must be on/before date_to.",
                "retryable": False,
            },
        )


def pagination_meta(total: int, page: int, page_size: int) -> PaginationMeta:
    return PaginationMeta(
        total=total,
        page=page,
        page_size=page_size,
        next=page + 1 if page * page_size < total else None,
        prev=page - 1 if page > 1 else None,
    )


def paginate(items: Sequence[T], page: int, page_size: int) -> tuple[list[T], PaginationMeta]:
    start = (page - 1) * page_size
    return list(items[start : start + page_size]), pagination_meta(len(items), page, page_size)
