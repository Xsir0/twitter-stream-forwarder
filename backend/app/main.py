from __future__ import annotations

import csv
import io
import json
from datetime import datetime, timezone, timedelta
from pathlib import Path
from typing import Any

import requests
from fastapi import Depends, FastAPI, HTTPException, Query, Response, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import and_, func, inspect, or_, text
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from . import models, schemas
from .database import Base, engine, get_db
from .logging_setup import get_logger

# Ensure database tables are created on startup.
Base.metadata.create_all(bind=engine)


def _ensure_translated_text_column() -> None:
    inspector = inspect(engine)
    columns = {column["name"] for column in inspector.get_columns("tweets")}
    if "translated_text" in columns:
        return
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE tweets ADD COLUMN translated_text TEXT"))


_ensure_translated_text_column()

app = FastAPI(title="Twitter Batch Receiver", version="0.1.0")

BACKEND_ROOT = Path(__file__).resolve().parent.parent
STATIC_ROOT = BACKEND_ROOT / "static"
app.mount("/static", StaticFiles(directory=STATIC_ROOT), name="static")

logger = get_logger()


def _ensure_tweet_id_unique_index() -> None:
    inspector = inspect(engine)
    if not any(
        idx.get("name") == "uq_tweets_tweet_id" and idx.get("unique")
        for idx in inspector.get_indexes("tweets")
    ):
        with engine.begin() as connection:
            duplicate_id = connection.execute(
                text(
                    "SELECT tweet_id FROM tweets GROUP BY tweet_id HAVING COUNT(*) > 1 LIMIT 1"
                )
            ).fetchone()
        if duplicate_id is not None:
            logger.warning(
                "skip creating unique index for tweets.tweet_id because duplicate data exists: %s",
                duplicate_id[0],
            )
            return

        with engine.begin() as connection:
            connection.execute(
                text("CREATE UNIQUE INDEX IF NOT EXISTS uq_tweets_tweet_id ON tweets (tweet_id)")
            )


def _normalize_tweet_id(raw_id: Any) -> str | None:
    if raw_id is None:
        return None
    value = str(raw_id).strip()
    return value or None


_ensure_tweet_id_unique_index()

DEFAULT_TRANSLATION_SUPPLIER = "siliconflow"
DEFAULT_TRANSLATION_BASE_URL = "https://api.siliconflow.cn/v1/chat/completions"

UTC_TZ = timezone.utc
EAST8_TZ = timezone(timedelta(hours=8))


def now_east8() -> datetime:
    return datetime.now(EAST8_TZ)


