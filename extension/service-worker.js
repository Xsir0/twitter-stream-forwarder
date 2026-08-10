import {
  createBridgeAdapter,
  DEFAULT_BRIDGE_ADAPTER,
  normalizeBridgeAdapterType
} from './bridge-adapters.js';

const DEFAULT_BATCH_SIZE = 10;
const DEFAULT_FLUSH_INTERVAL_MS = 10000;
const MAX_SEEN_IDS = 5000;
const DEFAULT_LOCAL_TWEET_LIMIT = 200;
const MAX_BRIDGE_HISTORY = 20;
const DEFAULT_CAPTURE_MAX_TWEETS = 80;
const DEFAULT_CAPTURE_MAX_DURATION_SEC = 180;
const DEFAULT_ENABLE_BACKEND_PUSH = true;
const DEFAULT_ENABLE_BROWSER_BRIDGE = false;
const DEFAULT_BRIDGE_TARGET_MODE = 'managed';
const MAX_FLUSH_RETRY_DELAY_MS = 5 * 60 * 1000;
const RELAY_ALARM_NAME = 'httpRelayTick';
const RELAY_POLL_INTERVAL_MINUTES = 0.5;
const DEBUGGER_PROTOCOL_VERSION = '1.3';

const DEFAULT_TRANSLATION_SUPPLIER = 'siliconflow';
const DEFAULT_TRANSLATION_BASE_URL = 'https://api.siliconflow.cn/v1/chat/completions';

const state = {
  queue: [],
  flushTimerId: null,
  flushFailureCount: 0,
  flushBackoffUntil: 0,
  config: {
    apiBaseUrl: '',
    backendUrl: '',
    enableBackendPush: DEFAULT_ENABLE_BACKEND_PUSH,
    batchSize: DEFAULT_BATCH_SIZE,
    flushIntervalMs: DEFAULT_FLUSH_INTERVAL_MS,
    localTweetLimit: DEFAULT_LOCAL_TWEET_LIMIT,
    enableBrowserBridge: DEFAULT_ENABLE_BROWSER_BRIDGE,
    bridgeAdapterType: DEFAULT_BRIDGE_ADAPTER,
    bridgeTargetMode: DEFAULT_BRIDGE_TARGET_MODE,
    bridgeHttpEndpoint: '',
    bridgeSharedToken: '',
    enableHttpRelaySync: false,
    relayHttpEndpoint: '',
    relaySharedToken: '',
    historyUrl: '',
    deleteUrlTemplate: '',
    translationSupplier: DEFAULT_TRANSLATION_SUPPLIER,
    translationBaseUrl: DEFAULT_TRANSLATION_BASE_URL,
    translationToken: ''
  },
  bridge: {
    lastCommandAt: null,
    lastCommandName: null,
    lastError: null,
    managedTabId: null,
    adapterType: DEFAULT_BRIDGE_ADAPTER,
    adapter: null,
    history: [],
    lastSmokeTest: null
  },
  relay: createDefaultRelayState(),
  captureJob: createDefaultCaptureJobState(),
  captureExport: createDefaultCaptureExportState(),
  seenTweetIds: new Set(),
  lastFlush: null,
  recentTweets: []
};

function notifyCapturedTweetsUpdated(reason) {
  chrome.runtime.sendMessage({
    type: 'capturedTweetsUpdated',
    reason
  }).catch(() => {});
}

function notifyCaptureJobUpdated(reason) {
  chrome.runtime.sendMessage({
    type: 'captureJobUpdated',
    reason,
    job: snapshotCaptureJob()
  }).catch(() => {});
}

function createDefaultCaptureJobState() {
  return {
    jobId: null,
    status: 'idle',
    surface: null,
    targetUrl: null,
    tabId: null,
    startedAt: null,
    updatedAt: null,
    maxTweets: DEFAULT_CAPTURE_MAX_TWEETS,
    maxDurationSec: DEFAULT_CAPTURE_MAX_DURATION_SEC,
    capturedCount: 0,
    scrollCount: 0,
    idleStreak: 0,
    bottomStreak: 0,
    lastProgressAt: null,
    lastError: null,
    completionReason: null,
    pageUrl: null,
    pageTitle: null,
    exportOnComplete: false,
    exportReady: false,
    exportTweetCount: 0
  };
}

function createDefaultCaptureExportState() {
  return {
    jobId: null,
    surface: null,
    startedAt: null,
    completedAt: null,
    status: 'idle',
    error: null,
    tweets: [],
    tweetKeys: new Set()
  };
}

function createDefaultRelayState() {
  return {
    enabled: false,
    endpoint: null,
    lastSyncAt: null,
    lastSyncReason: null,
    lastSyncError: null,
    lastPollAt: null,
    lastCommandId: null,
    lastCommandType: null,
    lastCommandResultAt: null,
    lastCommandError: null
  };
}

function normalizeCaptureJobStatus(value) {
  return [
    'idle',
    'starting',
    'running',
    'paused',
    'stopping',
    'completed',
    'stopped',
    'error',
    'interrupted'
  ].includes(value)
    ? value
    : 'idle';
}

function normalizeCaptureSurface(value) {
  return value === 'bookmarks' ? 'bookmarks' : 'home';
}

function normalizeStoredCaptureJob(raw) {
  const base = createDefaultCaptureJobState();
  if (!raw || typeof raw !== 'object') {
    return base;
  }

  const job = {
    ...base,
    ...raw,
    status: normalizeCaptureJobStatus(raw.status),
    surface: raw.surface ? normalizeCaptureSurface(raw.surface) : null
  };

  if (['starting', 'running', 'paused', 'stopping'].includes(job.status)) {
    job.status = 'interrupted';
    job.lastError = job.lastError || 'Service worker restarted during auto capture';
    job.completionReason = job.completionReason || 'service_worker_restarted';
    job.updatedAt = new Date().toISOString();
  }

  return job;
}

function snapshotCaptureJob() {
  return { ...state.captureJob };
}

function normalizeTweetId(rawTweetId) {
  if (rawTweetId == null) {
    return null;
  }
  const value = String(rawTweetId).trim();
  return value || null;
}

function getStructuredCompletenessScore(value, depth = 0) {
  if (value === null || value === undefined || depth > 6) {
    return 0;
  }
  if (typeof value === 'string') {
    if (!value.trim()) {
      return 0;
    }
    return value.startsWith('blob:') ? 0.5 : 1 + Math.min(value.length, 200) / 200;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return 1;
  }
  if (Array.isArray(value)) {
    return value.length * 4 + value.reduce(
      (score, item) => score + getStructuredCompletenessScore(item, depth + 1),
      0
    );
  }
  if (typeof value === 'object') {
    return Object.entries(value).reduce(
      (score, [key, item]) =>
        score +
        (item === null || item === undefined ? 0 : 1) +
        (/^(?:poster|playbackUrl)$/i.test(key) ? 2 : 0) +
        getStructuredCompletenessScore(item, depth + 1),
      0
    );
  }
  return 0;
}

function getTweetCompletenessScore(tweet) {
  if (!tweet || typeof tweet !== 'object') {
    return 0;
  }
  const textLength = Math.min(2000, tweet.content?.text?.length || 0);
  const htmlLength = Math.min(4000, tweet.content?.html?.length || 0);
  return (
    textLength +
    htmlLength / 4 +
    getStructuredCompletenessScore(tweet.media) * 100 +
    getStructuredCompletenessScore(tweet.quotedTweet) * 50 +
    getStructuredCompletenessScore(tweet.author) * 2
  );
}

function chooseLongerText(existing, incoming) {
  const existingText = typeof existing === 'string' ? existing : '';
  const incomingText = typeof incoming === 'string' ? incoming : '';
  return incomingText.length > existingText.length ? incoming : existing || incoming || null;
}

function mergeNonEmptyObjects(existing, incoming) {
  const merged = { ...(existing || {}) };
  Object.entries(incoming || {}).forEach(([key, value]) => {
    if (value !== null && value !== undefined && value !== '') {
      merged[key] = value;
    }
  });
  return Object.keys(merged).length > 0 ? merged : null;
}

function mergeMetricObjects(existing, incoming) {
  const merged = { ...(existing || {}) };
  Object.entries(incoming || {}).forEach(([key, value]) => {
    if (Number.isFinite(value)) {
      const current = merged[key];
      merged[key] = Number.isFinite(current) ? Math.max(current, value) : value;
    }
  });
  return Object.keys(merged).length > 0 ? merged : null;
}

function mergeTweetRecords(existing, incoming) {
  if (!existing) {
    return incoming;
  }
  if (!incoming) {
    return existing;
  }

  const existingMediaScore = getStructuredCompletenessScore(existing.media);
  const incomingMediaScore = getStructuredCompletenessScore(incoming.media);
  const existingQuoteScore = getStructuredCompletenessScore(existing.quotedTweet);
  const incomingQuoteScore = getStructuredCompletenessScore(incoming.quotedTweet);

  return {
    ...existing,
    ...incoming,
    permalink: incoming.permalink || existing.permalink || null,
    capturedAt: existing.capturedAt || incoming.capturedAt || null,
    author: mergeNonEmptyObjects(existing.author, incoming.author),
    content: {
      text: chooseLongerText(existing.content?.text, incoming.content?.text),
      html: chooseLongerText(existing.content?.html, incoming.content?.html)
    },
    createdAt: incoming.createdAt || existing.createdAt || null,
    language: incoming.language || existing.language || null,
    metrics: mergeMetricObjects(existing.metrics, incoming.metrics),
    media: incomingMediaScore > existingMediaScore ? incoming.media : existing.media,
    quotedTweet:
      incomingQuoteScore > existingQuoteScore ? incoming.quotedTweet : existing.quotedTweet,
    context: mergeNonEmptyObjects(existing.context, incoming.context),
    recordedAt: existing.recordedAt || incoming.recordedAt || null
  };
}

