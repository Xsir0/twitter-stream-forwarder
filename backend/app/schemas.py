from __future__ import annotations

from datetime import datetime
from typing import Any, List, Optional

from pydantic import BaseModel, ConfigDict, Field


class MediaPayload(BaseModel):
    type: str
    src: str
    alt: Optional[str] = None
    poster: Optional[str] = None
    duration: Optional[float] = None
    playback_url: Optional[str] = Field(default=None, alias="playbackUrl")

    model_config = ConfigDict(populate_by_name=True)


class MetricsPayload(BaseModel):
    replies: Optional[int] = None
    retweets: Optional[int] = None
    quotes: Optional[int] = None
    likes: Optional[int] = None
    views: Optional[int] = None


class AuthorPayload(BaseModel):
    display_name: Optional[str] = Field(default=None, alias="displayName")
    username: Optional[str] = None
    profile_url: Optional[str] = Field(default=None, alias="profileUrl")
    avatar_url: Optional[str] = Field(default=None, alias="avatarUrl")

    model_config = ConfigDict(populate_by_name=True)


class ContentPayload(BaseModel):
    text: Optional[str] = None
    html: Optional[str] = None


class ContextPayload(BaseModel):
    tab_id: Optional[int] = Field(default=None, alias="tabId")
    page_url: Optional[str] = Field(default=None, alias="pageUrl")

    model_config = ConfigDict(populate_by_name=True)


class TweetPayload(BaseModel):
    tweet_id: str = Field(alias="tweetId")
    permalink: Optional[str] = None
    captured_at: Optional[datetime] = Field(default=None, alias="capturedAt")
    author: Optional[AuthorPayload] = None
    content: Optional[ContentPayload] = None
    created_at: Optional[datetime] = Field(default=None, alias="createdAt")
    language: Optional[str] = None
    metrics: Optional[MetricsPayload] = None
    media: Optional[List[MediaPayload]] = None
    quoted_tweet: Optional[Any] = Field(default=None, alias="quotedTweet")
    context: Optional[ContextPayload] = None

    model_config = ConfigDict(populate_by_name=True)


class BatchPayload(BaseModel):
    reason: str
    captured_at: Optional[datetime] = Field(default=None, alias="capturedAt")
    count: int
    tweets: List[TweetPayload]

    model_config = ConfigDict(populate_by_name=True)


class TranslationConfigPayload(BaseModel):
    supplier: str = Field(default="siliconflow", min_length=1, max_length=50)
    base_url: str = Field(
        default="https://api.siliconflow.cn/v1/chat/completions", max_length=255
    )
    token: str = Field(min_length=1, max_length=512)


class TranslationConfigResponse(BaseModel):
    supplier: str
    base_url: str = Field(alias="baseUrl")
    token_present: bool = Field(alias="tokenPresent")
    updated_at: datetime | None = Field(default=None, alias="updatedAt")

    model_config = ConfigDict(populate_by_name=True)


class TranslateTweetResponse(BaseModel):
    id: int
    tweet_id: str | None = Field(default=None, alias="tweetId")
    original_text: str | None = Field(default=None, alias="originalText")
    translated_text: str | None = Field(default=None, alias="translatedText")
    language: str | None = None
    updated_at: datetime | None = Field(default=None, alias="updatedAt")

    model_config = ConfigDict(populate_by_name=True)