def _to_east8(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    aware = dt if dt.tzinfo is not None else dt.replace(tzinfo=UTC_TZ)
    return aware.astimezone(EAST8_TZ)


def serialize_east8(dt: datetime | None) -> str | None:
    aware = _to_east8(dt)
    if aware is None:
        return None
    return aware.strftime("%Y/%m/%d %H:%M:%S")


def serialize_east8_iso(dt: datetime | None) -> str | None:
    aware = _to_east8(dt)
    if aware is None:
        return None
    return aware.isoformat(timespec="seconds")


app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _serialize_media(raw: str | None) -> list[dict[str, Any]] | None:
    if not raw:
        return None
    try:
        data = json.loads(raw)
        if isinstance(data, list):
            return data
    except json.JSONDecodeError:
        pass
    return None


def _serialize_optional_json(raw: str | None) -> Any:
    if raw is None:
        return None
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return None


def _structured_completeness_score(value: Any, depth: int = 0) -> float:
    """Estimate how much usable information a nested payload contains."""
    if value is None or depth > 6:
        return 0
    if isinstance(value, str):
        if not value.strip():
            return 0
        return 0.5 if value.startswith("blob:") else 1 + min(len(value), 200) / 200
    if isinstance(value, (int, float, bool)):
        return 1
    if isinstance(value, list):
        return len(value) * 4 + sum(
            _structured_completeness_score(item, depth + 1) for item in value
        )
    if isinstance(value, dict):
        score = 0.0
        for key, item in value.items():
            if item is None:
                continue
            score += 1
            if key.lower() in {"poster", "playbackurl"}:
                score += 2
            score += _structured_completeness_score(item, depth + 1)
        return score
    return 0


def _choose_longer_text(current: str | None, incoming: str | None) -> str | None:
    current_text = current or ""
    incoming_text = incoming or ""
    return incoming if len(incoming_text) > len(current_text) else current or incoming


def _update_existing_tweet(
    existing: models.Tweet, tweet: schemas.TweetPayload
) -> bool:
    """Merge only missing or demonstrably richer fields into an existing tweet."""
    changed = False

    def fill_missing(attribute: str, incoming: Any) -> None:
        nonlocal changed
        if incoming is None or incoming == "":
            return
        if getattr(existing, attribute) in {None, ""}:
            setattr(existing, attribute, incoming)
            changed = True

    fill_missing("permalink", tweet.permalink)
    fill_missing("captured_at", tweet.captured_at)
    fill_missing("created_at", tweet.created_at)
    fill_missing("language", tweet.language)

    author = tweet.author
    if author:
        fill_missing("author_display_name", author.display_name)
        fill_missing("author_username", author.username)
        fill_missing("author_profile_url", author.profile_url)
        fill_missing("author_avatar_url", author.avatar_url)

    content = tweet.content
    if content:
        richer_text = _choose_longer_text(existing.content_text, content.text)
        if richer_text != existing.content_text:
            existing.content_text = richer_text
            changed = True
        richer_html = _choose_longer_text(existing.content_html, content.html)
        if richer_html != existing.content_html:
            existing.content_html = richer_html
            changed = True

    metrics = tweet.metrics
    if metrics:
        for attribute in ("replies", "retweets", "quotes", "likes", "views"):
            incoming_value = getattr(metrics, attribute)
            current_value = getattr(existing, attribute)
            if incoming_value is not None and (
                current_value is None or incoming_value > current_value
            ):
                setattr(existing, attribute, incoming_value)
                changed = True

    incoming_media = (
        [item.model_dump(exclude_none=True, by_alias=True) for item in tweet.media]
        if tweet.media
        else None
    )
    current_media = _serialize_media(existing.media)
    if _structured_completeness_score(incoming_media) > _structured_completeness_score(
        current_media
    ):
        existing.media = json.dumps(incoming_media)
        changed = True

    incoming_quote = tweet.quoted_tweet
    current_quote = _serialize_optional_json(existing.quoted_tweet)
    if _structured_completeness_score(incoming_quote) > _structured_completeness_score(
        current_quote
    ):
        existing.quoted_tweet = json.dumps(incoming_quote)
        changed = True

    context = tweet.context
    if context:
        fill_missing("tab_id", context.tab_id)
        fill_missing("page_url", context.page_url)

    return changed


def _normalize_optional_string(value: str | None) -> str | None:
    if value is None:
        return None
    trimmed = value.strip()
    return trimmed or None


def _normalize_page_filter(value: str | None) -> str | None:
    normalized = _normalize_optional_string(value)
    if normalized in {"home", "bookmarks"}:
        return normalized
    return None


def _build_tweet_filter_conditions(
    *,
    username: str | None = None,
    text: str | None = None,
    tweet_id: str | None = None,
    language: str | None = None,
    page: str | None = None,
    has_translation: bool | None = None,
    has_media: bool | None = None,
    captured_after: datetime | None = None,
    captured_before: datetime | None = None,
) -> list[Any]:
    filters: list[Any] = []

    normalized_username = _normalize_optional_string(username)
    if normalized_username:
        filters.append(models.Tweet.author_username.ilike(f"%{normalized_username}%"))

    normalized_text = _normalize_optional_string(text)
    if normalized_text:
        filters.append(models.Tweet.content_text.ilike(f"%{normalized_text}%"))

    normalized_tweet_id = _normalize_optional_string(tweet_id)
    if normalized_tweet_id:
        filters.append(models.Tweet.tweet_id == normalized_tweet_id)

    normalized_language = _normalize_optional_string(language)
    if normalized_language:
        filters.append(models.Tweet.language == normalized_language)

    normalized_page = _normalize_page_filter(page)
    if normalized_page == "home":
        filters.append(models.Tweet.page_url.ilike("%/home%"))
    elif normalized_page == "bookmarks":
        filters.append(models.Tweet.page_url.ilike("%/i/bookmarks%"))

    if has_translation is True:
        filters.append(
            and_(
                models.Tweet.translated_text.is_not(None),
                models.Tweet.translated_text != "",
            )
        )
    elif has_translation is False:
        filters.append(
            or_(
                models.Tweet.translated_text.is_(None),
                models.Tweet.translated_text == "",
            )
        )

    if has_media is True:
        filters.append(and_(models.Tweet.media.is_not(None), models.Tweet.media != ""))
    elif has_media is False:
        filters.append(or_(models.Tweet.media.is_(None), models.Tweet.media == ""))

    if captured_after is not None:
        filters.append(models.Tweet.captured_at >= captured_after)

    if captured_before is not None:
        filters.append(models.Tweet.captured_at <= captured_before)

    return filters


def _build_tweet_row_query(
    db: Session,
    *,
    username: str | None = None,
    text: str | None = None,
    tweet_id: str | None = None,
    language: str | None = None,
    page: str | None = None,
    has_translation: bool | None = None,
    has_media: bool | None = None,
    captured_after: datetime | None = None,
    captured_before: datetime | None = None,
):
    filters = _build_tweet_filter_conditions(
        username=username,
        text=text,
        tweet_id=tweet_id,
        language=language,
        page=page,
        has_translation=has_translation,
        has_media=has_media,
        captured_after=captured_after,
        captured_before=captured_before,
    )

    rows_query = db.query(models.Tweet, models.Batch).join(models.Batch, models.Tweet.batch)
    count_query = db.query(func.count(models.Tweet.id)).select_from(models.Tweet)

    if filters:
        rows_query = rows_query.filter(*filters)
        count_query = count_query.filter(*filters)

    return rows_query, count_query


def _serialize_tweet(tweet: models.Tweet, batch: models.Batch) -> dict[str, Any]:
    return {
        "id": tweet.id,
        "tweetId": tweet.tweet_id,
        "batchId": batch.id,
        "batchReason": batch.reason,
        "batchCapturedAt": serialize_east8_iso(batch.captured_at),
        "batchReceivedAt": serialize_east8_iso(batch.received_at),
        "permalink": tweet.permalink,
        "capturedAt": serialize_east8_iso(tweet.captured_at),
        "author": {
            "displayName": tweet.author_display_name,
            "username": tweet.author_username,
            "profileUrl": tweet.author_profile_url,
            "avatarUrl": tweet.author_avatar_url,
        },
        "content": {
            "text": tweet.content_text,
            "html": tweet.content_html,
        },
        "createdAt": serialize_east8_iso(tweet.created_at),
        "language": tweet.language,
        "metrics": {
            "replies": tweet.replies,
            "retweets": tweet.retweets,
            "quotes": tweet.quotes,
            "likes": tweet.likes,
            "views": tweet.views,
        },
        "media": _serialize_media(tweet.media),
        "quotedTweet": _serialize_optional_json(tweet.quoted_tweet),
        "context": {
            "tabId": tweet.tab_id,
            "pageUrl": tweet.page_url,
        },
        "translatedText": tweet.translated_text,
    }


def _serialize_tweet_csv_row(tweet: models.Tweet, batch: models.Batch) -> dict[str, Any]:
    media = _serialize_media(tweet.media) or []
    quoted_tweet = _serialize_optional_json(tweet.quoted_tweet)
    return {
        "id": tweet.id,
        "tweetId": tweet.tweet_id,
        "batchId": batch.id,
        "batchReason": batch.reason,
        "batchCapturedAt": serialize_east8_iso(batch.captured_at),
        "batchReceivedAt": serialize_east8_iso(batch.received_at),
        "permalink": tweet.permalink,
        "capturedAt": serialize_east8_iso(tweet.captured_at),
        "createdAt": serialize_east8_iso(tweet.created_at),
        "language": tweet.language,
        "authorDisplayName": tweet.author_display_name,
        "authorUsername": tweet.author_username,
        "authorProfileUrl": tweet.author_profile_url,
        "authorAvatarUrl": tweet.author_avatar_url,
        "pageUrl": tweet.page_url,
        "replies": tweet.replies,
        "retweets": tweet.retweets,
        "quotes": tweet.quotes,
        "likes": tweet.likes,
        "views": tweet.views,
        "translatedText": tweet.translated_text,
        "hasMedia": "yes" if media else "no",
        "mediaCount": len(media),
        "mediaJson": json.dumps(media, ensure_ascii=False) if media else "",
        "quotedTweetJson": json.dumps(quoted_tweet, ensure_ascii=False)
        if quoted_tweet is not None
        else "",
        "text": tweet.content_text,
        "html": tweet.content_html,
    }


@app.post("/ingest", status_code=201)
def ingest_batch(
    payload: schemas.BatchPayload, db: Session = Depends(get_db)
) -> dict[str, Any]:
    if not payload.tweets:
        raise HTTPException(status_code=400, detail="No tweets provided in payload")

    batch = models.Batch(
        reason=payload.reason,
        captured_at=payload.captured_at,
        count=payload.count or len(payload.tweets),
    )
    db.add(batch)
    db.flush()  # so batch.id is available for tweet rows

    incoming_ids = {
        normalized_id
        for tweet in payload.tweets
        if (normalized_id := _normalize_tweet_id(tweet.tweet_id))
    }
    existing_tweets: dict[str, models.Tweet] = {}
    if incoming_ids:
        existing_tweets = {
            record.tweet_id: record
            for record in db.query(models.Tweet)
            .filter(models.Tweet.tweet_id.in_(incoming_ids))
            .all()
        }

    has_tweet_id_unique_index = any(
        idx.get("name") == "uq_tweets_tweet_id" and idx.get("unique")
        for idx in inspect(engine).get_indexes("tweets")
    )
    stored = 0
    updated = 0
    seen_ids: set[str] = set()
    for tweet in payload.tweets:
        normalized_id = _normalize_tweet_id(tweet.tweet_id)
        if not normalized_id:
            logger.warning("Skipping tweet without tweet_id")
            continue
        if normalized_id in seen_ids:
            logger.debug("Skipping duplicate tweet_id=%s", normalized_id)
            continue

        seen_ids.add(normalized_id)
        existing = existing_tweets.get(normalized_id)
        if existing is not None:
            if _update_existing_tweet(existing, tweet):
                updated += 1
            continue

        author = tweet.author
        metrics = tweet.metrics
        context = tweet.context
        media = tweet.media
        statement = sqlite_insert(models.Tweet).values(
            batch_id=batch.id,
            tweet_id=normalized_id,
            permalink=tweet.permalink,
            captured_at=tweet.captured_at,
            author_display_name=author.display_name if author else None,
            author_username=author.username if author else None,
            author_profile_url=author.profile_url if author else None,
            author_avatar_url=author.avatar_url if author else None,
            content_text=tweet.content.text if tweet.content else None,
            content_html=tweet.content.html if tweet.content else None,
            created_at=tweet.created_at,
            language=tweet.language,
            replies=metrics.replies if metrics else None,
            retweets=metrics.retweets if metrics else None,
            quotes=metrics.quotes if metrics else None,
            likes=metrics.likes if metrics else None,
            views=metrics.views if metrics else None,
            media=json.dumps(
                [item.model_dump(exclude_none=True, by_alias=True) for item in media]
            )
            if media
            else None,
            quoted_tweet=json.dumps(tweet.quoted_tweet)
            if tweet.quoted_tweet is not None
            else None,
            tab_id=context.tab_id if context else None,
            page_url=context.page_url if context else None,
        )
        if has_tweet_id_unique_index:
            statement = statement.on_conflict_do_nothing(index_elements=["tweet_id"])

        result = db.execute(statement)
        if result.rowcount and result.rowcount > 0:
            stored += 1

    batch.count = stored + updated
    db.commit()

    response = {
        "batchId": batch.id,
        "storedTweets": stored,
        "updatedTweets": updated,
    }

    logger.info(
        "Stored batch id=%s reason=%s captured_at=%s tweets=%s updated=%s",
        batch.id,
        batch.reason,
        batch.captured_at.isoformat() if batch.captured_at else None,
        stored,
        updated,
    )

    return response


@app.delete("/ingest/tweets/{tweet_id}", status_code=204)
def delete_tweet(tweet_id: int, db: Session = Depends(get_db)) -> Response:
    tweet = db.query(models.Tweet).filter(models.Tweet.id == tweet_id).first()
    if tweet is None:
        raise HTTPException(status_code=404, detail="Tweet not found")

    batch = tweet.batch
    db.delete(tweet)

    if batch is not None and batch.count:
        batch.count = max(0, batch.count - 1)

    db.commit()

    logger.info(
        "Deleted tweet id=%s tweet_id=%s from batch=%s",
        tweet.id,
        tweet.tweet_id,
        batch.id if batch else None,
    )

    return Response(status_code=204)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/history", include_in_schema=False)
def history_page() -> FileResponse:
    return FileResponse(STATIC_ROOT / "history.html", media_type="text/html")


@app.get("/batches")
def list_batches(
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    total = db.query(func.count(models.Batch.id)).scalar() or 0
    batches = (
        db.query(models.Batch)
        .order_by(models.Batch.id.desc())
        .offset(offset)
        .limit(limit)
        .all()
    )

    def serialize_batch(batch: models.Batch) -> dict[str, Any]:
        return {
            "id": batch.id,
            "reason": batch.reason,
            "capturedAt": serialize_east8_iso(batch.captured_at),
            "count": batch.count,
            "receivedAt": serialize_east8_iso(batch.received_at),
            "tweets": [
                {
                    "id": tweet.id,
                    "tweetId": tweet.tweet_id,
                    "permalink": tweet.permalink,
                    "capturedAt": serialize_east8_iso(tweet.captured_at),
                    "author": {
                        "displayName": tweet.author_display_name,
                        "username": tweet.author_username,
                        "profileUrl": tweet.author_profile_url,
                        "avatarUrl": tweet.author_avatar_url,
                    },
                    "content": {
                        "text": tweet.content_text,
                        "html": tweet.content_html,
                    },
                    "createdAt": serialize_east8_iso(tweet.created_at),
                    "language": tweet.language,
                    "metrics": {
                        "replies": tweet.replies,
                        "retweets": tweet.retweets,
                        "quotes": tweet.quotes,
                        "likes": tweet.likes,
                        "views": tweet.views,
                    },
                    "media": _serialize_media(tweet.media),
                    "quotedTweet": _serialize_optional_json(tweet.quoted_tweet),
                    "context": {
                        "tabId": tweet.tab_id,
                        "pageUrl": tweet.page_url,
                    },
                    "translatedText": tweet.translated_text,
                }
                for tweet in batch.tweets
            ],
        }

    return {
        "total": total,
        "limit": limit,
        "offset": offset,
        "items": [serialize_batch(batch) for batch in batches],
    }


@app.get("/tweets")
def list_tweets(
    limit: int = Query(20, ge=1, le=200),
    offset: int = Query(0, ge=0),
    username: str | None = Query(default=None, max_length=100),
    text: str | None = Query(default=None, max_length=500),
    tweet_id: str | None = Query(default=None, alias="tweetId", max_length=64),
    language: str | None = Query(default=None, max_length=12),
    page: str | None = Query(default=None, max_length=20),
    has_translation: bool | None = Query(default=None, alias="hasTranslation"),
    has_media: bool | None = Query(default=None, alias="hasMedia"),
    captured_after: datetime | None = Query(default=None, alias="capturedAfter"),
    captured_before: datetime | None = Query(default=None, alias="capturedBefore"),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    base_query, count_query = _build_tweet_row_query(
        db,
        username=username,
        text=text,
        tweet_id=tweet_id,
        language=language,
        page=page,
        has_translation=has_translation,
        has_media=has_media,
        captured_after=captured_after,
        captured_before=captured_before,
    )

    total = count_query.scalar() or 0
    rows = (
        base_query.order_by(models.Tweet.captured_at.desc(), models.Tweet.id.desc())
        .offset(offset)
        .limit(limit)
        .all()
    )

    return {
        "total": total,
        "limit": limit,
        "offset": offset,
        "items": [_serialize_tweet(tweet, batch) for tweet, batch in rows],
    }


@app.get("/tweets.ndjson")
def export_tweets_ndjson(
    limit: int = Query(5000, ge=1, le=5000),
    offset: int = Query(0, ge=0),
    username: str | None = Query(default=None, max_length=100),
    text: str | None = Query(default=None, max_length=500),
    tweet_id: str | None = Query(default=None, alias="tweetId", max_length=64),
    language: str | None = Query(default=None, max_length=12),
    page: str | None = Query(default=None, max_length=20),
    has_translation: bool | None = Query(default=None, alias="hasTranslation"),
    has_media: bool | None = Query(default=None, alias="hasMedia"),
    captured_after: datetime | None = Query(default=None, alias="capturedAfter"),
    captured_before: datetime | None = Query(default=None, alias="capturedBefore"),
    db: Session = Depends(get_db),
) -> Response:
    rows_query, _ = _build_tweet_row_query(
        db,
        username=username,
        text=text,
        tweet_id=tweet_id,
        language=language,
        page=page,
        has_translation=has_translation,
        has_media=has_media,
        captured_after=captured_after,
        captured_before=captured_before,
    )
    rows = (
        rows_query.order_by(models.Tweet.captured_at.desc(), models.Tweet.id.desc())
        .offset(offset)
        .limit(limit)
        .all()
    )
    content = "".join(
        f"{json.dumps(_serialize_tweet(tweet, batch), ensure_ascii=False)}\n"
        for tweet, batch in rows
    )
    return Response(
        content=content,
        media_type="application/x-ndjson; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="tweets.ndjson"'},
    )


@app.get("/tweets.csv")
def export_tweets_csv(
    limit: int = Query(5000, ge=1, le=5000),
    offset: int = Query(0, ge=0),
    username: str | None = Query(default=None, max_length=100),
    text: str | None = Query(default=None, max_length=500),
    tweet_id: str | None = Query(default=None, alias="tweetId", max_length=64),
    language: str | None = Query(default=None, max_length=12),
    page: str | None = Query(default=None, max_length=20),
    has_translation: bool | None = Query(default=None, alias="hasTranslation"),
    has_media: bool | None = Query(default=None, alias="hasMedia"),
    captured_after: datetime | None = Query(default=None, alias="capturedAfter"),
    captured_before: datetime | None = Query(default=None, alias="capturedBefore"),
    db: Session = Depends(get_db),
) -> Response:
    rows_query, _ = _build_tweet_row_query(
        db,
        username=username,
        text=text,
        tweet_id=tweet_id,
        language=language,
        page=page,
        has_translation=has_translation,
        has_media=has_media,
        captured_after=captured_after,
        captured_before=captured_before,
    )
    rows = (
        rows_query.order_by(models.Tweet.captured_at.desc(), models.Tweet.id.desc())
        .offset(offset)
        .limit(limit)
        .all()
    )

    fieldnames = [
        "id",
        "tweetId",
        "batchId",
        "batchReason",
        "batchCapturedAt",
        "batchReceivedAt",
        "permalink",
        "capturedAt",
        "createdAt",
        "language",
        "authorDisplayName",
        "authorUsername",
        "authorProfileUrl",
        "authorAvatarUrl",
        "pageUrl",
        "replies",
        "retweets",
        "quotes",
        "likes",
        "views",
        "translatedText",
        "hasMedia",
        "mediaCount",
        "mediaJson",
        "quotedTweetJson",
        "text",
        "html",
    ]
    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, fieldnames=fieldnames)
    writer.writeheader()
    for tweet, batch in rows:
        writer.writerow(_serialize_tweet_csv_row(tweet, batch))

    return Response(
        content=buffer.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="tweets.csv"'},
    )


def _get_translation_provider(db: Session) -> models.TranslationProvider | None:
    return (
        db.query(models.TranslationProvider)
        .order_by(models.TranslationProvider.id.desc())
        .first()
    )


def _ensure_translation_provider(db: Session) -> models.TranslationProvider:
    provider = _get_translation_provider(db)
    if provider is None:
        provider = models.TranslationProvider(
            supplier=DEFAULT_TRANSLATION_SUPPLIER,
            base_url=DEFAULT_TRANSLATION_BASE_URL,
            token="",
        )
        db.add(provider)
        db.commit()
        db.refresh(provider)
    return provider


def _call_translation_api(
    base_url: str, token: str, content: str, timeout: float = 30.0
) -> str:
    if not token:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Translation token is not configured.",
        )

    payload = {
        "model": "tencent/Hunyuan-MT-7B",
        "messages": [
            {
                "role": "user",
                "content": f"把下面的文本翻译成中文，不要额外解释：{content}",
            }
        ],
    }
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    }

    try:
        response = requests.post(
            base_url, json=payload, headers=headers, timeout=timeout
        )
    except requests.RequestException as exc:
        logger.exception("Translation request failed: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Translation provider request failed.",
        ) from exc

    if response.status_code >= 400:
        logger.error(
            "Translation provider responded with %s: %s",
            response.status_code,
            response.text,
        )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Translation provider responded with status {response.status_code}.",
        )

    data = response.json()
    try:
        choices = data["choices"]
        first_choice = choices[0]
        message = first_choice["message"]
        content_text = message["content"]
    except (KeyError, IndexError, TypeError) as exc:
        logger.exception("Unexpected translation provider payload: %s", data)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Translation provider returned unexpected payload.",
        ) from exc

    if not isinstance(content_text, str):
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Translation provider returned empty response.",
        )

    return content_text.strip()


