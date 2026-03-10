const DEFAULT_BATCH_SIZE = 10;
const DEFAULT_FLUSH_INTERVAL_MS = 10000;
const MAX_SEEN_IDS = 5000;
const DEFAULT_LOCAL_TWEET_LIMIT = 200;
const DEFAULT_ENABLE_BACKEND_PUSH = true;

const DEFAULT_TRANSLATION_SUPPLIER = 'siliconflow';
const DEFAULT_TRANSLATION_BASE_URL = 'https://api.siliconflow.cn/v1/chat/completions';

const state = {
  queue: [],
  flushTimerId: null,
  config: {
    apiBaseUrl: '',
    backendUrl: '',
    enableBackendPush: DEFAULT_ENABLE_BACKEND_PUSH,
    batchSize: DEFAULT_BATCH_SIZE,
    flushIntervalMs: DEFAULT_FLUSH_INTERVAL_MS,
    localTweetLimit: DEFAULT_LOCAL_TWEET_LIMIT,
    historyUrl: '',
    deleteUrlTemplate: '',
    translationSupplier: DEFAULT_TRANSLATION_SUPPLIER,
    translationBaseUrl: DEFAULT_TRANSLATION_BASE_URL,
    translationToken: ''
  },
  seenTweetIds: new Set(),
  lastFlush: null,
  recentTweets: []
};

function normalizeTweetId(rawTweetId) {
  if (rawTweetId == null) {
    return null;
  }
  const value = String(rawTweetId).trim();
  return value || null;
}

function isTweetCapturedLocally(tweetId, permalink) {
  const normalizedId = normalizeTweetId(tweetId);
  const normalizedPermalink = typeof permalink === 'string' ? permalink.trim() : null;

  if (!normalizedId && !normalizedPermalink) {
    return false;
  }

  if (normalizedId && state.seenTweetIds.has(normalizedId)) {
    return true;
  }

  return state.recentTweets.some((tweet) => {
    const existingId = normalizeTweetId(tweet?.tweetId);
    if (normalizedId && existingId && existingId === normalizedId) {
      return true;
    }
    const existingPermalink =
      typeof tweet?.permalink === 'string' ? tweet.permalink.trim() : null;
    if (normalizedPermalink && existingPermalink && existingPermalink === normalizedPermalink) {
      return true;
    }
    return false;
  });
}

function isTweetInRecentList(tweetId, permalink) {
  const normalizedId = normalizeTweetId(tweetId);
  const normalizedPermalink = typeof permalink === 'string' ? permalink.trim() : null;

  if (!normalizedId && !normalizedPermalink) {
    return false;
  }

  return state.recentTweets.some((tweet) => {
    const existingId = normalizeTweetId(tweet?.tweetId);
    if (normalizedId && existingId && existingId === normalizedId) {
      return true;
    }
    const existingPermalink =
      typeof tweet?.permalink === 'string' ? tweet.permalink.trim() : null;
    if (normalizedPermalink && existingPermalink && existingPermalink === normalizedPermalink) {
      return true;
    }
    return false;
  });
}