function findTweetIndexByIdentifiers(tweets, tweetId, permalink) {
  const normalizedId = normalizeTweetId(tweetId);
  const normalizedPermalink = typeof permalink === 'string' ? permalink.trim() : null;
  return tweets.findIndex((tweet) => {
    const existingId = normalizeTweetId(tweet?.tweetId);
    if (normalizedId && existingId === normalizedId) {
      return true;
    }
    const existingPermalink =
      typeof tweet?.permalink === 'string' ? tweet.permalink.trim() : null;
    return Boolean(
      normalizedPermalink && existingPermalink && existingPermalink === normalizedPermalink
    );
  });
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
    enableBrowserBridge: DEFAULT_ENABLE_BROWSER_BRIDGE,
    bridgeAdapterType: DEFAULT_BRIDGE_ADAPTER,
    bridgeTargetMode: DEFAULT_BRIDGE_TARGET_MODE,
    bridgeHttpEndpoint: '',
    bridgeSharedToken: '',
    enableHttpRelaySync: false,
    relayHttpEndpoint: '',
    relaySharedToken: '',
    historyUrl: '',
    deleteUrlTemplate: '',
    translationSupplier: DEFAULT_TRANSLATION_SUPPLIER,
    translationBaseUrl: DEFAULT_TRANSLATION_BASE_URL,
    translationToken: '',
    captureJob: null,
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
    enableBrowserBridge: normalizeBoolean(
      stored.enableBrowserBridge,
      DEFAULT_ENABLE_BROWSER_BRIDGE
    ),
    bridgeAdapterType: normalizeBridgeAdapterType(stored.bridgeAdapterType),
    bridgeTargetMode: normalizeBridgeTargetMode(stored.bridgeTargetMode),
    bridgeHttpEndpoint:
      typeof stored.bridgeHttpEndpoint === 'string' ? stored.bridgeHttpEndpoint.trim() : '',
    bridgeSharedToken:
      typeof stored.bridgeSharedToken === 'string' ? stored.bridgeSharedToken.trim() : '',
    enableHttpRelaySync: normalizeBoolean(stored.enableHttpRelaySync, false),
    relayHttpEndpoint:
      typeof stored.relayHttpEndpoint === 'string'
        ? stored.relayHttpEndpoint.trim().replace(/\/*$/, '')
        : '',
    relaySharedToken:
      typeof stored.relaySharedToken === 'string' ? stored.relaySharedToken.trim() : '',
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
  state.captureJob = normalizeStoredCaptureJob(stored.captureJob);

  ensureFlushTimer();
  refreshBridgeAdapter();
  refreshRelayAlarm();
  if (isHttpRelayEnabled()) {
    syncRelaySnapshot('configLoaded').catch((error) => {
      console.warn('Failed to sync relay snapshot after config load:', error);
    });
    pollRelayCommands().catch((error) => {
      console.warn('Failed to poll relay commands after config load:', error);
    });
  }
}

function normalizePositiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeNonNegativeInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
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

function getRelayEndpoint() {
  if (typeof state.config.relayHttpEndpoint !== 'string') {
    return '';
  }
  return state.config.relayHttpEndpoint.trim().replace(/\/*$/, '');
}

function isHttpRelayEnabled() {
  return normalizeBoolean(state.config.enableHttpRelaySync, false) && Boolean(getRelayEndpoint());
}

function applyStoredRelayConfigPatch(stored) {
  state.config.enableHttpRelaySync = normalizeBoolean(
    stored?.enableHttpRelaySync,
    state.config.enableHttpRelaySync
  );
  state.config.relayHttpEndpoint =
    typeof stored?.relayHttpEndpoint === 'string'
      ? stored.relayHttpEndpoint.trim().replace(/\/*$/, '')
      : state.config.relayHttpEndpoint;
  state.config.relaySharedToken =
    typeof stored?.relaySharedToken === 'string'
      ? stored.relaySharedToken.trim()
      : state.config.relaySharedToken;
}

async function reloadRelayConfigFromStorage() {
  const stored = await chrome.storage.local.get({
    enableHttpRelaySync: state.config.enableHttpRelaySync,
    relayHttpEndpoint: state.config.relayHttpEndpoint,
    relaySharedToken: state.config.relaySharedToken
  });
  applyStoredRelayConfigPatch(stored);
  refreshRelayAlarm();
  updateRelayState({});
  return isHttpRelayEnabled();
}

function snapshotRelayStatus() {
  return {
    ...state.relay,
    enabled: isHttpRelayEnabled(),
    endpoint: getRelayEndpoint() || null
  };
}

function updateRelayState(patch) {
  state.relay = {
    ...state.relay,
    ...patch,
    enabled: isHttpRelayEnabled(),
    endpoint: getRelayEndpoint() || null
  };
}

function buildRelayHeaders(json = false) {
  const headers = {
    Accept: 'application/json'
  };
  if (json) {
    headers['Content-Type'] = 'application/json';
  }
  if (typeof state.config.relaySharedToken === 'string' && state.config.relaySharedToken.trim()) {
    headers.Authorization = `Bearer ${state.config.relaySharedToken.trim()}`;
  }
  return headers;
}

async function relayRequest(path, options = {}) {
  if (!isHttpRelayEnabled()) {
    throw new Error('HTTP relay 未启用');
  }

  const endpoint = getRelayEndpoint();
  const response = await fetch(`${endpoint}${path}`, {
    method: options.method || 'GET',
    headers: {
      ...buildRelayHeaders(false),
      ...(options.headers || {})
    },
    body: options.body
  });

  const contentType = response.headers.get('content-type') || '';
  const payload = contentType.includes('application/json')
    ? await response.json().catch(() => null)
    : await response.text().catch(() => '');

  if (!response.ok) {
    const message =
      (payload && typeof payload === 'object' && payload.error) ||
      (typeof payload === 'string' && payload) ||
      `HTTP relay request failed with status ${response.status}`;
    throw new Error(message);
  }

  return payload;
}

function inferRelayTweetSurface(tweet) {
  const context = tweet?.context && typeof tweet.context === 'object' ? tweet.context : null;
  const explicitSurface =
    typeof context?.surface === 'string' && context.surface.trim() ? context.surface.trim() : null;
  if (explicitSurface) {
    return explicitSurface;
  }

  const pageUrl =
    typeof context?.pageUrl === 'string' && context.pageUrl.trim() ? context.pageUrl.trim() : '';
  if (pageUrl.includes('/i/bookmarks')) {
    return 'bookmarks';
  }
  if (pageUrl.includes('/home')) {
    return 'home';
  }
  return null;
}

function buildRelayTweetRecord(tweet) {
  const context = tweet?.context && typeof tweet.context === 'object' ? { ...tweet.context } : {};
  const surface = inferRelayTweetSurface(tweet);
  if (surface && !context.surface) {
    context.surface = surface;
  }

  return {
    ...tweet,
    context,
    surface: surface || null,
    jobId: typeof context.jobId === 'string' ? context.jobId : null,
    pageUrl: typeof context.pageUrl === 'string' ? context.pageUrl : null
  };
}

async function buildRelaySyncPayload(reason) {
  return {
    syncedAt: new Date().toISOString(),
    reason,
    bridge: await getBrowserBridgeStatusCore(),
    captureJob: snapshotCaptureJob(),
    stats: {
      queueLength: state.queue.length,
      recentTweetCount: state.recentTweets.length,
      lastFlush: state.lastFlush
    },
    recentTweets: state.recentTweets.map(buildRelayTweetRecord)
  };
}

async function syncRelaySnapshot(reason = 'manual') {
  if (!isHttpRelayEnabled()) {
    return null;
  }

  const payload = await buildRelaySyncPayload(reason);
  const response = await relayRequest('/extension/sync', {
    method: 'POST',
    headers: buildRelayHeaders(true),
    body: JSON.stringify(payload)
  });

  updateRelayState({
    lastSyncAt: new Date().toISOString(),
    lastSyncReason: reason,
    lastSyncError: null
  });

  return response;
}

function refreshRelayAlarm() {
  if (!chrome.alarms) {
    return;
  }

  if (isHttpRelayEnabled()) {
    chrome.alarms.create(RELAY_ALARM_NAME, {
      periodInMinutes: RELAY_POLL_INTERVAL_MINUTES
    });
    return;
  }

  chrome.alarms.clear(RELAY_ALARM_NAME).catch(() => {});
}

async function executeRelayCommand(record) {
  if (!record || typeof record !== 'object') {
    throw new Error('Invalid relay command payload');
  }

  if (record.type === 'bridge') {
    const bridgeCommand =
      record.command && typeof record.command === 'object'
        ? record.command
        : record.payload?.command && typeof record.payload.command === 'object'
          ? record.payload.command
          : null;
    if (!bridgeCommand) {
      throw new Error('Relay bridge command payload missing');
    }
    const result = await executeBridgeCommandCore(bridgeCommand);
    recordBridgeHistory(bridgeCommand, true, result, null);
    return {
      kind: 'bridge',
      result
    };
  }

  if (record.type === 'capture') {
    const action =
      typeof record.action === 'string'
        ? record.action
        : typeof record.payload?.action === 'string'
          ? record.payload.action
          : null;
    switch (action) {
      case 'start':
        return {
          kind: 'capture',
          job: await startCaptureJob(record.params || record.payload || {})
        };
      case 'pause':
        return {
          kind: 'capture',
          job: await pauseCaptureJob()
        };
      case 'resume':
        return {
          kind: 'capture',
          job: await resumeCaptureJob()
        };
      case 'stop':
        return {
          kind: 'capture',
          job: await stopCaptureJob(
            typeof record.reason === 'string'
              ? record.reason
              : typeof record.payload?.reason === 'string'
                ? record.payload.reason
                : 'http_relay_stop'
          )
        };
      default:
        throw new Error(`Unsupported relay capture action: ${action}`);
    }
  }

  if (record.type === 'sync_capture') {
    return runSyncCaptureCommand(record);
  }

  throw new Error(`Unsupported relay command type: ${record.type}`);
}

async function pollRelayCommands() {
  if (!isHttpRelayEnabled()) {
    return null;
  }

  updateRelayState({
    lastPollAt: new Date().toISOString()
  });

  const response = await relayRequest('/extension/commands/next');
  const command = response?.command ?? null;
  if (!command) {
    return null;
  }

  updateRelayState({
    lastCommandId: command.id || null,
    lastCommandType: command.type || null,
    lastCommandError: null
  });

  try {
    const result = await executeRelayCommand(command);
    await relayRequest(`/extension/commands/${encodeURIComponent(command.id)}/result`, {
      method: 'POST',
      headers: buildRelayHeaders(true),
      body: JSON.stringify({
        ok: true,
        result
      })
    });
    updateRelayState({
      lastCommandResultAt: new Date().toISOString(),
      lastCommandError: null
    });
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await relayRequest(`/extension/commands/${encodeURIComponent(command.id)}/result`, {
      method: 'POST',
      headers: buildRelayHeaders(true),
      body: JSON.stringify({
        ok: false,
        error: message
      })
    }).catch(() => {});
    updateRelayState({
      lastCommandResultAt: new Date().toISOString(),
      lastCommandError: message
    });
    throw error;
  }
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

function normalizeBridgeTargetMode(value) {
  return value === 'active' ? 'active' : DEFAULT_BRIDGE_TARGET_MODE;
}

function isBrowserBridgeEnabled() {
  return Boolean(state.config.enableBrowserBridge);
}

function ensureBrowserBridgeEnabled() {
  if (!isBrowserBridgeEnabled()) {
    throw new Error('Browser Bridge 未启用，请先在设置页开启。');
  }
}

function refreshBridgeAdapter() {
  const adapterType = normalizeBridgeAdapterType(state.config.bridgeAdapterType);
  state.config.bridgeAdapterType = adapterType;
  state.bridge.adapterType = adapterType;
  state.bridge.adapter = createBridgeAdapter({
    type: adapterType,
    executor: executeBridgeCommandCore,
    statusProvider: getBrowserBridgeStatusCore,
    httpConfig: {
      endpoint: state.config.bridgeHttpEndpoint,
      token: state.config.bridgeSharedToken
    }
  });
}

function getBridgeAdapter() {
  if (!state.bridge.adapter) {
    refreshBridgeAdapter();
  }
  return state.bridge.adapter;
}

function persistCaptureJob() {
  chrome.storage.local.set({ captureJob: state.captureJob }).catch((error) => {
    console.error('Failed to persist capture job state:', error);
  });
}

function updateCaptureJob(patch, reason) {
  state.captureJob = {
    ...state.captureJob,
    ...patch,
    updatedAt: new Date().toISOString()
  };
  persistCaptureJob();
  notifyCaptureJobUpdated(reason);
  syncRelaySnapshot(`captureJob:${reason}`).catch((error) => {
    updateRelayState({
      lastSyncError: error instanceof Error ? error.message : String(error)
    });
  });
}

function resolveCaptureTargetUrl(surface) {
  return surface === 'bookmarks' ? 'https://x.com/i/bookmarks' : 'https://x.com/home';
}

function ensureLocalCaptureSupport() {
  ensureBrowserBridgeEnabled();
  if (state.bridge.adapterType !== 'local') {
    throw new Error('自动采集目前只支持 local adapter');
  }
}

function resetCaptureExport(job) {
  if (!job?.exportOnComplete) {
    state.captureExport = createDefaultCaptureExportState();
    return;
  }

  state.captureExport = {
    ...createDefaultCaptureExportState(),
    jobId: job.jobId,
    surface: job.surface,
    startedAt: job.startedAt,
    status: 'running'
  };
}

function getCaptureExportKey(tweet) {
  const tweetId = normalizeTweetId(tweet?.tweetId);
  if (tweetId) {
    return `id:${tweetId}`;
  }
  const permalink = typeof tweet?.permalink === 'string' ? tweet.permalink.trim() : '';
  return permalink ? `url:${permalink}` : null;
}

function appendCaptureExportTweets(rawTweets, context) {
  if (
    !state.captureJob.exportOnComplete ||
    !state.captureJob.jobId ||
    state.captureExport.jobId !== state.captureJob.jobId ||
    context?.jobId !== state.captureJob.jobId ||
    !Array.isArray(rawTweets) ||
    rawTweets.length === 0
  ) {
    return 0;
  }

  const recordedAt = new Date().toISOString();
  let appended = 0;
  for (const rawTweet of rawTweets) {
    const key = getCaptureExportKey(rawTweet);
    if (!key) {
      continue;
    }

    if (state.captureExport.tweetKeys.has(key)) {
      const existingIndex = state.captureExport.tweets.findIndex(
        (tweet) => getCaptureExportKey(tweet) === key
      );
      if (existingIndex >= 0) {
        const existing = state.captureExport.tweets[existingIndex];
        const merged = mergeTweetRecords(existing, {
          ...rawTweet,
          context: { ...context }
        });
        if (getTweetCompletenessScore(merged) > getTweetCompletenessScore(existing)) {
          state.captureExport.tweets[existingIndex] = merged;
        }
      }
      continue;
    }

    if (
      state.captureJob.maxTweets > 0 &&
      state.captureExport.tweets.length >= state.captureJob.maxTweets
    ) {
      break;
    }

    const normalizedTweetId = normalizeTweetId(rawTweet?.tweetId);
    state.captureExport.tweetKeys.add(key);
    state.captureExport.tweets.push({
      ...rawTweet,
      tweetId: normalizedTweetId,
      context: { ...context },
      recordedAt
    });
    appended += 1;
  }

  return appended;
}

function getCaptureExportTweets(jobId) {
  const requestedJobId = typeof jobId === 'string' && jobId.trim() ? jobId.trim() : state.captureJob.jobId;
  if (!requestedJobId || requestedJobId !== state.captureExport.jobId) {
    throw new Error('当前没有可导出的 Bookmarks 采集结果');
  }

  return state.captureExport.tweets.slice();
}

function getCurrentBookmarkTweets() {
  return state.recentTweets.filter((tweet) => inferRelayTweetSurface(tweet) === 'bookmarks');
}

async function sendCaptureCommandToTab(tabId, payload, attempts = 8) {
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await chrome.tabs.sendMessage(tabId, payload);
    } catch (error) {
      lastError = error;
      await delay(350);
    }
  }

  throw new Error(
    `Failed to send capture command to tab ${tabId}: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`
  );
}

async function startCaptureJob(options = {}) {
  ensureLocalCaptureSupport();

  if (['starting', 'running', 'paused', 'stopping'].includes(state.captureJob.status)) {
    throw new Error('已有自动采集任务在运行，请先停止当前任务');
  }

  const surface = normalizeCaptureSurface(options.surface);
  const exportOnComplete = Boolean(options.exportOnComplete);
  const maxTweets = exportOnComplete
    ? normalizeNonNegativeInt(options.maxTweets, 0)
    : normalizePositiveInt(options.maxTweets, DEFAULT_CAPTURE_MAX_TWEETS);
  const maxDurationSec = exportOnComplete
    ? normalizeNonNegativeInt(options.maxDurationSec, 0)
    : normalizePositiveInt(options.maxDurationSec, DEFAULT_CAPTURE_MAX_DURATION_SEC);
  const targetUrl = resolveCaptureTargetUrl(surface);
  const navigateResult = await runBridgeCommand({
    command: 'navigate',
    params: { url: targetUrl },
    targetMode: 'managed'
  });
  const tabId = navigateResult?.tab?.id;
  if (!Number.isFinite(tabId)) {
    throw new Error('无法创建自动采集托管标签页');
  }

  await waitForTabComplete(tabId, 12000).catch(() => null);

  const now = new Date().toISOString();
  state.captureJob = {
    ...createDefaultCaptureJobState(),
    jobId: `capture-${surface}-${Date.now()}`,
    status: 'starting',
    surface,
    targetUrl,
    tabId,
    startedAt: now,
    updatedAt: now,
    maxTweets,
    maxDurationSec,
    pageUrl: navigateResult?.tab?.url || targetUrl,
    pageTitle: navigateResult?.tab?.title || null,
    exportOnComplete,
    exportReady: false,
    exportTweetCount: 0
  };
  resetCaptureExport(state.captureJob);
  persistCaptureJob();
  notifyCaptureJobUpdated('captureJobStarting');

  await sendCaptureCommandToTab(tabId, {
    type: 'captureJobStart',
    jobId: state.captureJob.jobId,
    surface,
    maxTweets,
    maxDurationSec,
    exportOnComplete
  });

  updateCaptureJob(
    {
      status: 'running',
      lastError: null,
      completionReason: null
    },
    'captureJobRunning'
  );

  return snapshotCaptureJob();
}

async function pauseCaptureJob() {
  ensureLocalCaptureSupport();
  if (state.captureJob.status !== 'running' || !Number.isFinite(state.captureJob.tabId)) {
    throw new Error('当前没有可暂停的自动采集任务');
  }

  await sendCaptureCommandToTab(state.captureJob.tabId, {
    type: 'captureJobControl',
    action: 'pause',
    jobId: state.captureJob.jobId
  });

  updateCaptureJob({ status: 'paused' }, 'captureJobPaused');
  return snapshotCaptureJob();
}

async function resumeCaptureJob() {
  ensureLocalCaptureSupport();
  if (state.captureJob.status !== 'paused' || !Number.isFinite(state.captureJob.tabId)) {
    throw new Error('当前没有可恢复的自动采集任务');
  }

  await sendCaptureCommandToTab(state.captureJob.tabId, {
    type: 'captureJobControl',
    action: 'resume',
    jobId: state.captureJob.jobId
  });

  updateCaptureJob({ status: 'running' }, 'captureJobResumed');
  return snapshotCaptureJob();
}

async function stopCaptureJob(reason = 'manual_stop') {
  if (!state.captureJob.jobId) {
    return snapshotCaptureJob();
  }

  const current = snapshotCaptureJob();
  updateCaptureJob({ status: 'stopping', completionReason: reason }, 'captureJobStopping');

  if (Number.isFinite(current.tabId)) {
    await sendCaptureCommandToTab(current.tabId, {
      type: 'captureJobControl',
      action: 'stop',
      jobId: current.jobId,
      reason
    }).catch(() => {});
  }

  updateCaptureJob(
    {
      status: 'stopped',
      completionReason: reason,
      exportReady: Boolean(state.captureJob.exportOnComplete && reason === 'max_tweets_reached'),
      exportTweetCount:
        state.captureExport.jobId === current.jobId
          ? state.captureExport.tweets.length
          : state.captureJob.exportTweetCount
    },
    'captureJobStopped'
  );
  return snapshotCaptureJob();
}

function normalizeSyncCaptureTimeoutSec(value, fallback = 20) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(120, Math.max(5, parsed));
}

function normalizeSyncCaptureRequest(record) {
  const payload = record && typeof record === 'object' ? record : {};
  const sourceType =
    typeof payload.sourceType === 'string' && payload.sourceType.trim()
      ? payload.sourceType.trim()
      : '';
  const url = typeof payload.url === 'string' ? payload.url.trim() : '';
  const options = payload.options && typeof payload.options === 'object' ? payload.options : {};
  return {
    requestId:
      typeof payload.id === 'string' && payload.id.trim()
        ? payload.id.trim()
        : `sync-${sourceType || 'capture'}-${Date.now()}`,
    sourceType,
    url,
    timeoutSec: normalizeSyncCaptureTimeoutSec(payload.timeoutSec, 20),
    options
  };
}

async function runSyncCaptureCommand(record) {
  ensureLocalCaptureSupport();

  const request = normalizeSyncCaptureRequest(record);
  if (!request.sourceType) {
    throw new Error('Missing sync capture sourceType');
  }
  if (!request.url) {
    throw new Error('Missing sync capture url');
  }

  const navigateResult = await runBridgeCommand({
    command: 'navigate',
    params: { url: request.url },
    targetMode: 'managed'
  });

  const tabId = navigateResult?.tab?.id;
  if (!Number.isFinite(tabId)) {
    throw new Error('无法创建同步抓取托管标签页');
  }

  await waitForTabComplete(tabId, 12000).catch(() => null);
  await delay(1200);

  const response = await sendCaptureCommandToTab(
    tabId,
    {
      type: 'syncCapturePage',
      requestId: request.requestId,
      sourceType: request.sourceType,
      url: request.url,
      timeoutSec: request.timeoutSec,
      options: request.options
    },
    12
  );

  if (!response || typeof response !== 'object') {
    throw new Error('同步抓取未返回有效结果');
  }
  if (!response.ok) {
    throw new Error(
      typeof response.error === 'string' && response.error
        ? response.error
        : '同步抓取内容脚本执行失败'
    );
  }

  return {
    kind: 'sync_capture',
    payload:
      response.result && typeof response.result === 'object'
        ? response.result
        : {
            ok: false,
            status: 'failed',
            sourceType: request.sourceType,
            requestId: request.requestId,
            url: request.url,
            error: '同步抓取结果缺失'
          }
  };
}

function applyCaptureJobProgress(message, sender) {
  if (!message?.jobId || message.jobId !== state.captureJob.jobId) {
    return;
  }

  updateCaptureJob(
    {
      status: message.status === 'paused' ? 'paused' : state.captureJob.status,
      tabId: sender.tab?.id ?? state.captureJob.tabId,
      scrollCount: Number.isFinite(message.scrollCount)
        ? message.scrollCount
        : state.captureJob.scrollCount,
      idleStreak: Number.isFinite(message.idleStreak)
        ? message.idleStreak
        : state.captureJob.idleStreak,
      bottomStreak: Number.isFinite(message.bottomStreak)
        ? message.bottomStreak
        : state.captureJob.bottomStreak,
      lastProgressAt: new Date().toISOString(),
      pageUrl: typeof message.pageUrl === 'string' ? message.pageUrl : state.captureJob.pageUrl,
      pageTitle:
        typeof message.pageTitle === 'string' ? message.pageTitle : state.captureJob.pageTitle
    },
    'captureJobProgress'
  );
}

function finalizeCaptureJob(message, sender) {
  if (!message?.jobId || message.jobId !== state.captureJob.jobId) {
    return;
  }

  const status = normalizeCaptureJobStatus(message.status);
  const completionReason =
    typeof message.reason === 'string' ? message.reason : state.captureJob.completionReason;
  const exportReady = Boolean(
    state.captureJob.exportOnComplete &&
      (status === 'completed' || completionReason === 'max_tweets_reached')
  );
  if (state.captureExport.jobId === state.captureJob.jobId) {
    state.captureExport.status = status;
    state.captureExport.completedAt = new Date().toISOString();
    state.captureExport.error = typeof message.error === 'string' ? message.error : null;
  }

  updateCaptureJob(
    {
      status,
      tabId: sender.tab?.id ?? state.captureJob.tabId,
      completionReason,
      lastError: typeof message.error === 'string' ? message.error : state.captureJob.lastError,
      scrollCount: Number.isFinite(message.scrollCount)
        ? message.scrollCount
        : state.captureJob.scrollCount,
      idleStreak: Number.isFinite(message.idleStreak)
        ? message.idleStreak
        : state.captureJob.idleStreak,
      bottomStreak: Number.isFinite(message.bottomStreak)
        ? message.bottomStreak
        : state.captureJob.bottomStreak,
      lastProgressAt: new Date().toISOString(),
      pageUrl: typeof message.pageUrl === 'string' ? message.pageUrl : state.captureJob.pageUrl,
      pageTitle:
        typeof message.pageTitle === 'string' ? message.pageTitle : state.captureJob.pageTitle,
      exportReady,
      exportTweetCount:
        state.captureExport.jobId === state.captureJob.jobId
          ? state.captureExport.tweets.length
          : state.captureJob.exportTweetCount
    },
    'captureJobFinished'
  );
}

function summarizeBridgeHistoryResult(command, result) {
  switch (command?.command) {
    case 'navigate':
      return result?.tab?.url || '已导航';
    case 'tabs':
      return `标签页 ${Array.isArray(result?.tabs) ? result.tabs.length : 0} 个`;
    case 'cookies':
      return `Cookies ${Array.isArray(result?.cookies) ? result.cookies.length : 0} 个`;
    case 'exec':
      return result?.evaluation?.description || JSON.stringify(result?.evaluation?.value ?? null);
    case 'screenshot':
      return result?.contentType || '截图完成';
    default:
      return '执行完成';
  }
}

function recordBridgeHistory(command, success, result = null, errorMessage = null) {
  const targetMode = normalizeBridgeTargetMode(
    command?.targetMode || (command?.useActiveTab ? 'active' : state.config.bridgeTargetMode)
  );
  const entry = {
    at: new Date().toISOString(),
    command: command?.command || 'unknown',
    success: Boolean(success),
    targetMode,
    summary: success ? summarizeBridgeHistoryResult(command, result) : errorMessage || '执行失败',
    error: success ? null : errorMessage || '执行失败'
  };

  state.bridge.history.unshift(entry);
  if (state.bridge.history.length > MAX_BRIDGE_HISTORY) {
    state.bridge.history.length = MAX_BRIDGE_HISTORY;
  }
}

function clearBridgeDiagnostics() {
  state.bridge.history = [];
  state.bridge.lastCommandAt = null;
  state.bridge.lastCommandName = null;
  state.bridge.lastError = null;
  state.bridge.lastSmokeTest = null;
}

function resolveBackendEndpoint(relativePath) {
  const base = state.config.apiBaseUrl;
  if (!base) {
    throw new Error('Backend URL not configured');
  }
  return buildApiUrl(base, relativePath);
}

async function fetchWithTimeout(targetUrl, options = {}, timeoutMs = 5000) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timeoutId =
    controller !== null
      ? setTimeout(() => {
          controller.abort();
        }, timeoutMs)
      : null;

  try {
    return await fetch(targetUrl, {
      ...options,
      signal: controller?.signal
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error(`Request timed out after ${timeoutMs}ms`);
    }
    throw error;
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
  }
}

async function fetchTranslationConfigFromBackend() {
  const targetUrl = resolveBackendEndpoint('/translation/config');
  const response = await fetchWithTimeout(targetUrl, {
    method: 'GET',
    headers: {
      Accept: 'application/json'
    }
  }, 5000);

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

  const response = await fetchWithTimeout(targetUrl, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  }, 5000);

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

function resetFlushBackoff() {
  state.flushFailureCount = 0;
  state.flushBackoffUntil = 0;
}

function computeFlushRetryDelayMs() {
  const baseDelay = normalizePositiveInt(state.config.flushIntervalMs, DEFAULT_FLUSH_INTERVAL_MS);
  const exponent = Math.max(0, state.flushFailureCount - 1);
  return Math.min(MAX_FLUSH_RETRY_DELAY_MS, baseDelay * 2 ** exponent);
}

function ensureFlushTimer() {
  if (state.flushTimerId !== null) {
    clearTimeout(state.flushTimerId);
    state.flushTimerId = null;
  }

  if (!canPushToBackend() || state.queue.length === 0) {
    return;
  }

  const backoffDelay = Math.max(0, state.flushBackoffUntil - Date.now());
  const delayMs = Math.max(
    normalizePositiveInt(state.config.flushIntervalMs, DEFAULT_FLUSH_INTERVAL_MS),
    backoffDelay
  );

  state.flushTimerId = setTimeout(() => {
    state.flushTimerId = null;
    flushQueue('timer');
  }, delayMs);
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

async function getTabIfExists(tabId) {
  if (!Number.isFinite(tabId)) {
    return null;
  }
  try {
    return await chrome.tabs.get(Number(tabId));
  } catch (error) {
    return null;
  }
}

function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function waitForTabComplete(tabId, timeoutMs = 12000) {
  if (!Number.isFinite(tabId)) {
    throw new Error('Missing tab id');
  }

  const existingTab = await getTabIfExists(tabId);
  if (existingTab?.status === 'complete') {
    return existingTab;
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let timerId = null;

    const cleanup = () => {
      if (timerId !== null) {
        clearTimeout(timerId);
      }
      chrome.tabs.onUpdated.removeListener(handleUpdated);
      chrome.tabs.onRemoved.removeListener(handleRemoved);
    };

    const finalizeResolve = (value) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve(value);
    };

    const finalizeReject = (error) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(error);
    };

    const handleUpdated = (updatedTabId, changeInfo, tab) => {
      if (updatedTabId !== tabId) {
        return;
      }
      if (changeInfo?.status === 'complete') {
        finalizeResolve(tab);
      }
    };

    const handleRemoved = (removedTabId) => {
      if (removedTabId === tabId) {
        finalizeReject(new Error(`Tab ${tabId} was closed before navigation completed`));
      }
    };

    chrome.tabs.onUpdated.addListener(handleUpdated);
    chrome.tabs.onRemoved.addListener(handleRemoved);
    timerId = setTimeout(() => {
      finalizeReject(new Error(`Timed out waiting for tab ${tabId} to finish loading`));
    }, timeoutMs);
  });
}

function rememberManagedBridgeTab(tabId) {
  state.bridge.managedTabId = Number.isFinite(tabId) ? Number(tabId) : null;
}

async function getActiveBrowserTab() {
  const tabs = await chrome.tabs.query({
    active: true,
    lastFocusedWindow: true
  });
  return tabs[0] ?? null;
}

async function resolveBridgeTargetTab(command) {
  ensureBrowserBridgeEnabled();
  const targetTabId = Number.isFinite(command?.targetTabId) ? Number(command.targetTabId) : null;
  if (targetTabId !== null) {
    const tab = await getTabIfExists(targetTabId);
    if (!tab) {
      throw new Error(`Target tab ${targetTabId} not found`);
    }
    return { tab, source: 'explicit' };
  }

  const targetMode = normalizeBridgeTargetMode(
    command?.targetMode || (command?.useActiveTab ? 'active' : state.config.bridgeTargetMode)
  );
  if (command?.useActiveTab || targetMode === 'active') {
    const activeTab = await getActiveBrowserTab();
    if (!activeTab?.id) {
      throw new Error('No active tab available');
    }
    return { tab: activeTab, source: 'active' };
  }

  if (state.bridge.managedTabId !== null) {
    const managedTab = await getTabIfExists(state.bridge.managedTabId);
    if (managedTab?.id) {
      return { tab: managedTab, source: 'managed' };
    }
    state.bridge.managedTabId = null;
  }

  const initialUrl =
    typeof command?.params?.url === 'string' && command.params.url.trim()
      ? command.params.url.trim()
      : 'about:blank';
  const createdTab = await chrome.tabs.create({
    url: initialUrl,
    active: false
  });
  rememberManagedBridgeTab(createdTab.id ?? null);
  return { tab: createdTab, source: 'managed' };
}

async function withDebuggerSession(tabId, callback) {
  if (!Number.isFinite(tabId)) {
    throw new Error('Missing tab id for debugger session');
  }

  const target = { tabId: Number(tabId) };
  let attachedByUs = false;

  try {
    await chrome.debugger.attach(target, DEBUGGER_PROTOCOL_VERSION);
    attachedByUs = true;
  } catch (error) {
    throw new Error(
      `Failed to attach debugger: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  try {
    return await callback(target);
  } finally {
    if (attachedByUs) {
      await chrome.debugger.detach(target).catch(() => {});
    }
  }
}

function summarizeTab(tab) {
  return {
    id: tab?.id ?? null,
    windowId: tab?.windowId ?? null,
    active: Boolean(tab?.active),
    status: tab?.status ?? null,
    title: tab?.title ?? null,
    url: tab?.url ?? null,
    pinned: Boolean(tab?.pinned)
  };
}

async function executeBridgeNavigate(command) {
  ensureBrowserBridgeEnabled();
  const url = typeof command?.params?.url === 'string' ? command.params.url.trim() : '';
  if (!url) {
    throw new Error('navigate command requires params.url');
  }

  const { tab, source } = await resolveBridgeTargetTab(command);
  if (!tab?.id) {
    throw new Error('Unable to resolve target tab');
  }

  const updatedTab = await chrome.tabs.update(tab.id, {
    url,
    active: Boolean(command?.params?.active)
  });
  if (source === 'managed') {
    rememberManagedBridgeTab(updatedTab.id ?? tab.id);
  }
  return {
    tab: summarizeTab(updatedTab),
    managedTabId: source === 'managed' ? state.bridge.managedTabId : null
  };
}

async function executeBridgeListTabs(command) {
  ensureBrowserBridgeEnabled();
  const query = command?.params && typeof command.params.query === 'object' ? command.params.query : {};
  const tabs = await chrome.tabs.query(query);
  return {
    managedTabId: state.bridge.managedTabId,
    tabs: tabs.map((tab) => summarizeTab(tab))
  };
}

async function executeBridgeGetCookies(command) {
  ensureBrowserBridgeEnabled();
  const filter = {};
  if (typeof command?.params?.url === 'string' && command.params.url.trim()) {
    filter.url = command.params.url.trim();
  }
  if (typeof command?.params?.domain === 'string' && command.params.domain.trim()) {
    filter.domain = command.params.domain.trim();
  }
  if (typeof command?.params?.name === 'string' && command.params.name.trim()) {
    filter.name = command.params.name.trim();
  }

  if (!filter.url && !filter.domain && !filter.name) {
    const { tab } = await resolveBridgeTargetTab(command);
    if (typeof tab?.url === 'string' && /^https?:/i.test(tab.url)) {
      filter.url = tab.url;
    } else {
      throw new Error('cookies command requires params.url or an http(s) target tab');
    }
  }

  const cookies = await chrome.cookies.getAll(filter);
  return {
    cookies: cookies.map((cookie) => ({
      domain: cookie.domain,
      expirationDate: cookie.expirationDate ?? null,
      hostOnly: Boolean(cookie.hostOnly),
      httpOnly: Boolean(cookie.httpOnly),
      name: cookie.name,
      path: cookie.path,
      sameSite: cookie.sameSite ?? null,
      secure: Boolean(cookie.secure),
      session: Boolean(cookie.session),
      storeId: cookie.storeId,
      value: cookie.value
    }))
  };
}

async function executeBridgeEval(command) {
  ensureBrowserBridgeEnabled();
  const expression =
    typeof command?.params?.expression === 'string' ? command.params.expression.trim() : '';
  if (!expression) {
    throw new Error('exec command requires params.expression');
  }

  const { tab, source } = await resolveBridgeTargetTab(command);
  if (!tab?.id) {
    throw new Error('Unable to resolve target tab');
  }

  const evaluation = await withDebuggerSession(tab.id, async (target) => {
    const result = await chrome.debugger.sendCommand(target, 'Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true
    });
    if (result?.exceptionDetails) {
      throw new Error(result.exceptionDetails.text || 'Runtime evaluation failed');
    }
    return {
      type: result?.result?.type ?? null,
      value: result?.result?.value ?? null,
      description: result?.result?.description ?? null
    };
  });

  if (source === 'managed') {
    rememberManagedBridgeTab(tab.id);
  }
  return {
    tab: summarizeTab(tab),
    evaluation
  };
}

async function executeBridgeScreenshot(command) {
  ensureBrowserBridgeEnabled();
  const format = command?.params?.format === 'jpeg' ? 'jpeg' : 'png';
  const quality = Number.parseInt(command?.params?.quality, 10);
  const clip =
    command?.params?.clip && typeof command.params.clip === 'object' ? command.params.clip : undefined;

  const { tab, source } = await resolveBridgeTargetTab(command);
  if (!tab?.id) {
    throw new Error('Unable to resolve target tab');
  }

  const screenshot = await withDebuggerSession(tab.id, async (target) => {
    await chrome.debugger.sendCommand(target, 'Page.enable');
    return chrome.debugger.sendCommand(target, 'Page.captureScreenshot', {
      format,
      quality: Number.isFinite(quality) ? quality : undefined,
      clip,
      captureBeyondViewport: true
    });
  });

  if (source === 'managed') {
    rememberManagedBridgeTab(tab.id);
  }
  return {
    tab: summarizeTab(tab),
    contentType: format === 'jpeg' ? 'image/jpeg' : 'image/png',
    data: screenshot?.data ?? null
  };
}

async function executeBridgeCommandCore(command) {
  if (!command || typeof command !== 'object') {
    throw new Error('Invalid bridge command payload');
  }

  state.bridge.lastCommandAt = new Date().toISOString();
  state.bridge.lastCommandName = command.command ?? null;

  switch (command.command) {
    case 'navigate':
      return executeBridgeNavigate(command);
    case 'tabs':
      return executeBridgeListTabs(command);
    case 'cookies':
      return executeBridgeGetCookies(command);
    case 'exec':
      return executeBridgeEval(command);
    case 'screenshot':
      return executeBridgeScreenshot(command);
    default:
      throw new Error(`Unsupported bridge command: ${command.command}`);
  }
}

async function runBridgeCommand(command) {
  const adapter = getBridgeAdapter();
  try {
    const result = await adapter.execute(command);
    recordBridgeHistory(command, true, result, null);
    return result;
  } catch (error) {
    recordBridgeHistory(
      command,
      false,
      null,
      error instanceof Error ? error.message : String(error)
    );
    throw error;
  }
}

function buildBridgeSmokeAdvice(result) {
  const tweetCount =
    Number.isFinite(result?.page?.tweetArticleCount) && result.page.tweetArticleCount >= 0
      ? result.page.tweetArticleCount
      : null;

  switch (result?.outcome) {
    case 'success':
      return {
        headline: '自检通过，Bridge 与页面抓取链路正常。',
        detail:
          result.capturedDelta > 0
            ? `本次新增捕获 ${result.capturedDelta} 条推文，可继续在托管标签页里滚动时间线。`
            : '页面可达，命令执行正常。'
      };
    case 'login_required':
      return {
        headline: '需要先登录 X，当前托管标签页落在登录链路上。',
        detail: '先点“打开 X”或直接切到托管标签页完成登录，然后重新运行自检。'
      };
    case 'page_ready_no_capture':
      return {
        headline: '页面已经打开，但这次没有新增捕获。',
        detail:
          tweetCount && tweetCount > 0
            ? `页面上已检测到 ${tweetCount} 条 tweet article。建议先向下滚动一次，确认时间线产生新内容后再自检。`
            : '当前页面没有检测到 tweet article。建议刷新托管标签页，或确认不是落在空白流/受限页面。'
      };
    case 'load_timeout':
      return {
        headline: '页面加载超时，Bridge 还没拿到稳定页面状态。',
        detail:
          result.loadError || '检查网络、X 页面是否卡住，或稍后重新运行自检。'
      };
    case 'partial':
    default:
      return {
        headline: 'Bridge 基础命令已执行，但页面状态还不够稳定。',
        detail:
          '建议先看最近错误和最近命令历史，再重新打开 X 或重跑自检。'
      };
  }
}

async function runBridgeSmokeTest(params = {}) {
  ensureBrowserBridgeEnabled();

  const targetUrl =
    typeof params.url === 'string' && params.url.trim() ? params.url.trim() : 'https://x.com/home';
  const startedAt = new Date().toISOString();
  const beforeCapturedCount = state.recentTweets.length;

  const navigateResult = await runBridgeCommand({
    command: 'navigate',
    params: { url: targetUrl },
    targetMode: 'managed'
  });

  const targetTabId = navigateResult?.tab?.id;
  let loadCompleted = false;
  let loadError = null;

  if (Number.isFinite(targetTabId)) {
    try {
      await waitForTabComplete(targetTabId, 12000);
      loadCompleted = true;
    } catch (error) {
      loadError = error instanceof Error ? error.message : String(error);
    }
  }

  await delay(1800);

  const inspection = await runBridgeCommand({
    command: 'exec',
    targetTabId,
    targetMode: 'managed',
    params: {
      expression: `(() => {
        const href = location.href;
        const title = document.title;
        const readyState = document.readyState;
        const tweetArticleCount = document.querySelectorAll('article[data-testid="tweet"]').length;
        const loginHints = [
          '/i/flow/login',
          '/login',
          '/account/access'
        ];
        const bodyText = document.body ? document.body.innerText.slice(0, 500) : '';
        const looksLoggedOut =
          loginHints.some((item) => href.includes(item)) ||
          /登录|登入|sign in|log in/i.test(title) ||
          /登录|登入|sign in|log in/i.test(bodyText);
        return {
          href,
          title,
          readyState,
          tweetArticleCount,
          looksLoggedOut
        };
      })()`
    }
  });

  await delay(1500);

  const afterCapturedCount = state.recentTweets.length;
  const page = inspection?.evaluation?.value ?? null;
  let outcome = 'partial';

  if (page?.looksLoggedOut) {
    outcome = 'login_required';
  } else if (Number.isFinite(page?.tweetArticleCount) && page.tweetArticleCount > 0) {
    outcome = afterCapturedCount > beforeCapturedCount ? 'success' : 'page_ready_no_capture';
  } else if (loadError) {
    outcome = 'load_timeout';
  }

  const result = {
    startedAt,
    finishedAt: new Date().toISOString(),
    targetUrl,
    targetTabId,
    loadCompleted,
    loadError,
    beforeCapturedCount,
    afterCapturedCount,
    capturedDelta: afterCapturedCount - beforeCapturedCount,
    outcome,
    page
  };

  result.advice = buildBridgeSmokeAdvice(result);
  state.bridge.lastSmokeTest = result;
  return result;
}

async function focusManagedBridgeTab() {
  ensureBrowserBridgeEnabled();

  if (state.bridge.adapterType !== 'local') {
    throw new Error('当前 adapter 不支持直接聚焦本地托管标签页');
  }

  const managedTab =
    state.bridge.managedTabId !== null ? await getTabIfExists(state.bridge.managedTabId) : null;
  if (!managedTab?.id) {
    throw new Error('当前还没有托管标签页，请先执行 navigate 或打开 X');
  }

  if (Number.isFinite(managedTab.windowId)) {
    await chrome.windows.update(managedTab.windowId, { focused: true }).catch(() => {});
  }

  const focusedTab = await chrome.tabs.update(managedTab.id, { active: true });
  return {
    tab: summarizeTab(focusedTab)
  };
}

async function getCaptureJobStatus() {
  return snapshotCaptureJob();
}

async function getBrowserBridgeStatusCore() {
  const activeTab = await getActiveBrowserTab().catch(() => null);
  const managedTab =
    state.bridge.managedTabId !== null ? await getTabIfExists(state.bridge.managedTabId) : null;

  if (!managedTab && state.bridge.managedTabId !== null) {
    state.bridge.managedTabId = null;
  }

  return {
    enabled: isBrowserBridgeEnabled(),
    adapterType: state.bridge.adapterType,
    adapterLabel: state.bridge.adapter?.label ?? null,
    defaultTargetMode: normalizeBridgeTargetMode(state.config.bridgeTargetMode),
    activeTab: activeTab ? summarizeTab(activeTab) : null,
    managedTabId: state.bridge.managedTabId,
    managedTab: managedTab ? summarizeTab(managedTab) : null,
    lastCommandAt: state.bridge.lastCommandAt,
    lastCommandName: state.bridge.lastCommandName,
    lastError: state.bridge.lastError,
    history: state.bridge.history.slice(0, 8),
    lastSmokeTest: state.bridge.lastSmokeTest,
    bridgeHttpEndpoint: state.config.bridgeHttpEndpoint || null,
    relay: snapshotRelayStatus()
  };
}

async function getBrowserBridgeStatus() {
  const adapter = getBridgeAdapter();
  return adapter.getStatus();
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

function buildHistoryUrl({
  limit,
  offset,
  username,
  text,
  tweetId,
  language,
  page,
  hasTranslation,
  hasMedia
} = {}) {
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
    if (typeof tweetId === 'string' && tweetId.trim()) {
      url.searchParams.set('tweetId', tweetId.trim());
    }
    if (typeof language === 'string' && language.trim()) {
      url.searchParams.set('language', language.trim());
    }
    if (page === 'home' || page === 'bookmarks') {
      url.searchParams.set('page', page);
    }
    if (typeof hasTranslation === 'boolean') {
      url.searchParams.set('hasTranslation', hasTranslation ? 'true' : 'false');
    }
    if (typeof hasMedia === 'boolean') {
      url.searchParams.set('hasMedia', hasMedia ? 'true' : 'false');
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
    if (typeof tweetId === 'string' && tweetId.trim()) {
      params.push(`tweetId=${encodeURIComponent(tweetId.trim())}`);
    }
    if (typeof language === 'string' && language.trim()) {
      params.push(`language=${encodeURIComponent(language.trim())}`);
    }
    if (page === 'home' || page === 'bookmarks') {
      params.push(`page=${encodeURIComponent(page)}`);
    }
    if (typeof hasTranslation === 'boolean') {
      params.push(`hasTranslation=${encodeURIComponent(hasTranslation ? 'true' : 'false')}`);
    }
    if (typeof hasMedia === 'boolean') {
      params.push(`hasMedia=${encodeURIComponent(hasMedia ? 'true' : 'false')}`);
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
  const tweetIdParam =
    typeof options.tweetId === 'string' && options.tweetId.trim() ? options.tweetId.trim() : undefined;
  const languageParam =
    typeof options.language === 'string' && options.language.trim()
      ? options.language.trim()
      : undefined;
  const pageParam = options.page === 'home' || options.page === 'bookmarks' ? options.page : undefined;
  const hasTranslationParam =
    typeof options.hasTranslation === 'boolean' ? options.hasTranslation : undefined;
  const hasMediaParam = typeof options.hasMedia === 'boolean' ? options.hasMedia : undefined;

  if (!state.config.historyUrl) {
    throw new Error('History URL not configured');
  }

  const targetUrl = buildHistoryUrl({
    limit: limitParam,
    offset: offsetParam,
    username: usernameParam,
    text: textParam,
    tweetId: tweetIdParam,
    language: languageParam,
    page: pageParam,
    hasTranslation: hasTranslationParam,
    hasMedia: hasMediaParam
  });

  console.debug('twitter-stream-forwarder: fetching history', {
    url: targetUrl,
    limit: limitParam,
    offset: offsetParam,
    username: usernameParam,
    text: textParam,
    tweetId: tweetIdParam,
    language: languageParam,
    page: pageParam,
    hasTranslation: hasTranslationParam,
    hasMedia: hasMediaParam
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
    return [];
  }

  const newTweets = [];
  let recentTweetsChanged = false;
  let queueChanged = false;
  for (const tweet of rawTweets) {
    const normalizedTweetId = normalizeTweetId(tweet?.tweetId);
    if (!normalizedTweetId) {
      continue;
    }

    const contextualTweet = {
      ...tweet,
      tweetId: normalizedTweetId,
      context: { ...context }
    };
    const recentIndex = findTweetIndexByIdentifiers(
      state.recentTweets,
      normalizedTweetId,
      tweet?.permalink ?? null
    );
    if (recentIndex >= 0) {
      const existingRecent = state.recentTweets[recentIndex];
      const mergedRecent = mergeTweetRecords(existingRecent, contextualTweet);
      if (
        getTweetCompletenessScore(mergedRecent) <=
        getTweetCompletenessScore(existingRecent)
      ) {
        continue;
      }

      state.recentTweets[recentIndex] = mergedRecent;
      recentTweetsChanged = true;

      if (canPushToBackend()) {
        const queueIndex = findTweetIndexByIdentifiers(
          state.queue,
          normalizedTweetId,
          tweet?.permalink ?? null
        );
        if (queueIndex >= 0) {
          state.queue[queueIndex] = mergeTweetRecords(state.queue[queueIndex], mergedRecent);
        } else {
          state.queue.push(mergedRecent);
        }
        queueChanged = true;
      }
      continue;
    }

    if (isTweetCapturedLocally(normalizedTweetId, tweet?.permalink ?? null)) {
      continue;
    }
    const duplicate = trackSeenTweetId(normalizedTweetId);
    if (duplicate) {
      continue;
    }
    newTweets.push(contextualTweet);
  }

  const recordedTweets = recordRecentTweets(newTweets);
  if (recentTweetsChanged) {
    persistRecentTweets();
    notifyCapturedTweetsUpdated('tweetsEnriched');
    syncRelaySnapshot('tweetsEnriched').catch((error) => {
      updateRelayState({
        lastSyncError: error instanceof Error ? error.message : String(error)
      });
    });
  }

  if (!canPushToBackend()) {
    return recordedTweets;
  }

  if (newTweets.length > 0) {
    state.queue.push(...newTweets);
    queueChanged = true;
  }
  if (!queueChanged) {
    return recordedTweets;
  }

  persistQueue();
  if (state.queue.length >= state.config.batchSize) {
    flushQueue('batch');
  } else {
    ensureFlushTimer();
  }

  return recordedTweets;
}

function recordRecentTweets(tweets) {
  if (!Array.isArray(tweets) || tweets.length === 0) {
    return [];
  }

  const deduped = tweets.filter((tweet) => {
    const normalizedId = normalizeTweetId(tweet?.tweetId);
    return !isTweetInRecentList(normalizedId, tweet?.permalink ?? null);
  });
  if (!deduped.length) {
    return [];
  }

  const recordedTweets = deduped.map((tweet) => ({
    ...tweet,
    context: tweet.context ? { ...tweet.context } : null,
    recordedAt: new Date().toISOString()
  }));
  state.recentTweets.push(...recordedTweets);

  trimRecentTweetsToLimit();

  persistRecentTweets();
  notifyCapturedTweetsUpdated('tweetsCaptured');
  syncRelaySnapshot('tweetsCaptured').catch((error) => {
    updateRelayState({
      lastSyncError: error instanceof Error ? error.message : String(error)
    });
  });

  return recordedTweets;
}

async function flushQueue(reason) {
  if (state.queue.length === 0) {
    resetFlushBackoff();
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
    resetFlushBackoff();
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
    resetFlushBackoff();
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

    resetFlushBackoff();
    state.lastFlush = {
      success: true,
      reason,
      count: payload.count,
      at: new Date().toISOString()
    };
    persistLastFlush();
    notifyCapturedTweetsUpdated(`flush:${reason}:success`);
  } catch (error) {
    console.error('Failed to flush tweets:', error);
    state.queue.unshift(...queueSnapshot);
    state.flushFailureCount += 1;
    const retryDelayMs = computeFlushRetryDelayMs();
    state.flushBackoffUntil = Date.now() + retryDelayMs;
    ensureFlushTimer();
    persistQueue();

    state.lastFlush = {
      success: false,
      reason,
      count: queueSnapshot.length,
      at: new Date().toISOString(),
      error: error instanceof Error ? error.message : String(error),
      nextRetryAt: new Date(state.flushBackoffUntil).toISOString(),
      retryDelayMs
    };
    persistLastFlush();
    notifyCapturedTweetsUpdated(`flush:${reason}:error`);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') {
    return;
  }

  if (message.type === 'tweetsCaptured') {
    const isCaptureTab =
      state.captureJob.jobId &&
      sender.tab?.id === state.captureJob.tabId &&
      ['starting', 'running', 'paused', 'stopping'].includes(state.captureJob.status);
    const tabContext = {
      tabId: sender.tab?.id ?? null,
      pageUrl: sender.tab?.url ?? null,
      surface: isCaptureTab ? state.captureJob.surface : null,
      jobId: isCaptureTab ? state.captureJob.jobId : null
    };
    const exportCount = isCaptureTab ? appendCaptureExportTweets(message.tweets, tabContext) : 0;
    const acceptedTweets = queueTweets(message.tweets, tabContext);
    const acceptedCount = acceptedTweets.length;
    if ((acceptedCount > 0 || exportCount > 0) && isCaptureTab) {
      const captureIncrement = state.captureJob.exportOnComplete ? exportCount : acceptedCount;
      const nextCapturedCount = state.captureJob.capturedCount + captureIncrement;
      updateCaptureJob(
        {
          capturedCount: nextCapturedCount,
          lastProgressAt: new Date().toISOString(),
          exportTweetCount:
            state.captureExport.jobId === state.captureJob.jobId
              ? state.captureExport.tweets.length
              : state.captureJob.exportTweetCount
        },
        'captureJobTweets'
      );

      if (
        state.captureJob.maxTweets > 0 &&
        nextCapturedCount >= state.captureJob.maxTweets &&
        state.captureJob.status === 'running'
      ) {
        stopCaptureJob('max_tweets_reached').catch((error) => {
          console.warn('Failed to stop capture job after reaching max tweets:', error);
        });
      }
    }
    sendResponse({ ok: true, queued: state.queue.length });
    return true;
  }

  if (message.type === 'captureJobProgress') {
    applyCaptureJobProgress(message, sender);
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === 'captureJobState') {
    finalizeCaptureJob(message, sender);
    sendResponse({ ok: true });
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
      enableBrowserBridge,
      bridgeAdapterType,
      bridgeTargetMode,
      bridgeHttpEndpoint,
      bridgeSharedToken,
      enableHttpRelaySync,
      relayHttpEndpoint,
      relaySharedToken,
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
      enableBrowserBridge: normalizeBoolean(
        enableBrowserBridge,
        state.config.enableBrowserBridge
      ),
      bridgeAdapterType: normalizeBridgeAdapterType(
        typeof bridgeAdapterType === 'string'
          ? bridgeAdapterType
          : state.config.bridgeAdapterType
      ),
      bridgeTargetMode: normalizeBridgeTargetMode(
        typeof bridgeTargetMode === 'string' ? bridgeTargetMode : state.config.bridgeTargetMode
      ),
      bridgeHttpEndpoint:
        typeof bridgeHttpEndpoint === 'string'
          ? bridgeHttpEndpoint.trim()
          : state.config.bridgeHttpEndpoint,
      bridgeSharedToken:
        typeof bridgeSharedToken === 'string'
          ? bridgeSharedToken.trim()
          : state.config.bridgeSharedToken,
      enableHttpRelaySync: normalizeBoolean(enableHttpRelaySync, state.config.enableHttpRelaySync),
      relayHttpEndpoint:
        typeof relayHttpEndpoint === 'string'
          ? relayHttpEndpoint.trim().replace(/\/*$/, '')
          : state.config.relayHttpEndpoint,
      relaySharedToken:
        typeof relaySharedToken === 'string'
          ? relaySharedToken.trim()
          : state.config.relaySharedToken,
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

    chrome.storage.local.set(state.config).catch((error) => {
      console.error('Failed to persist configuration:', error);
    });
    if (!state.config.enableBackendPush || !state.config.backendUrl) {
      resetFlushBackoff();
    }
    ensureFlushTimer();
    refreshBridgeAdapter();
    refreshRelayAlarm();
    if (isHttpRelayEnabled()) {
      syncRelaySnapshot('configUpdated').catch((error) => {
        updateRelayState({
          lastSyncError: error instanceof Error ? error.message : String(error)
        });
      });
      pollRelayCommands().catch((error) => {
        updateRelayState({
          lastCommandError: error instanceof Error ? error.message : String(error)
        });
      });
    }
    notifyCapturedTweetsUpdated('configUpdated');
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
      seenTweetIds: state.seenTweetIds.size,
      bridge: {
        enabled: isBrowserBridgeEnabled(),
        lastCommandAt: state.bridge.lastCommandAt,
        lastCommandName: state.bridge.lastCommandName,
        lastError: state.bridge.lastError,
        managedTabId: state.bridge.managedTabId
      }
    });
    return true;
  }

  if (message.type === 'bridgeGetStatus') {
    getBrowserBridgeStatus()
      .then((bridge) => {
        sendResponse({ ok: true, bridge });
      })
      .catch((error) => {
        sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
      });
    return true;
  }

  if (message.type === 'relaySyncNow') {
    Promise.resolve(isHttpRelayEnabled() ? true : reloadRelayConfigFromStorage())
      .then((relayEnabled) => {
        if (!relayEnabled) {
          sendResponse({ ok: false, error: 'HTTP relay 未启用' });
          return null;
        }

        return syncRelaySnapshot('manual')
          .then(() => {
            sendResponse({ ok: true, relay: snapshotRelayStatus() });
          })
          .catch((error) => {
            const messageText = error instanceof Error ? error.message : String(error);
            updateRelayState({ lastSyncError: messageText });
            sendResponse({ ok: false, error: messageText, relay: snapshotRelayStatus() });
          });
      })
      .catch((error) => {
        const messageText = error instanceof Error ? error.message : String(error);
        updateRelayState({ lastSyncError: messageText });
        sendResponse({ ok: false, error: messageText, relay: snapshotRelayStatus() });
      });
    return true;
  }

  if (message.type === 'relayPollNow') {
    Promise.resolve(isHttpRelayEnabled() ? true : reloadRelayConfigFromStorage())
      .then((relayEnabled) => {
        if (!relayEnabled) {
          sendResponse({ ok: false, error: 'HTTP relay 未启用' });
          return null;
        }

        return pollRelayCommands()
          .then((result) => {
            sendResponse({ ok: true, result: result ?? null, relay: snapshotRelayStatus() });
          })
          .catch((error) => {
            const messageText = error instanceof Error ? error.message : String(error);
            updateRelayState({ lastCommandError: messageText });
            sendResponse({ ok: false, error: messageText, relay: snapshotRelayStatus() });
          });
      })
      .catch((error) => {
        const messageText = error instanceof Error ? error.message : String(error);
        updateRelayState({ lastCommandError: messageText });
        sendResponse({ ok: false, error: messageText, relay: snapshotRelayStatus() });
      });
    return true;
  }

  if (message.type === 'bridgeExecute') {
    runBridgeCommand({
      command: typeof message.command === 'string' ? message.command.trim().toLowerCase() : '',
      params: message.params && typeof message.params === 'object' ? message.params : {},
      targetTabId: message.targetTabId,
      useActiveTab: Boolean(message.useActiveTab),
      targetMode: message.targetMode
    })
      .then((result) => {
        state.bridge.lastError = null;
        sendResponse({ ok: true, result });
      })
      .catch((error) => {
        state.bridge.lastError = error instanceof Error ? error.message : String(error);
        sendResponse({ ok: false, error: state.bridge.lastError });
      });
    return true;
  }

  if (message.type === 'bridgeRunSmokeTest') {
    runBridgeSmokeTest(message.params && typeof message.params === 'object' ? message.params : {})
      .then((result) => {
        sendResponse({ ok: true, result });
      })
      .catch((error) => {
        const messageText = error instanceof Error ? error.message : String(error);
        state.bridge.lastError = messageText;
        sendResponse({ ok: false, error: messageText });
      });
    return true;
  }

  if (message.type === 'bridgeClearHistory') {
    clearBridgeDiagnostics();
    getBrowserBridgeStatus()
      .then((bridge) => {
        sendResponse({ ok: true, bridge });
      })
      .catch((error) => {
        sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
      });
    return true;
  }

  if (message.type === 'bridgeFocusManagedTab') {
    focusManagedBridgeTab()
      .then((result) => {
        sendResponse({ ok: true, result });
      })
      .catch((error) => {
        sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
      });
    return true;
  }

  if (message.type === 'captureJobGetStatus') {
    getCaptureJobStatus()
      .then((job) => {
        sendResponse({ ok: true, job });
      })
      .catch((error) => {
        sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
      });
    return true;
  }

  if (message.type === 'captureJobGetExport') {
    try {
      sendResponse({
        ok: true,
        job: snapshotCaptureJob(),
        tweets: getCaptureExportTweets(message.jobId)
      });
    } catch (error) {
      sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }

  if (message.type === 'captureExportCurrentBookmarks') {
    sendResponse({
      ok: true,
      tweets: getCurrentBookmarkTweets()
    });
    return true;
  }

  if (message.type === 'captureJobStart') {
    startCaptureJob(message)
      .then((job) => {
        sendResponse({ ok: true, job });
      })
      .catch((error) => {
        sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
      });
    return true;
  }

  if (message.type === 'captureJobPause') {
    pauseCaptureJob()
      .then((job) => {
        sendResponse({ ok: true, job });
      })
      .catch((error) => {
        sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
      });
    return true;
  }

  if (message.type === 'captureJobResume') {
    resumeCaptureJob()
      .then((job) => {
        sendResponse({ ok: true, job });
      })
      .catch((error) => {
        sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
      });
    return true;
  }

  if (message.type === 'captureJobStop') {
    stopCaptureJob(typeof message.reason === 'string' ? message.reason : 'manual_stop')
      .then((job) => {
        sendResponse({ ok: true, job });
      })
      .catch((error) => {
        sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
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

    notifyCapturedTweetsUpdated('capturedTweetsCleared');
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === 'fetchStoredRecords') {
    fetchStoredRecords({
      limit: message.limit,
      offset: message.offset,
      username: message.username,
      text: message.text,
      tweetId: message.tweetId,
      language: message.language,
      page: message.page,
      hasTranslation: message.hasTranslation,
      hasMedia: message.hasMedia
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

if (chrome.alarms?.onAlarm) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== RELAY_ALARM_NAME) {
      return;
    }

    pollRelayCommands().catch((error) => {
      updateRelayState({
        lastCommandError: error instanceof Error ? error.message : String(error)
      });
    });
    syncRelaySnapshot('alarm').catch((error) => {
      updateRelayState({
        lastSyncError: error instanceof Error ? error.message : String(error)
      });
    });
  });
}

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

if (chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') {
      return;
    }
    if (
      !Object.prototype.hasOwnProperty.call(changes, 'enableHttpRelaySync') &&
      !Object.prototype.hasOwnProperty.call(changes, 'relayHttpEndpoint') &&
      !Object.prototype.hasOwnProperty.call(changes, 'relaySharedToken')
    ) {
      return;
    }

    applyStoredRelayConfigPatch({
      enableHttpRelaySync: changes.enableHttpRelaySync?.newValue,
      relayHttpEndpoint: changes.relayHttpEndpoint?.newValue,
      relaySharedToken: changes.relaySharedToken?.newValue
    });
    refreshRelayAlarm();
    updateRelayState({});
  });
}

chrome.runtime.onStartup.addListener(() => {
  if (!chrome.sidePanel) {
    return;
  }
  setSidePanelBehavior();
  setSidePanelOptions({ path: 'sidepanel.html', enabled: true }).catch((error) => {
    console.warn('Unable to refresh side panel options on startup:', error);
  });
});

if (chrome.tabs?.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    if (state.bridge.managedTabId === tabId) {
      state.bridge.managedTabId = null;
    }
  });
}