@app.get("/translation/config", response_model=schemas.TranslationConfigResponse)
def get_translation_config(
    db: Session = Depends(get_db),
) -> schemas.TranslationConfigResponse:
    provider = _get_translation_provider(db)
    if provider is None or not provider.token:
        return schemas.TranslationConfigResponse(
            supplier=provider.supplier if provider else DEFAULT_TRANSLATION_SUPPLIER,
            base_url=(provider.base_url if provider else DEFAULT_TRANSLATION_BASE_URL),
            token_present=False,
            updated_at=provider.updated_at if provider else None,
        )

    return schemas.TranslationConfigResponse(
        supplier=provider.supplier,
        base_url=provider.base_url,
        token_present=bool(provider.token),
        updated_at=provider.updated_at,
    )


@app.post("/translation/config", status_code=204)
def set_translation_config(
    payload: schemas.TranslationConfigPayload, db: Session = Depends(get_db)
) -> Response:
    provider = _get_translation_provider(db)
    if provider is None:
        provider = models.TranslationProvider(
            supplier=payload.supplier.strip() or DEFAULT_TRANSLATION_SUPPLIER,
            base_url=payload.base_url.strip() or DEFAULT_TRANSLATION_BASE_URL,
            token=payload.token.strip(),
        )
        db.add(provider)
    else:
        provider.supplier = payload.supplier.strip() or DEFAULT_TRANSLATION_SUPPLIER
        provider.base_url = payload.base_url.strip() or DEFAULT_TRANSLATION_BASE_URL
        provider.token = payload.token.strip()

    db.commit()
    return Response(status_code=204)