async function loadConfig() {
  const stored = await chrome.storage.local.get({
    apiBaseUrl: '',
    backendUrl: '',
    enableBackendPush: DEFAULT_ENABLE_BACKEND_PUSH,
    batchSize: DEFAULT_BATCH_SIZE,
    flushIntervalMs: DEFAULT_FLUSH_INTERVAL_MS,
    localTweetLimit: DEFAULT_LOCAL_TWEET_LIMIT,
    historyUrl: '',
    deleteUrlTemplate: '',
    translationSupplier: DEFAULT_TRANSLATION_SUPPLIER,
    translationBaseUrl: DEFAULT_TRANSLATION_BASE_URL,
    translationToken: '',
    queue: [],
    recentTweets: [],
    seenTweetIds: [],
    lastFlush: null
  });

  const initialBase =
    typeof stored.apiBaseUrl === 'string' && stored.apiBaseUrl.trim()
      ? normalizeBaseUrl(stored.apiBaseUrl)
      : deriveBaseFromLegacy(stored.backendUrl, stored.historyUrl);

  const baseUrl = initialBase ?? '';
  const backendUrl =
    baseUrl || !stored.backendUrl
      ? buildApiUrl(baseUrl, '/ingest')
      : stored.backendUrl.trim();
  const historyUrl =
    baseUrl || !stored.historyUrl ? buildApiUrl(baseUrl, '/tweets') : stored.historyUrl.trim();
  const deleteUrlTemplate =
    baseUrl || !stored.deleteUrlTemplate
      ? buildApiUrl(baseUrl, '/ingest/tweets/{id}')
      : stored.deleteUrlTemplate.trim();

  state.config = {
    apiBaseUrl: baseUrl,
    backendUrl,
    enableBackendPush: normalizeBoolean(stored.enableBackendPush, DEFAULT_ENABLE_BACKEND_PUSH),
    batchSize: normalizePositiveInt(stored.batchSize, DEFAULT_BATCH_SIZE),
    flushIntervalMs: normalizePositiveInt(stored.flushIntervalMs, DEFAULT_FLUSH_INTERVAL_MS),
    localTweetLimit: normalizePositiveInt(stored.localTweetLimit, DEFAULT_LOCAL_TWEET_LIMIT),
    historyUrl,
    deleteUrlTemplate,
    translationSupplier:
      typeof stored.translationSupplier === 'string' && stored.translationSupplier.trim()
        ? stored.translationSupplier.trim()
        : DEFAULT_TRANSLATION_SUPPLIER,
    translationBaseUrl:
      typeof stored.translationBaseUrl === 'string' && stored.translationBaseUrl.trim()
        ? stored.translationBaseUrl.trim()
        : DEFAULT_TRANSLATION_BASE_URL,
    translationToken:
      typeof stored.translationToken === 'string' ? stored.translationToken.trim() : ''
  };

  state.queue = Array.isArray(stored.queue) ? stored.queue : [];
  state.recentTweets = Array.isArray(stored.recentTweets) ? stored.recentTweets : [];
  if (trimRecentTweetsToLimit()) {
    persistRecentTweets();
  }
  if (!canPushToBackend() && state.queue.length > 0) {
    state.queue = [];
    persistQueue();
  }
  state.lastFlush = stored.lastFlush ?? null;
  const seenIds = new Set();
  if (Array.isArray(stored.seenTweetIds)) {
    stored.seenTweetIds.forEach((value) => {
      const normalizedValue = normalizeTweetId(value);
      if (normalizedValue) {
        seenIds.add(normalizedValue);
      }
    });
  }
  state.recentTweets.forEach((tweet) => {
    const normalizedId = normalizeTweetId(tweet?.tweetId);
    if (normalizedId) {
      seenIds.add(normalizedId);
    }
  });
  state.seenTweetIds = new Set(Array.from(seenIds).slice(-MAX_SEEN_IDS));

  ensureFlushTimer();
}

function normalizePositiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeBoolean(value, fallback) {
  if (typeof value === 'boolean') {
    return value;
  }
  return fallback;
}

function normalizeBaseUrl(raw) {
  if (typeof raw !== 'string') {
    return '';
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }
  return trimmed.replace(/\/*$/, '');
}

function buildApiUrl(baseUrl, suffix) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) {
    return '';
  }
  const path = suffix.startsWith('/') ? suffix : `/${suffix}`;
  return `${base}${path}`;
}

function deriveBaseFromLegacy(backendUrl, historyUrl) {
  if (typeof backendUrl === 'string' && backendUrl.trim()) {
    return normalizeBaseUrl(backendUrl.replace(/\/ingest\/?$/i, ''));
  }
  if (typeof historyUrl === 'string' && historyUrl.trim()) {
    return normalizeBaseUrl(historyUrl.replace(/\/tweets\/?$/i, ''));
  }
  return '';
}

function resolveBackendEndpoint(relativePath) {
  const base = state.config.apiBaseUrl;
  if (!base) {
    throw new Error('Backend URL not configured');
  }
  return buildApiUrl(base, relativePath);
}

async function fetchTranslationConfigFromBackend() {
  const targetUrl = resolveBackendEndpoint('/translation/config');
  const response = await fetch(targetUrl, {
    method: 'GET',
    headers: {
      Accept: 'application/json'
    }
  });

  if (!response.ok) {
    throw new Error(`Translation config request failed with status ${response.status}`);
  }

  const data = await response.json();
  const supplier =
    typeof data?.supplier === 'string' && data.supplier.trim()
      ? data.supplier.trim()
      : DEFAULT_TRANSLATION_SUPPLIER;
  const baseUrl =
    typeof data?.baseUrl === 'string' && data.baseUrl.trim()
      ? data.baseUrl.trim()
      : DEFAULT_TRANSLATION_BASE_URL;
  const tokenPresent = Boolean(data?.tokenPresent);
  const updatedAt = data?.updatedAt ?? null;

  state.config.translationSupplier = supplier;
  state.config.translationBaseUrl = baseUrl;
  if (!tokenPresent) {
    state.config.translationToken = '';
  }

  await chrome.storage.local
    .set({
      translationSupplier: state.config.translationSupplier,
      translationBaseUrl: state.config.translationBaseUrl,
      translationToken: state.config.translationToken
    })
    .catch((error) => console.error('Failed to cache translation config:', error));

  return {
    supplier,
    baseUrl,
    tokenPresent,
    updatedAt,
    token: state.config.translationToken
  };
}

async function setTranslationConfigInBackend(payload) {
  const targetUrl = resolveBackendEndpoint('/translation/config');
  const body = {
    supplier: payload.supplier || DEFAULT_TRANSLATION_SUPPLIER,
    base_url: payload.base_url || DEFAULT_TRANSLATION_BASE_URL,
    token: payload.token ?? ''
  };

  const response = await fetch(targetUrl, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });

  if (!response.ok) {
    throw new Error(`Failed to update translation config: ${response.status}`);
  }

  state.config.translationSupplier = body.supplier;
  state.config.translationBaseUrl = body.base_url;
  state.config.translationToken = body.token;

  await chrome.storage.local
    .set({
      translationSupplier: state.config.translationSupplier,
      translationBaseUrl: state.config.translationBaseUrl,
      translationToken: state.config.translationToken
    })
    .catch((error) => console.error('Failed to cache translation config:', error));

  return {
    supplier: state.config.translationSupplier,
    baseUrl: state.config.translationBaseUrl,
    tokenPresent: Boolean(state.config.translationToken)
  };
}

async function translateStoredTweet(recordId) {
  if (recordId == null) {
    throw new Error('Missing record id');
  }
  const targetUrl = resolveBackendEndpoint(`/tweets/${recordId}/translate`);
  const response = await fetch(targetUrl, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json'
    }
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    throw new Error(
      `Translation request failed with status ${response.status}${errorText ? `: ${errorText}` : ''}`
    );
  }

  return response.json();
}

async function findStoredTweetByTweetId(tweetId) {
  if (typeof tweetId !== 'string' || !tweetId.trim()) {
    return null;
  }

  if (!state.config.historyUrl) {
    console.warn('History URL not configured; cannot lookup stored tweet.');
    return null;
  }

  const trimmedId = tweetId.trim();
  let targetUrl;
  try {
    const url = new URL(state.config.historyUrl);
    url.searchParams.set('limit', '1');
    url.searchParams.set('tweetId', trimmedId);
    targetUrl = url.toString();
  } catch (error) {
    const prefix = state.config.historyUrl.includes('?') ? '&' : '?';
    targetUrl = `${state.config.historyUrl}${prefix}limit=1&tweetId=${encodeURIComponent(trimmedId)}`;
  }

  const response = await fetch(targetUrl, {
    method: 'GET',
    headers: {
      Accept: 'application/json'
    }
  });

  if (!response.ok) {
    throw new Error(`Lookup request failed with status ${response.status}`);
  }

  const data = await response.json().catch(() => null);
  let items = [];
  if (Array.isArray(data)) {
    items = data;
  } else if (Array.isArray(data?.items)) {
    items = data.items;
  }

  if (!items.length) {
    return null;
  }

  const record = items[0];
  if (record && typeof record === 'object') {
    return record;
  }

  return null;
}

function sanitizeTweetForIngest(rawTweet) {
  if (!rawTweet || typeof rawTweet !== 'object') {
    return null;
  }

  const sanitized = {
    tweetId: normalizeTweetId(rawTweet.tweetId),
    permalink: rawTweet.permalink ?? null,
    capturedAt: rawTweet.capturedAt ?? new Date().toISOString(),
    author: rawTweet.author ? { ...rawTweet.author } : null,
    content: rawTweet.content ? { ...rawTweet.content } : null,
    createdAt: rawTweet.createdAt ?? null,
    language: rawTweet.language ?? null,
    metrics: rawTweet.metrics ? { ...rawTweet.metrics } : null,
    media: Array.isArray(rawTweet.media) ? rawTweet.media.map((item) => ({ ...item })) : null,
    quotedTweet: rawTweet.quotedTweet ?? null,
    context: rawTweet.context ? { ...rawTweet.context } : null
  };

  if (!sanitized.tweetId) {
    return null;
  }

  return sanitized;
}

async function ingestTweetForTranslation(rawTweet) {
  const sanitizedTweet = sanitizeTweetForIngest(rawTweet);
  if (!sanitizedTweet) {
    throw new Error('Tweet payload is missing required identifiers.');
  }

  if (!state.config.backendUrl) {
    throw new Error('Backend URL not configured; cannot ingest tweet.');
  }

  const payload = {
    reason: 'translation',
    capturedAt: new Date().toISOString(),
    count: 1,
    tweets: [sanitizedTweet]
  };

  const response = await fetch(state.config.backendUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    throw new Error(
      `Failed to ingest tweet for translation: ${response.status}${errorText ? `: ${errorText}` : ''}`
    );
  }

  return response.json();
}

function getRecentTweetByIdentifiers({ tweetId, permalink }) {
  const trimmedId = normalizeTweetId(tweetId);
  const trimmedPermalink = typeof permalink === 'string' ? permalink.trim() : null;

  return state.recentTweets.find((tweet) => {
    if (trimmedId && tweet.tweetId === trimmedId) {
      return true;
    }
    if (trimmedPermalink && tweet.permalink === trimmedPermalink) {
      return true;
    }
    return false;
  });
}

function updateRecentTweetTranslation({ tweetId, permalink, translatedText, supplier, recordId }) {
  const hasTranslation = typeof translatedText === 'string' && translatedText.trim();
  if (!hasTranslation && recordId == null) {
    return false;
  }

  const normalizedId = normalizeTweetId(tweetId);
  const normalizedPermalink =
    typeof permalink === 'string' && permalink.trim() ? permalink.trim() : null;

  let updated = false;
  state.recentTweets = state.recentTweets.map((tweet) => {
    const matchesId = normalizedId && tweet.tweetId === normalizedId;
    const matchesPermalink = !matchesId && normalizedPermalink && tweet.permalink === normalizedPermalink;
    if (!matchesId && !matchesPermalink) {
      return tweet;
    }

    updated = true;
    return {
      ...tweet,
      translatedText: hasTranslation ? translatedText : tweet.translatedText,
      translationSupplier:
        hasTranslation ? supplier ?? tweet.translationSupplier ?? null : tweet.translationSupplier ?? null,
      storedId: recordId ?? tweet.storedId ?? null
    };
  });

  if (updated) {
    persistRecentTweets();
  }

  return updated;
}

function trimRecentTweetsToLimit() {
  const limit = normalizePositiveInt(state.config.localTweetLimit, DEFAULT_LOCAL_TWEET_LIMIT);
  if (state.recentTweets.length <= limit) {
    return false;
  }
  state.recentTweets.splice(0, state.recentTweets.length - limit);
  return true;
}

function canPushToBackend() {
  return Boolean(state.config.enableBackendPush && state.config.backendUrl);
}

function ensureFlushTimer() {
  if (state.flushTimerId !== null) {
    clearTimeout(state.flushTimerId);
    state.flushTimerId = null;
  }

  if (!canPushToBackend() || state.queue.length === 0) {
    return;
  }

  state.flushTimerId = setTimeout(() => {
    state.flushTimerId = null;
    flushQueue('timer');
  }, state.config.flushIntervalMs);
}

function persistQueue() {
  chrome.storage.local
    .set({
      queue: state.queue,
      seenTweetIds: Array.from(state.seenTweetIds).slice(-MAX_SEEN_IDS)
    })
    .catch((error) => {
      console.error('Failed to persist queue state:', error);
    });
}

function persistRecentTweets() {
  chrome.storage.local.set({ recentTweets: state.recentTweets }).catch((error) => {
    console.error('Failed to persist recent tweets:', error);
  });
}

function persistLastFlush() {
  chrome.storage.local.set({ lastFlush: state.lastFlush }).catch((error) => {
    console.error('Failed to persist last flush info:', error);
  });
}

async function setSidePanelOptions(options) {
  if (!chrome.sidePanel) {
    throw new Error('Side panel API unavailable.');
  }
  if (typeof chrome.sidePanel.setOptions === 'function') {
    await chrome.sidePanel.setOptions(options);
    return;
  }
  if (typeof chrome.sidePanel.setPanelOptions === 'function') {
    await chrome.sidePanel.setPanelOptions(options);
    return;
  }
  throw new Error('No supported side panel configuration method.');
}

async function setSidePanelBehavior() {
  if (!chrome.sidePanel || typeof chrome.sidePanel.setPanelBehavior !== 'function') {
    return;
  }
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (error) {
    console.warn('Failed to set side panel behavior:', error);
  }
}

async function openSidePanelForTarget(tab) {
  if (!chrome.sidePanel || typeof chrome.sidePanel.open !== 'function') {
    console.warn('Side panel API unavailable in this Chrome version.');
    return;
  }

  try {
    if (tab?.id != null) {
      await setSidePanelOptions({
        tabId: tab.id,
        path: 'sidepanel.html',
        enabled: true
      });
      await chrome.sidePanel.open({ tabId: tab.id });
      return;
    }

    const windowId = tab?.windowId ?? (await chrome.windows.getCurrent()).id;
    await setSidePanelOptions({
      windowId,
      path: 'sidepanel.html',
      enabled: true
    });
    await chrome.sidePanel.open({ windowId });
  } catch (error) {
    console.error('Failed to open side panel:', error);
  }
}

function buildHistoryUrl({ limit, offset, username, text } = {}) {
  const { historyUrl } = state.config;
  if (!historyUrl) {
    throw new Error('History URL not configured');
  }

  try {
    const url = new URL(historyUrl);
    if (Number.isFinite(limit) && limit > 0) {
      url.searchParams.set('limit', String(limit));
    }
    if (Number.isFinite(offset) && offset >= 0) {
      url.searchParams.set('offset', String(offset));
    }
    if (typeof username === 'string' && username.trim()) {
      url.searchParams.set('username', username.trim());
    }
    if (typeof text === 'string' && text.trim()) {
      url.searchParams.set('text', text.trim());
    }
    return url.toString();
  } catch (error) {
    const params = [];
    if (Number.isFinite(limit) && limit > 0) {
      params.push(`limit=${encodeURIComponent(String(limit))}`);
    }
    if (Number.isFinite(offset) && offset >= 0) {
      params.push(`offset=${encodeURIComponent(String(offset))}`);
    }
    if (typeof username === 'string' && username.trim()) {
      params.push(`username=${encodeURIComponent(username.trim())}`);
    }
    if (typeof text === 'string' && text.trim()) {
      params.push(`text=${encodeURIComponent(text.trim())}`);
    }
    if (params.length === 0) {
      return historyUrl;
    }
    return `${historyUrl}${historyUrl.includes('?') ? '&' : '?'}${params.join('&')}`;
  }
}

async function fetchStoredRecords(options = {}) {
  const limitParam = Number.isFinite(options.limit) && options.limit > 0 ? options.limit : undefined;
  const offsetParam = Number.isFinite(options.offset) && options.offset >= 0 ? options.offset : undefined;
  const usernameParam =
    typeof options.username === 'string' && options.username.trim() ? options.username.trim() : undefined;
  const textParam =
    typeof options.text === 'string' && options.text.trim() ? options.text.trim() : undefined;

  if (!state.config.historyUrl) {
    throw new Error('History URL not configured');
  }

  const targetUrl = buildHistoryUrl({
    limit: limitParam,
    offset: offsetParam,
    username: usernameParam,
    text: textParam
  });

  console.debug('twitter-stream-forwarder: fetching history', {
    url: targetUrl,
    limit: limitParam,
    offset: offsetParam,
    username: usernameParam,
    text: textParam
  });

  const response = await fetch(targetUrl, {
    method: 'GET',
    headers: {
      Accept: 'application/json'
    }
  });

  if (!response.ok) {
    throw new Error(`History endpoint responded with ${response.status}`);
  }

  const data = await response.json();
  let items;
  if (Array.isArray(data)) {
    items = data;
  } else if (Array.isArray(data?.items)) {
    items = data.items;
  } else {
    items = [];
  }

  const total = Number.isFinite(data?.total)
    ? data.total
    : Number.isFinite(data?.count)
    ? data.count
    : Number.isFinite(data?.totalCount)
    ? data.totalCount
    : null;

  const limitUsed = Number.isFinite(data?.limit)
    ? data.limit
    : Number.isFinite(data?.pageSize)
    ? data.pageSize
    : limitParam ?? null;

  const offsetUsed = Number.isFinite(data?.offset)
    ? data.offset
    : Number.isFinite(data?.skip)
    ? data.skip
    : offsetParam ?? 0;

  return { items, total, limit: limitUsed, offset: offsetUsed, raw: data };
}

async function deleteStoredRecord(identifier, record) {
  if (!state.config.deleteUrlTemplate) {
    throw new Error('Delete URL template not configured');
  }
  if (!identifier) {
    throw new Error('Missing identifier');
  }
  const replacements = {
    id: identifier,
    tweetId: record?.tweetId ?? identifier
  };

  const targetUrl = state.config.deleteUrlTemplate.replace(/\{(id|tweetId)\}/g, (_, key) => {
    const value = replacements[key];
    return encodeURIComponent(value ?? '');
  });

  const response = await fetch(targetUrl, {
    method: 'DELETE',
    headers: {
      Accept: 'application/json'
    }
  });

  if (!response.ok) {
    throw new Error(`Delete endpoint responded with ${response.status}`);
  }
  return response.status;
}

function trackSeenTweetId(tweetId) {
  const normalized = normalizeTweetId(tweetId);
  if (!normalized) {
    return false;
  }
  if (state.seenTweetIds.has(normalized)) {
    return true;
  }
  if (state.seenTweetIds.size >= MAX_SEEN_IDS) {
    const iterator = state.seenTweetIds.values();
    const first = iterator.next();
    if (!first.done) {
      state.seenTweetIds.delete(first.value);
    }
  }
  state.seenTweetIds.add(normalized);
  return false;
}

function queueTweets(rawTweets, context) {
  if (!Array.isArray(rawTweets) || rawTweets.length === 0) {
    return;
  }

  const deduped = [];
  for (const tweet of rawTweets) {
    const normalizedTweetId = normalizeTweetId(tweet?.tweetId);
    if (!normalizedTweetId) {
      continue;
    }
    if (isTweetCapturedLocally(normalizedTweetId, tweet?.permalink ?? null)) {
      continue;
    }
    const duplicate = trackSeenTweetId(normalizedTweetId);
    if (duplicate) {
      continue;
    }
    deduped.push({
      ...tweet,
      tweetId: normalizedTweetId,
      context: { ...context }
    });
  }

  if (deduped.length === 0) {
    return;
  }

  recordRecentTweets(deduped);

  if (!canPushToBackend()) {
    return;
  }

  state.queue.push(...deduped);
  persistQueue();

  if (state.queue.length >= state.config.batchSize) {
    flushQueue('batch');
  } else {
    ensureFlushTimer();
  }
}

function recordRecentTweets(tweets) {
  if (!Array.isArray(tweets) || tweets.length === 0) {
    return;
  }

  const deduped = tweets.filter((tweet) => {
    const normalizedId = normalizeTweetId(tweet?.tweetId);
    return !isTweetInRecentList(normalizedId, tweet?.permalink ?? null);
  });
  if (!deduped.length) {
    return;
  }

  state.recentTweets.push(
    ...deduped.map((tweet) => ({
      ...tweet,
      context: tweet.context ? { ...tweet.context } : null,
      recordedAt: new Date().toISOString()
    }))
  );

  trimRecentTweetsToLimit();

  persistRecentTweets();
}

async function flushQueue(reason) {
  if (state.queue.length === 0) {
    ensureFlushTimer();
    state.lastFlush = {
      success: true,
      reason,
      count: 0,
      at: new Date().toISOString()
    };
    persistLastFlush();
    return;
  }

  if (!state.config.enableBackendPush) {
    console.warn('Backend push disabled; skipping flush.');
    ensureFlushTimer();
    state.lastFlush = {
      success: false,
      reason,
      count: state.queue.length,
      at: new Date().toISOString(),
      error: 'Backend push disabled'
    };
    persistLastFlush();
    return;
  }

  if (!state.config.backendUrl) {
    console.warn('Backend URL not configured; skipping flush.');
    ensureFlushTimer();
    state.lastFlush = {
      success: false,
      reason,
      count: state.queue.length,
      at: new Date().toISOString(),
      error: 'Backend URL not configured'
    };
    persistLastFlush();
    return;
  }

  const payload = {
    reason,
    capturedAt: new Date().toISOString(),
    count: state.queue.length,
    tweets: state.queue
  };

  const queueSnapshot = state.queue;
  state.queue = [];
  ensureFlushTimer();
  persistQueue();

  try {
    const response = await fetch(state.config.backendUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      throw new Error(`Backend responded with ${response.status}`);
    }

    state.lastFlush = {
      success: true,
      reason,
      count: payload.count,
      at: new Date().toISOString()
    };
    persistLastFlush();
  } catch (error) {
    console.error('Failed to flush tweets:', error);
    state.queue.unshift(...queueSnapshot);
    ensureFlushTimer();
    persistQueue();

    state.lastFlush = {
      success: false,
      reason,
      count: queueSnapshot.length,
      at: new Date().toISOString(),
      error: error instanceof Error ? error.message : String(error)
    };
    persistLastFlush();
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') {
    return;
  }

  if (message.type === 'tweetsCaptured') {
    const tabContext = {
      tabId: sender.tab?.id ?? null,
      pageUrl: sender.tab?.url ?? null
    };
    queueTweets(message.tweets, tabContext);
    sendResponse({ ok: true, queued: state.queue.length });
    return true;
  }

  if (message.type === 'getConfig') {
    sendResponse({ config: state.config });
    return true;
  }

  if (message.type === 'setConfig') {
    const {
      apiBaseUrl,
      backendUrl,
      enableBackendPush,
      batchSize,
      flushIntervalMs,
      localTweetLimit,
      historyUrl,
      deleteUrlTemplate,
      translationSupplier,
      translationBaseUrl,
      translationToken
    } = message;

    const hasApiBaseUrl = Object.prototype.hasOwnProperty.call(message, 'apiBaseUrl');
    const normalizedBase = hasApiBaseUrl
      ? normalizeBaseUrl(apiBaseUrl)
      : state.config.apiBaseUrl;

    const resolvedBackendUrl =
      typeof backendUrl === 'string' && backendUrl.trim()
        ? backendUrl.trim()
        : buildApiUrl(normalizedBase, '/ingest');

    const resolvedHistoryUrl =
      typeof historyUrl === 'string' && historyUrl.trim()
        ? historyUrl.trim()
        : buildApiUrl(normalizedBase, '/tweets');

    const resolvedDeleteTemplate =
      typeof deleteUrlTemplate === 'string' && deleteUrlTemplate.trim()
        ? deleteUrlTemplate.trim()
        : buildApiUrl(normalizedBase, '/ingest/tweets/{id}');

    state.config = {
      apiBaseUrl: normalizedBase,
      backendUrl: resolvedBackendUrl,
      enableBackendPush: normalizeBoolean(enableBackendPush, state.config.enableBackendPush),
      batchSize: normalizePositiveInt(batchSize, state.config.batchSize),
      flushIntervalMs: normalizePositiveInt(flushIntervalMs, state.config.flushIntervalMs),
      localTweetLimit: normalizePositiveInt(localTweetLimit, state.config.localTweetLimit),
      historyUrl: resolvedHistoryUrl,
      deleteUrlTemplate: resolvedDeleteTemplate,
      translationSupplier:
        typeof translationSupplier === 'string' && translationSupplier.trim()
          ? translationSupplier.trim()
          : state.config.translationSupplier,
      translationBaseUrl:
        typeof translationBaseUrl === 'string' && translationBaseUrl.trim()
          ? translationBaseUrl.trim()
          : state.config.translationBaseUrl,
      translationToken:
        typeof translationToken === 'string' ? translationToken.trim() : state.config.translationToken
    };

    if (trimRecentTweetsToLimit()) {
      persistRecentTweets();
    }

    if (!canPushToBackend() && state.queue.length > 0) {
      state.queue = [];
      persistQueue();
    }

    chrome.storage.local.set(state.config).catch((error) => {
      console.error('Failed to persist configuration:', error);
    });
    ensureFlushTimer();
    sendResponse({ ok: true, config: state.config });
    return true;
  }

  if (message.type === 'getTranslationConfig') {
    fetchTranslationConfigFromBackend()
      .then((config) => {
        sendResponse({ ok: true, config });
      })
      .catch((error) => {
        console.warn('Failed to fetch translation config from backend:', error);
        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          config: {
            supplier: state.config.translationSupplier,
            baseUrl: state.config.translationBaseUrl,
            tokenPresent: Boolean(state.config.translationToken)
          }
        });
      });
    return true;
  }

  if (message.type === 'setTranslationConfig') {
    setTranslationConfigInBackend({
      supplier: message.supplier?.trim() || DEFAULT_TRANSLATION_SUPPLIER,
      base_url: message.baseUrl?.trim() || DEFAULT_TRANSLATION_BASE_URL,
      token: message.token ?? ''
    })
      .then((config) => {
        sendResponse({ ok: true, config });
      })
      .catch((error) => {
        console.error('Failed to update translation config:', error);
        sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
      });
    return true;
  }

  if (message.type === 'translateTweet') {
    translateStoredTweet(message.tweetId)
      .then((result) => {
        sendResponse({ ok: true, result });
      })
      .catch((error) => {
        console.error('Failed to translate tweet:', error);
        sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
      });
    return true;
  }

  if (message.type === 'translateCapturedTweet') {
    (async () => {
      try {
        if (!state.config.backendUrl) {
          throw new Error('未配置后端 URL，无法翻译。');
        }

        const tweetId =
          typeof message.tweetId === 'string' && message.tweetId.trim()
            ? message.tweetId.trim()
            : null;
        if (!tweetId) {
          throw new Error('缺少推文 tweet_id，无法翻译。');
        }

        let record = null;
        let recordId = Number.isFinite(message.recordId) ? Number(message.recordId) : null;

        if (!recordId) {
          record = await findStoredTweetByTweetId(tweetId);
          recordId = record?.id ?? null;
        }

        if (!recordId) {
          let sourceTweet = getRecentTweetByIdentifiers({
            tweetId,
            permalink: message.permalink
          });

          if (!sourceTweet && message.tweet && typeof message.tweet === 'object') {
            sourceTweet = message.tweet;
          }

          if (!sourceTweet) {
            throw new Error('本地未缓存该推文内容，请滚动时间线后重试。');
          }

          await ingestTweetForTranslation(sourceTweet);
          record = await findStoredTweetByTweetId(tweetId);
          recordId = record?.id ?? null;
        }

        if (!recordId) {
          throw new Error('后端仍未找到对应推文，请稍后再试。');
        }

        let translation;
        try {
          translation = await translateStoredTweet(recordId);
        } catch (error) {
          const messageText = error instanceof Error ? error.message : String(error);
          if (messageText.includes('404')) {
            recordId = null;
          }
          if (!recordId) {
            let sourceTweet = getRecentTweetByIdentifiers({
              tweetId,
              permalink: message.permalink
            });
            if (!sourceTweet && message.tweet && typeof message.tweet === 'object') {
              sourceTweet = message.tweet;
            }
            if (!sourceTweet) {
              throw error instanceof Error ? error : new Error(messageText);
            }
            await ingestTweetForTranslation(sourceTweet);
            record = await findStoredTweetByTweetId(tweetId);
            recordId = record?.id ?? null;
            if (!recordId) {
              throw error instanceof Error ? error : new Error(messageText);
            }
            translation = await translateStoredTweet(recordId);
          } else {
            throw error;
          }
        }

        record = await findStoredTweetByTweetId(tweetId);

        const translatedText =
          translation?.translatedText ??
          (typeof translation?.translated_text === 'string' ? translation.translated_text : null) ??
          (typeof record?.translatedText === 'string' ? record.translatedText : null) ??
          (typeof record?.translated_text === 'string' ? record.translated_text : null);
        const normalizedResult =
          translation && typeof translation === 'object'
            ? {
                ...translation,
                translatedText,
                supplier:
                  translation.supplier ??
                  record?.supplier ??
                  record?.translationSupplier ??
                  state.config.translationSupplier ??
                  null
              }
            : translation;

        try {
          updateRecentTweetTranslation({
            tweetId: record?.tweetId ?? tweetId,
            permalink: record?.permalink ?? message.permalink ?? null,
            translatedText,
            supplier: normalizedResult?.supplier ?? state.config.translationSupplier ?? null,
            recordId: record?.id ?? recordId ?? null
          });
        } catch (error) {
          console.warn('Failed to cache captured tweet translation:', error);
        }

        sendResponse({ ok: true, result: normalizedResult });
      } catch (error) {
        console.error('Failed to translate captured tweet:', error);
        sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    })();
    return true;
  }

  if (message.type === 'getStatus') {
    sendResponse({
      queueLength: state.queue.length,
      config: state.config,
      lastFlush: state.lastFlush,
      seenTweetIds: state.seenTweetIds.size
    });
    return true;
  }

  if (message.type === 'forceFlush') {
    if (!canPushToBackend()) {
      sendResponse({
        ok: false,
        error: state.config.enableBackendPush
          ? '后端地址未配置，无法推送。'
          : '推送开关未开启，当前仅本地保存。'
      });
      return true;
    }

    flushQueue('manual')
      .then(() => {
        sendResponse({ ok: true });
      })
      .catch((error) => {
        sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
      });
    return true;
  }

  if (message.type === 'getCapturedTweets') {
    sendResponse({
      tweets: state.recentTweets.slice(),
      queueLength: state.queue.length,
      lastFlush: state.lastFlush,
      config: state.config
    });
    return true;
  }

  if (message.type === 'clearCapturedTweets') {
    state.recentTweets = [];
    persistRecentTweets();

    if (message.clearQueue) {
      state.queue = [];
      state.seenTweetIds.clear();
      persistQueue();
      ensureFlushTimer();
    }

    sendResponse({ ok: true });
    return true;
  }

  if (message.type === 'fetchStoredRecords') {
    fetchStoredRecords({
      limit: message.limit,
      offset: message.offset,
      username: message.username,
      text: message.text
    })
      .then((result) => {
        sendResponse({ ok: true, ...result });
      })
      .catch((error) => {
        console.error('Failed to fetch stored records:', error);
        sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
      });
    return true;
  }

  if (message.type === 'deleteStoredRecord') {
    deleteStoredRecord(message.id, message.record)
      .then((status) => {
        sendResponse({ ok: true, status });
      })
      .catch((error) => {
        console.error('Failed to delete stored record:', error);
        sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
      });
    return true;
  }
});

loadConfig().catch((error) => {
  console.error('Failed to load configuration:', error);
  ensureFlushTimer();
});

chrome.action.onClicked.addListener((tab) => {
  console.log('Action icon clicked, attempting to open side panel for tab:', tab?.id);
  openSidePanelForTarget(tab).catch((error) => {
    console.error('Unhandled error while opening side panel:', error);
  });
});

chrome.runtime.onInstalled.addListener(() => {
  if (!chrome.sidePanel) {
    return;
  }
  setSidePanelBehavior();
  setSidePanelOptions({ path: 'sidepanel.html', enabled: true }).catch((error) => {
    console.warn('Unable to set default side panel options:', error);
  });
});

chrome.runtime.onStartup.addListener(() => {
  if (!chrome.sidePanel) {
    return;
  }
  setSidePanelBehavior();
  setSidePanelOptions({ path: 'sidepanel.html', enabled: true }).catch((error) => {
    console.warn('Unable to refresh side panel options on startup:', error);
  });
});