@app.post(
    "/tweets/{tweet_id}/translate",
    response_model=schemas.TranslateTweetResponse,
)
def translate_tweet(
    tweet_id: int, db: Session = Depends(get_db)
) -> schemas.TranslateTweetResponse:
    tweet = db.query(models.Tweet).filter(models.Tweet.id == tweet_id).first()
    if tweet is None:
        raise HTTPException(status_code=404, detail="Tweet not found")

    original_text = tweet.content_text or ""
    if not original_text.strip():
        raise HTTPException(
            status_code=400,
            detail="Tweet has no textual content to translate.",
        )

    if tweet.translated_text:
        return schemas.TranslateTweetResponse(
            id=tweet.id,
            tweet_id=tweet.tweet_id,
            original_text=tweet.content_text,
            translated_text=tweet.translated_text,
            language=tweet.language,
            updated_at=datetime.utcnow(),
        )

    provider = _ensure_translation_provider(db)
    translated_text = _call_translation_api(
        provider.base_url or DEFAULT_TRANSLATION_BASE_URL,
        provider.token,
        original_text,
    )

    tweet.translated_text = translated_text
    db.commit()
    db.refresh(tweet)

    return schemas.TranslateTweetResponse(
        id=tweet.id,
        tweet_id=tweet.tweet_id,
        original_text=tweet.content_text,
        translated_text=tweet.translated_text,
        language=tweet.language,
        updated_at=datetime.utcnow(),
    )
