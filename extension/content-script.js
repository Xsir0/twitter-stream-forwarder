(function () {
  if (window.__twitterStreamForwarderInitialized) {
    return;
  }
  window.__twitterStreamForwarderInitialized = true;

  const pendingTweets = [];
  const observedArticles = new WeakSet();
  const processingArticles = new WeakMap();
  const articleCaptureStates = new WeakMap();
  let flushTimerId = null;
  const FLUSH_DELAY_MS = 2000;
  const INITIAL_MEDIA_SETTLE_MS = 450;
  const MEDIA_ENRICHMENT_DELAYS_MS = [1000, 3000];
  const ALLOWED_PATHS = new Set(['/home', '/i/bookmarks']);
  const ALLOWED_HOSTS = new Set(['x.com', 'twitter.com', 'mobile.twitter.com']);
  const PROMOTED_KEYWORDS = ['promoted', '推广', '广告', '赞助', 'sponsored'];
  const AUTO_CAPTURE_SCROLL_DELAY_MS = 1400;
  const AUTO_CAPTURE_IDLE_STREAK_LIMIT = 6;
  const AUTO_CAPTURE_BOTTOM_STREAK_LIMIT = 2;
  const SYNC_CAPTURE_DEFAULT_TIMEOUT_SEC = 20;
  const SYNC_CAPTURE_MIN_TIMEOUT_SEC = 5;
  const SYNC_CAPTURE_MAX_TIMEOUT_SEC = 120;
  const SYNC_CAPTURE_POLL_INTERVAL_MS = 250;
  const SYNC_CAPTURE_SCROLL_WAIT_MS = 900;
  const SYNC_CAPTURE_IDLE_ROUNDS = 4;
  const SYNC_CAPTURE_MAX_SCROLLS = 8;
  const SYNC_CAPTURE_EXPAND_BATCH_SIZE = 24;
  const MAX_QUOTED_TWEET_DEPTH = 6;
  const autoCapture = {
    jobId: null,
    surface: null,
    active: false,
    paused: false,
    maxTweets: 0,
    maxDurationMs: 0,
    exportOnComplete: false,
    startedAt: 0,
    scrollCount: 0,
    idleStreak: 0,
    bottomStreak: 0,
    lastArticleCount: 0,
    lastScrollY: 0,
    lastScrollHeight: 0,
    loopTimerId: null
  };

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (!(node instanceof HTMLElement)) {
          continue;
        }
        collectTweetsFromNode(node);
      }
    }
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') {
      return;
    }

    if (message.type === 'syncCapturePage') {
      handleSyncCapturePage(message)
        .then((result) => {
          sendResponse({ ok: true, result });
        })
        .catch((error) => {
          sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
        });
      return true;
    }

    if (message.type === 'captureJobStart') {
      startAutoCapture(message)
        .then((state) => {
          sendResponse({ ok: true, state });
        })
        .catch((error) => {
          sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
        });
      return true;
    }

    if (message.type === 'captureJobControl') {
      handleAutoCaptureControl(message)
        .then((state) => {
          sendResponse({ ok: true, state });
        })
        .catch((error) => {
          sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
        });
      return true;
    }

    if (message.type === 'captureJobStatus') {
      sendResponse({ ok: true, state: getAutoCaptureSnapshot() });
      return true;
    }
  });

  function normalizePathname(pathname) {
    if (!pathname) {
      return '/';
    }
    const trimmed = pathname.replace(/\/+$/, '') || '/';
    return trimmed;
  }

  function isAllowedRoute() {
    try {
      const { hostname, pathname } = window.location;
      const normalizedHost = hostname.replace(/^www\./i, '').toLowerCase();
      if (!ALLOWED_HOSTS.has(normalizedHost)) {
        return false;
      }
      const normalizedPath = normalizePathname(pathname.toLowerCase());
      return ALLOWED_PATHS.has(normalizedPath);
    } catch (error) {
      return false;
    }
  }

  function collectTweetsFromNode(node) {
    if (!isAllowedRoute()) {
      return;
    }
    if (node.matches?.('article[data-testid="tweet"]') && !isNestedTweetArticle(node)) {
      ingestArticle(node);
    }

    const nestedTweets = node.querySelectorAll?.('article[data-testid="tweet"]');
    if (nestedTweets?.length) {
      nestedTweets.forEach((article) => {
        if (!isNestedTweetArticle(article)) {
          ingestArticle(article);
        }
      });
    }
  }

  function ingestArticle(article) {
    if (isNestedTweetArticle(article)) {
      return;
    }
    if (observedArticles.has(article)) {
      return;
    }
    observedArticles.add(article);

    processArticle(article).catch((error) => {
      console.warn('twitter-stream-forwarder: failed to process article', error);
    });
  }

  function processArticle(article) {
    const existingTask = processingArticles.get(article);
    if (existingTask) {
      return existingTask;
    }

    const task = processArticleOnce(article).finally(() => {
      if (processingArticles.get(article) === task) {
        processingArticles.delete(article);
      }
    });
    processingArticles.set(article, task);
    return task;
  }

  async function processArticleOnce(article) {
    if (!isAllowedRoute()) {
      return;
    }

    if (isPromotedArticle(article)) {
      return;
    }

    await expandTweetText(article);
    await waitForMediaAssets(article);

    const tweet = extractTweetData(article);
    if (!tweet) {
      return;
    }

    enqueueCapturedTweet(tweet);
    scheduleArticleEnrichment(article, tweet);
  }

  function getAutoCaptureSnapshot() {
    return {
      jobId: autoCapture.jobId,
      surface: autoCapture.surface,
      active: autoCapture.active,
      paused: autoCapture.paused,
      scrollCount: autoCapture.scrollCount,
      idleStreak: autoCapture.idleStreak,
      bottomStreak: autoCapture.bottomStreak,
      startedAt: autoCapture.startedAt ? new Date(autoCapture.startedAt).toISOString() : null,
      pageUrl: window.location.href,
      pageTitle: document.title
    };
  }

  function clearAutoCaptureTimer() {
    if (autoCapture.loopTimerId !== null) {
      window.clearTimeout(autoCapture.loopTimerId);
      autoCapture.loopTimerId = null;
    }
  }

  function getTopLevelTweetCount() {
    return Array.from(document.querySelectorAll('article[data-testid="tweet"]')).filter(
      (article) => !isNestedTweetArticle(article)
    ).length;
  }

  function getPageScrollMetrics() {
    const scrollY = window.scrollY || document.documentElement.scrollTop || 0;
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0;
    const scrollHeight = Math.max(
      document.documentElement.scrollHeight || 0,
      document.body?.scrollHeight || 0
    );
    const remaining = Math.max(0, scrollHeight - (scrollY + viewportHeight));
    return {
      scrollY,
      scrollHeight,
      viewportHeight,
      remaining,
      nearBottom: remaining <= Math.max(240, viewportHeight * 0.35)
    };
  }

  async function captureVisibleTweetsForJob() {
    const articles = Array.from(document.querySelectorAll('article[data-testid="tweet"]')).filter(
      (article) => !isNestedTweetArticle(article)
    );
    await Promise.all(articles.map((article) => processArticle(article)));
    await flushPendingTweets();
  }

  async function sendAutoCaptureProgress(status = autoCapture.paused ? 'paused' : 'running') {
    if (!autoCapture.jobId) {
      return;
    }

    await chrome.runtime
      .sendMessage({
        type: 'captureJobProgress',
        jobId: autoCapture.jobId,
        status,
        surface: autoCapture.surface,
        scrollCount: autoCapture.scrollCount,
        idleStreak: autoCapture.idleStreak,
        bottomStreak: autoCapture.bottomStreak,
        visibleTweetCount: getTopLevelTweetCount(),
        pageUrl: window.location.href,
        pageTitle: document.title
      })
      .catch(() => {});
  }

  async function finishAutoCapture(status, reason) {
    const snapshot = getAutoCaptureSnapshot();
    clearAutoCaptureTimer();
    autoCapture.active = false;
    autoCapture.paused = false;
    await flushPendingTweets();

    await chrome.runtime
      .sendMessage({
        type: 'captureJobState',
        jobId: snapshot.jobId,
        status,
        reason,
        surface: snapshot.surface,
        scrollCount: snapshot.scrollCount,
        idleStreak: snapshot.idleStreak,
        bottomStreak: snapshot.bottomStreak,
        visibleTweetCount: getTopLevelTweetCount(),
        pageUrl: window.location.href,
        pageTitle: document.title
      })
      .catch(() => {});
  }

  async function runAutoCaptureStep() {
    if (!autoCapture.active || autoCapture.paused) {
      return;
    }

    if (!isAllowedRoute()) {
      await finishAutoCapture('stopped', 'route_changed');
      return;
    }

    if (autoCapture.maxDurationMs > 0 && Date.now() - autoCapture.startedAt >= autoCapture.maxDurationMs) {
      await finishAutoCapture('completed', 'duration_reached');
      return;
    }

    const previousCount = getTopLevelTweetCount();
    const previousMetrics = getPageScrollMetrics();
    window.scrollBy({
      top: Math.max(window.innerHeight * 0.92, 720),
      behavior: 'smooth'
    });
    autoCapture.scrollCount += 1;

    clearAutoCaptureTimer();
    autoCapture.loopTimerId = window.setTimeout(async () => {
      const currentCount = getTopLevelTweetCount();
      const currentMetrics = getPageScrollMetrics();
      const articleCountDidNotGrow = currentCount <= previousCount;
      const scrollDidNotAdvance =
        currentMetrics.scrollY <= previousMetrics.scrollY + 8 &&
        currentMetrics.scrollHeight <= previousMetrics.scrollHeight + 16;

      if (articleCountDidNotGrow && scrollDidNotAdvance) {
        autoCapture.idleStreak += 1;
      } else {
        autoCapture.idleStreak = 0;
      }
      if (currentMetrics.nearBottom && scrollDidNotAdvance) {
        autoCapture.bottomStreak += 1;
      } else if (!currentMetrics.nearBottom) {
        autoCapture.bottomStreak = 0;
      }
      autoCapture.lastArticleCount = currentCount;
      autoCapture.lastScrollY = currentMetrics.scrollY;
      autoCapture.lastScrollHeight = currentMetrics.scrollHeight;

      await sendAutoCaptureProgress();

      if (autoCapture.bottomStreak >= AUTO_CAPTURE_BOTTOM_STREAK_LIMIT) {
        await finishAutoCapture('completed', 'bottom_reached');
        return;
      }

      if (autoCapture.idleStreak >= AUTO_CAPTURE_IDLE_STREAK_LIMIT) {
        await finishAutoCapture('completed', 'idle_streak_reached');
        return;
      }

      runAutoCaptureStep().catch((error) => {
        finishAutoCapture('error', error instanceof Error ? error.message : String(error)).catch(() => {});
      });
    }, AUTO_CAPTURE_SCROLL_DELAY_MS);
  }

  async function startAutoCapture(message) {
    if (!isAllowedRoute()) {
      throw new Error('当前页面不是受支持的 Home 或 Bookmarks 页面');
    }

    clearAutoCaptureTimer();

    autoCapture.jobId = typeof message.jobId === 'string' ? message.jobId : `job-${Date.now()}`;
    autoCapture.surface = typeof message.surface === 'string' ? message.surface : 'home';
    autoCapture.active = true;
    autoCapture.paused = false;
    autoCapture.maxTweets = Number.parseInt(message.maxTweets, 10) || 0;
    autoCapture.maxDurationMs = (Number.parseInt(message.maxDurationSec, 10) || 0) * 1000;
    autoCapture.exportOnComplete = Boolean(message.exportOnComplete);
    autoCapture.startedAt = Date.now();
    autoCapture.scrollCount = 0;
    autoCapture.idleStreak = 0;
    autoCapture.bottomStreak = 0;
    autoCapture.lastArticleCount = getTopLevelTweetCount();
    const metrics = getPageScrollMetrics();
    autoCapture.lastScrollY = metrics.scrollY;
    autoCapture.lastScrollHeight = metrics.scrollHeight;

    await captureVisibleTweetsForJob();
    await sendAutoCaptureProgress('running');
    runAutoCaptureStep().catch((error) => {
      finishAutoCapture('error', error instanceof Error ? error.message : String(error)).catch(() => {});
    });

    return getAutoCaptureSnapshot();
  }

  async function handleAutoCaptureControl(message) {
    const action = typeof message.action === 'string' ? message.action : '';

    if (action === 'pause') {
      if (!autoCapture.active) {
        throw new Error('当前没有正在运行的自动采集任务');
      }
      autoCapture.paused = true;
      clearAutoCaptureTimer();
      await sendAutoCaptureProgress('paused');
      return getAutoCaptureSnapshot();
    }

    if (action === 'resume') {
      if (!autoCapture.active) {
        throw new Error('当前没有可恢复的自动采集任务');
      }
      autoCapture.paused = false;
      await sendAutoCaptureProgress('running');
      runAutoCaptureStep().catch((error) => {
        finishAutoCapture('error', error instanceof Error ? error.message : String(error)).catch(() => {});
      });
      return getAutoCaptureSnapshot();
    }

    if (action === 'stop') {
      if (autoCapture.active || autoCapture.paused) {
        await finishAutoCapture('stopped', typeof message.reason === 'string' ? message.reason : 'manual_stop');
      }
      return getAutoCaptureSnapshot();
    }

    throw new Error(`未知的自动采集控制动作: ${action}`);
  }

  async function waitForMediaAssets(article) {
    if (!hasPotentialMedia(article) && !hasPotentialQuotedTweet(article)) {
      await waitFor(
        () => hasPotentialMedia(article) || hasPotentialQuotedTweet(article),
        INITIAL_MEDIA_SETTLE_MS,
        75
      ).catch(() => {});
    }

    if (!hasPotentialMedia(article)) {
      return;
    }

    if (hasPotentialVideoMedia(article)) {
      await waitFor(
        () => {
          const video = article.querySelector('video');
          const posterImage = article.querySelector(
            'img[src*="tweet_video_thumb"], img[src*="ext_tw_video_thumb"], img[src*="amplify_video_thumb"]'
          );
          const poster = video
            ? normalizeUrl(video.getAttribute('poster') || video.poster || null)
            : resolveMediaSrc(posterImage);
          return Boolean(resolveVideoPlaybackUrl(resolveVideoSrc(video), poster));
        },
        2200,
        100
      ).catch(() => {});
      return;
    }

    const initialMedia = extractMedia(article);
    if (Array.isArray(initialMedia) && initialMedia.length > 0) {
      return;
    }

    await waitFor(
      () => {
        const media = extractMedia(article);
        return Array.isArray(media) && media.length > 0;
      },
      1800,
      100
    ).catch(() => {});
  }

  function hasPotentialVideoMedia(article) {
    if (!article) {
      return false;
    }

    return Boolean(
      article.querySelector(
        [
          'div[data-testid="videoPlayer"]',
          'div[data-testid="videoComponent"]',
          'div[data-testid="animatedGif"]',
          'video',
          'img[src*="tweet_video_thumb"]',
          'img[src*="ext_tw_video_thumb"]',
          'img[src*="amplify_video_thumb"]',
          'img[alt*="视频"]',
          'img[alt*="Video"]'
        ].join(', ')
      )
    );
  }

  function hasPotentialMedia(article) {
    if (!article) {
      return false;
    }

    return Boolean(
      article.querySelector(
        [
          'div[data-testid="tweetPhoto"]',
          'a[href*="/photo/"]',
          'div[data-testid="videoPlayer"]',
          'div[data-testid="videoComponent"]',
          'div[data-testid="animatedGif"]',
          'video',
          'img[src*="pbs.twimg.com/media"]',
          'img[src*="ext_tw_video_thumb"]',
          'img[src*="amplify_video_thumb"]'
        ].join(', ')
      )
    );
  }

  function hasPotentialQuotedTweet(article) {
    return Boolean(findQuotedTweetScope(article));
  }

  function enqueueCapturedTweet(tweet) {
    if (!tweet?.tweetId) {
      return false;
    }

    const existingIndex = pendingTweets.findIndex((item) => item?.tweetId === tweet.tweetId);
    if (existingIndex >= 0) {
      const existing = pendingTweets[existingIndex];
      const merged = mergeCapturedTweet(existing, tweet);
      if (getTweetCompletenessScore(merged) <= getTweetCompletenessScore(existing)) {
        return false;
      }
      pendingTweets[existingIndex] = merged;
    } else {
      pendingTweets.push(tweet);
    }

    scheduleFlush();
    return true;
  }

  function scheduleArticleEnrichment(article, initialTweet) {
    const existingState = articleCaptureStates.get(article);
    if (existingState) {
      existingState.latestTweet = mergeCapturedTweet(existingState.latestTweet, initialTweet);
      return;
    }

    const state = {
      latestTweet: initialTweet,
      completed: false
    };
    articleCaptureStates.set(article, state);

    MEDIA_ENRICHMENT_DELAYS_MS.forEach((delayMs, index) => {
      window.setTimeout(() => {
        const isLastAttempt = index === MEDIA_ENRICHMENT_DELAYS_MS.length - 1;
        if (!state.completed && article.isConnected && isAllowedRoute()) {
          const enrichedTweet = extractTweetData(article);
          if (enrichedTweet?.tweetId === state.latestTweet?.tweetId) {
            const merged = mergeCapturedTweet(state.latestTweet, enrichedTweet);
            if (
              getTweetCompletenessScore(merged) >
              getTweetCompletenessScore(state.latestTweet)
            ) {
              state.latestTweet = merged;
              enqueueCapturedTweet({
                ...merged,
                captureRevision: 'enrichment'
              });
            }
          }
        }
        if (isLastAttempt) {
          state.completed = true;
        }
      }, delayMs);
    });
  }

  function mergeCapturedTweet(existing, incoming) {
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
      context: mergeNonEmptyObjects(existing.context, incoming.context)
    };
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

  function chooseLongerText(existing, incoming) {
    const existingText = typeof existing === 'string' ? existing : '';
    const incomingText = typeof incoming === 'string' ? incoming : '';
    return incomingText.length > existingText.length ? incoming : existing || incoming || null;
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

  function scheduleFlush() {
    if (flushTimerId !== null) {
      return;
    }
    flushTimerId = window.setTimeout(() => {
      flushTimerId = null;
      flushPendingTweets();
    }, FLUSH_DELAY_MS);
  }

  async function flushPendingTweets() {
    if (pendingTweets.length === 0) {
      return;
    }

    const payload = pendingTweets.splice(0, pendingTweets.length);
    try {
      await chrome.runtime.sendMessage({
        type: 'tweetsCaptured',
        tweets: payload
      });
    } catch (error) {
      console.error('twitter-stream-forwarder: failed to send tweets', error);
      pendingTweets.unshift(...payload);
      scheduleFlush();
    }
  }

  function extractTweetData(article, quotedDepth = 0) {
    const primaryScope = createPrimaryTweetScope(article);
    const permalinkAnchor = primaryScope.querySelector('a[href*="/status/"][role="link"]');
    if (!permalinkAnchor) {
      return null;
    }

    const href = permalinkAnchor.getAttribute('href');
    if (!href) {
      return null;
    }

    const permalink = normalizePermalink(href);
    const tweetId = extractTweetId(permalink);
    if (!tweetId) {
      return null;
    }

    const textContainer = primaryScope.querySelector('div[data-testid="tweetText"]');
    const timeElement = primaryScope.querySelector('time');
    const authorBlock =
      primaryScope.querySelector('div[data-testid="User-Name"]') ||
      primaryScope.querySelector('div[data-testid="User-Names"]');

    const authorDisplayName = authorBlock?.querySelector('span span')?.textContent?.trim() || null;
    const authorUsername = extractUsername(permalink) || extractUsernameFromAuthorBlock(authorBlock) || null;

    const profileLink = authorBlock?.querySelector('a[href^="/"][role="link"]');
    const authorProfileUrl = profileLink ? new URL(profileLink.getAttribute('href'), 'https://twitter.com').toString() : null;
    const authorAvatar = findAvatarUrl(primaryScope);

    const metrics = {
      replies: parseCountfromTestId(primaryScope.querySelector('div[data-testid="reply"]')),
      retweets: parseCountfromTestId(primaryScope.querySelector('div[data-testid="retweet"]')),
      quotes: parseCountfromTestId(primaryScope.querySelector('div[data-testid="quote"]')),
      likes: parseCountfromTestId(primaryScope.querySelector('div[data-testid="like"]')),
      bookmarks: parseCountfromTestId(primaryScope.querySelector('div[data-testid="bookmark"]')),
      views: parseCountfromTestId(primaryScope.querySelector('div[data-testid="view"]'))
    };

    // The live node keeps runtime-only video state such as currentSrc and duration.
    // extractMedia excludes nested tweet nodes, so quoted media is still handled separately.
    const media = extractMedia(article) || extractMedia(primaryScope);
    const normalizedQuotedDepth = Number.isInteger(quotedDepth) && quotedDepth >= 0 ? quotedDepth : 0;
    const quotedTweet = extractQuotedTweet(article, normalizedQuotedDepth + 1);

    return {
      tweetId,
      permalink,
      capturedAt: new Date().toISOString(),
      author: {
        displayName: authorDisplayName,
        username: authorUsername,
        profileUrl: authorProfileUrl,
        avatarUrl: authorAvatar
      },
      content: extractTweetContent(textContainer),
      createdAt: timeElement?.getAttribute('datetime') || null,
      language: textContainer?.getAttribute('lang') || primaryScope.getAttribute('lang') || null,
      metrics,
      media,
      quotedTweet
    };
  }

  function isNestedTweetArticle(article) {
    if (!(article instanceof HTMLElement)) {
      return false;
    }
    const parentTweet = article.parentElement?.closest?.('article[data-testid="tweet"]');
    return parentTweet instanceof HTMLElement;
  }

  function createPrimaryTweetScope(article) {
    if (!(article instanceof HTMLElement)) {
      return article;
    }
    const clone = article.cloneNode(true);
    clone.querySelectorAll?.('article[data-testid="tweet"]').forEach((nested) => nested.remove());
    return clone;
  }

  function extractTweetContent(textContainer) {
    const text = textContainer?.textContent?.trim() || null;
    const html = textContainer?.innerHTML || null;
    const entities = {
      mentions: [],
      hashtags: [],
      cashtags: [],
      urls: []
    };
    const segments = [];

    if (textContainer) {
      const seen = {
        mentions: new Set(),
        hashtags: new Set(),
        cashtags: new Set(),
        urls: new Set()
      };
      walkTweetContentNodes(textContainer, entities, segments, seen);
    }

    return {
      text,
      html,
      entities,
      segments
    };
  }

  function walkTweetContentNodes(node, entities, segments, seen) {
    node.childNodes.forEach((child) => {
      if (child.nodeType === Node.TEXT_NODE) {
        appendTextSegment(segments, child.textContent);
        return;
      }

      if (!(child instanceof HTMLElement)) {
        return;
      }

      if (child.tagName === 'BR') {
        appendTextSegment(segments, '\n', true);
        return;
      }

      if (child.tagName === 'A') {
        appendAnchorSegment(child, entities, segments, seen);
        return;
      }

      walkTweetContentNodes(child, entities, segments, seen);
    });
  }

  function appendTextSegment(segments, rawText, allowWhitespace = false) {
    if (typeof rawText !== 'string') {
      return;
    }

    const text = rawText.replace(/\u00A0/g, ' ');
    if (!allowWhitespace && !text.trim()) {
      return;
    }
    if (allowWhitespace && !text) {
      return;
    }

    const lastSegment = segments[segments.length - 1];
    if (lastSegment?.type === 'text') {
      lastSegment.text += text;
      return;
    }

    segments.push({
      type: 'text',
      text
    });
  }

  function appendAnchorSegment(anchor, entities, segments, seen) {
    const text = anchor.textContent?.replace(/\u00A0/g, ' ').trim() || '';
    const url = normalizeUrl(anchor.getAttribute('href') || anchor.href || null);
    const entity = classifyAnchorEntity(text, url);

    if (!entity) {
      return;
    }

    addContentEntity(entities, seen, entity);

    if (entity.type === 'url') {
      segments.push({
        type: 'url',
        text: entity.text,
        url: entity.url,
        displayUrl: entity.displayUrl
      });
      return;
    }

    if (entity.type === 'mention') {
      segments.push({
        type: 'mention',
        text: entity.text,
        username: entity.username,
        url: entity.url
      });
      return;
    }

    segments.push({
      type: entity.type,
      text: entity.text,
      tag: entity.tag,
      url: entity.url
    });
  }

  function classifyAnchorEntity(text, url) {
    const normalizedText = typeof text === 'string' ? text.trim() : '';
    const parsedUrl = safeParseUrl(url);
    const searchValue = parsedUrl ? safeDecodeURIComponent(parsedUrl.searchParams.get('q')) : '';

    if (normalizedText.startsWith('@')) {
      const username = normalizedText.replace(/^@+/, '').trim();
      if (username) {
        return {
          type: 'mention',
          text: normalizedText,
          username,
          url
        };
      }
    }

    if (normalizedText.startsWith('#')) {
      const tag = normalizedText.replace(/^#+/, '').trim();
      if (tag) {
        return {
          type: 'hashtag',
          text: normalizedText,
          tag,
          url
        };
      }
    }

    if (normalizedText.startsWith('$')) {
      const tag = normalizedText.replace(/^\$+/, '').trim();
      if (tag) {
        return {
          type: 'cashtag',
          text: normalizedText,
          tag,
          url
        };
      }
    }

    if (searchValue.startsWith('#')) {
      const tag = searchValue.replace(/^#+/, '').trim();
      if (tag) {
        return {
          type: 'hashtag',
          text: normalizedText || `#${tag}`,
          tag,
          url
        };
      }
    }

    if (searchValue.startsWith('$')) {
      const tag = searchValue.replace(/^\$+/, '').trim();
      if (tag) {
        return {
          type: 'cashtag',
          text: normalizedText || `$${tag}`,
          tag,
          url
        };
      }
    }

    if (parsedUrl) {
      const segments = parsedUrl.pathname.split('/').filter(Boolean);
      if (segments.length === 1 && /^[A-Za-z0-9_]{1,15}$/.test(segments[0])) {
        return {
          type: 'mention',
          text: normalizedText || `@${segments[0]}`,
          username: segments[0],
          url: parsedUrl.toString()
        };
      }

      if (segments[0] === 'hashtag' && segments[1]) {
        const tag = safeDecodeURIComponent(segments[1]).replace(/^#+/, '').trim();
        if (tag) {
          return {
            type: 'hashtag',
            text: normalizedText || `#${tag}`,
            tag,
            url: parsedUrl.toString()
          };
        }
      }
    }

    if (!normalizedText && !url) {
      return null;
    }

    return {
      type: 'url',
      text: normalizedText || url,
      url,
      displayUrl: normalizedText || null
    };
  }

  function addContentEntity(entities, seen, entity) {
    if (!entity || !entity.type) {
      return;
    }

    if (entity.type === 'mention') {
      addUniqueEntity(
        entities.mentions,
        seen.mentions,
        {
          text: entity.text,
          username: entity.username,
          url: entity.url
        },
        `${entity.username || ''}|${entity.url || ''}`
      );
      return;
    }

    if (entity.type === 'hashtag') {
      addUniqueEntity(
        entities.hashtags,
        seen.hashtags,
        {
          text: entity.text,
          tag: entity.tag,
          url: entity.url
        },
        `${entity.tag || ''}|${entity.url || ''}`
      );
      return;
    }

    if (entity.type === 'cashtag') {
      addUniqueEntity(
        entities.cashtags,
        seen.cashtags,
        {
          text: entity.text,
          tag: entity.tag,
          url: entity.url
        },
        `${entity.tag || ''}|${entity.url || ''}`
      );
      return;
    }

    if (entity.type === 'url') {
      addUniqueEntity(
        entities.urls,
        seen.urls,
        {
          text: entity.text,
          url: entity.url,
          displayUrl: entity.displayUrl
        },
        `${entity.text || ''}|${entity.url || ''}`
      );
    }
  }

  function addUniqueEntity(list, seen, value, key) {
    if (!key || seen.has(key)) {
      return;
    }
    seen.add(key);
    list.push(value);
  }

  function safeParseUrl(url) {
    if (!url || typeof url !== 'string') {
      return null;
    }

    try {
      return new URL(url, window.location.origin);
    } catch (error) {
      return null;
    }
  }

  function safeDecodeURIComponent(value) {
    if (!value || typeof value !== 'string') {
      return '';
    }

    try {
      return decodeURIComponent(value);
    } catch (error) {
      return value;
    }
  }

  async function expandTweetText(article) {
    let attempts = 0;

    while (attempts < 5) {
      const button = findShowMoreButton(article);
      if (!button) {
        break;
      }

      const textContainer = article.querySelector?.('div[data-testid="tweetText"]');
      const previousLength = textContainer?.textContent?.length ?? 0;

      await clickShowMoreButton(button);

      await waitFor(
        () => {
          const stillVisible = button.isConnected && button.offsetParent !== null;
          const updatedContainer = article.querySelector('div[data-testid="tweetText"]');
          const lengthIncreased = (updatedContainer?.textContent?.length ?? 0) > previousLength;
          return !stillVisible || lengthIncreased;
        },
        1200,
        80
      ).catch(() => {});

      attempts += 1;
      await new Promise((resolve) => window.requestAnimationFrame(resolve));
    }
  }

  async function clickShowMoreButton(button) {
    return new Promise((resolve) => {
      let done = false;
      let observer = null;
      const finish = () => {
        if (done) {
          return;
        }
        done = true;
        observer?.disconnect();
        window.clearTimeout(timeoutId);
        resolve();
      };

      observer = new MutationObserver(() => {
        if (!button.isConnected || button.getAttribute('aria-hidden') === 'true') {
          finish();
        }
      });

      observer.observe(button.parentElement || button, { childList: true, subtree: true });

      const timeoutId = window.setTimeout(finish, 600);

      window.requestAnimationFrame(() => {
        try {
          button.dispatchEvent(
            new MouseEvent('click', {
              bubbles: true,
              cancelable: true,
              view: window
            })
          );
        } catch (error) {
          try {
            button.click();
          } catch (clickError) {
            // ignore
          }
        }
      });
    });
  }

  function findShowMoreButton(article) {
    const selectors = [
      'button[data-testid="tweet-text-show-more"]',
      'button[data-testid="tweet-text-show-more-link"]',
      '[role="button"][data-testid="tweet-text-show-more"]',
      '[role="button"][data-testid="tweet-text-show-more-link"]',
      'div[data-testid="tweetText"] [role="button"][data-focusable="true"]'
    ];

    const candidates = Array.from(article.querySelectorAll?.(selectors.join(',')) || []);

    for (const candidate of candidates) {
      if (!(candidate instanceof HTMLElement)) {
        continue;
      }
      if (candidate.disabled) {
        continue;
      }
      const label = candidate.getAttribute('aria-label') || candidate.textContent || '';
      if (/show\s*more|显示更多|更多|もっと見|더 보기/i.test(label)) {
        return candidate;
      }
    }

    return null;
  }

  function waitFor(predicate, timeout = 1000, interval = 50) {
    return new Promise((resolve, reject) => {
      const start = Date.now();

      function check() {
        try {
          if (predicate()) {
            resolve();
            return;
          }
        } catch (error) {
          reject(error);
          return;
        }
        if (Date.now() - start >= timeout) {
          reject(new Error('waitFor timeout'));
          return;
        }
        window.setTimeout(check, interval);
      }

      check();
    });
  }

  function normalizePermalink(rawHref) {
    try {
      if (rawHref.startsWith('http')) {
        return rawHref;
      }
      const base = window.location.origin?.startsWith('http') ? window.location.origin : 'https://x.com';
      return new URL(rawHref, base).toString();
    } catch (error) {
      return rawHref;
    }
  }

  function extractTweetId(permalink) {
    if (!permalink) {
      return null;
    }
    try {
      const url = new URL(permalink);
      const segments = url.pathname.split('/').filter(Boolean);
      const statusIndex = segments.findIndex((segment) => segment === 'status');
      if (statusIndex !== -1 && segments[statusIndex + 1]) {
        return segments[statusIndex + 1];
      }
      const maybeId = segments[segments.length - 1];
      return maybeId || null;
    } catch (error) {
      return null;
    }
  }

  function extractUsername(permalink) {
    try {
      const url = new URL(permalink);
      const segments = url.pathname.split('/').filter(Boolean);
      return segments.length > 0 ? segments[0] : null;
    } catch (error) {
      return null;
    }
  }

  function extractUsernameFromAuthorBlock(authorBlock) {
    if (!authorBlock) {
      return null;
    }
    const handle = authorBlock.querySelector('a[href^="/"] span');
    const text = handle?.textContent?.trim();
    if (!text) {
      return null;
    }
    return text.replace(/^@/, '') || null;
  }

  function findAvatarUrl(article) {
    const avatarImage = article.querySelector('img[src*="profile_images"]') || article.querySelector('img[alt*="profile picture"]');
    return avatarImage?.getAttribute('src') || null;
  }

  function parseCountfromTestId(element) {
    if (!element) {
      return null;
    }
    const labelled = element.getAttribute('aria-label') || element.textContent || '';
    const parsed = parseTwitterCount(labelled);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function parseTwitterCount(text) {
    if (!text) {
      return NaN;
    }
    const normalized = String(text)
      .replace(/,/g, '')
      .replace(/\s+/g, '')
      .replace(/万/g, 'W')
      .replace(/亿/g, 'Y');
    const match = normalized.match(/([0-9]*\.?[0-9]+)\s*(K|M|B|W|Y)?/i);
    if (!match) {
      return NaN;
    }
    const value = Number.parseFloat(match[1]);
    const unit = match[2]?.toUpperCase();
    if (!unit) {
      return value;
    }
    if (unit === 'K') {
      return value * 1_000;
    }
    if (unit === 'M') {
      return value * 1_000_000;
    }
    if (unit === 'B') {
      return value * 1_000_000_000;
    }
    if (unit === 'W') {
      return value * 10_000;
    }
    if (unit === 'Y') {
      return value * 100_000_000;
    }
    return value;
  }

  function extractMedia(article) {
    const media = [];
    const seen = new Set();

    const add = (item) => {
      if (!item || !item.src) {
        return;
      }
      const key = `${item.type}:${item.src}`;
      if (seen.has(key)) {
        return;
      }
      seen.add(key);
      media.push(item);
    };

    const videoPosters = collectVideoPosterCandidates(article);
    const usedVideoPosters = new Set();

    const takeVideoPoster = (preferredUrl) => {
      const preferredKey = extractVideoMediaKey(preferredUrl);
      const matching = videoPosters.find((item) => {
        if (usedVideoPosters.has(item.src)) {
          return false;
        }
        const candidateKey = extractVideoMediaKey(item.src);
        return preferredKey && candidateKey && preferredKey === candidateKey;
      });
      const candidate = matching || videoPosters.find((item) => !usedVideoPosters.has(item.src));
      if (candidate) {
        usedVideoPosters.add(candidate.src);
      }
      return candidate || null;
    };

    const videoNodes = Array.from(
      article.querySelectorAll(
        'div[data-testid="videoPlayer"] video, div[data-testid="videoComponent"] video, video'
      )
    ).filter((video) => isNodeInMediaScope(video, article));
    videoNodes.forEach((video) => {
      const src = resolveVideoSrc(video);
      const nativePoster = normalizeUrl(video.getAttribute('poster') || video.poster || null);
      const posterCandidate = nativePoster ? null : takeVideoPoster(src);
      const poster = nativePoster || posterCandidate?.src || null;
      if (nativePoster) {
        takeVideoPoster(nativePoster);
      }
      const playbackUrl = resolveVideoPlaybackUrl(src, poster);
      const stableSrc = src || playbackUrl || poster;
      if (!stableSrc) {
        return;
      }
      const isGif = Boolean(video.closest('div[data-testid="animatedGif"]'));
      add({
        type: isGif ? 'gif' : 'video',
        src: stableSrc,
        poster,
        playbackUrl,
        duration: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null
      });
    });

    videoPosters.forEach((candidate) => {
      if (usedVideoPosters.has(candidate.src)) {
        return;
      }
      const playbackUrl = resolveVideoPlaybackUrl(null, candidate.src);
      add({
        type: candidate.type,
        src: playbackUrl || candidate.src,
        poster: candidate.src,
        playbackUrl,
        duration: null
      });
    });

    const imageContainers = Array.from(
      article.querySelectorAll(
        [
          'div[data-testid="tweetPhoto"]',
          'div[data-testid="tweetPhoto"] img',
          'picture img',
          'div[data-testid="card.wrapper"] img',
          'div[data-testid="cardThumbnail"]',
          'div[aria-label="Image"]'
        ].join(', ')
      )
    ).filter((node) => isNodeInMediaScope(node, article));
    imageContainers.forEach((node) => {
      const img = node instanceof HTMLImageElement ? node : node.querySelector?.('img');
      const src = resolveMediaSrc(img || node);
      if (!src || !isTweetMediaImage(img, src) || isVideoPosterUrl(src, img)) {
        return;
      }
      add({
        type: 'image',
        src,
        alt: img?.getAttribute('alt') || node.getAttribute('aria-label') || null
      });
    });

    return media.length > 0 ? media : null;
  }

  function collectVideoPosterCandidates(article) {
    const candidates = [];
    const seen = new Set();
    const nodes = Array.from(
      article.querySelectorAll(
        [
          'img[src*="tweet_video_thumb"]',
          'img[src*="ext_tw_video_thumb"]',
          'img[src*="amplify_video_thumb"]',
          'img[src*="animated_gif"]',
          'img[alt*="视频"]',
          'img[alt*="Video"]'
        ].join(', ')
      )
    ).filter((node) => isNodeInMediaScope(node, article));

    nodes.forEach((img) => {
      const src = resolveMediaSrc(img);
      if (!src || seen.has(src) || !isVideoPosterUrl(src, img)) {
        return;
      }
      seen.add(src);
      candidates.push({
        type: /tweet_video_thumb|animated_gif/i.test(src) ? 'gif' : 'video',
        src
      });
    });

    return candidates;
  }

  function isVideoPosterUrl(url, element) {
    const alt = element?.getAttribute?.('alt') || '';
    return Boolean(
      /(?:tweet_video_thumb|ext_tw_video_thumb|amplify_video_thumb|animated_gif)/i.test(url || '') ||
        /视频|\bvideo\b/i.test(alt)
    );
  }

  function isTweetMediaImage(img, src) {
    if (!src) {
      return false;
    }
    if (/profile_images|emoji|abs-0\.twimg\.com/i.test(src)) {
      return false;
    }
    if (img?.closest?.('[data-testid="Tweet-User-Avatar"], [data-testid="UserAvatar-Container"]')) {
      return false;
    }
    return true;
  }

  function isNodeInMediaScope(node, scope) {
    const rootArticle = scope?.matches?.('article[data-testid="tweet"]')
      ? scope
      : scope?.closest?.('article[data-testid="tweet"]');
    if (!rootArticle) {
      return true;
    }
    return node?.closest?.('article[data-testid="tweet"]') === rootArticle;
  }

  function extractVideoMediaKey(url) {
    if (!url || typeof url !== 'string') {
      return null;
    }
    const match = url.match(
      /(?:amplify_video(?:_thumb)?|ext_tw_video(?:_thumb)?|tweet_video(?:_thumb)?)\/([^/?]+)/i
    );
    return match?.[1]?.replace(/\.[a-z0-9]+$/i, '') || null;
  }

  function resolveVideoPlaybackUrl(src, poster) {
    if (src && !src.startsWith('blob:') && isLikelyVideoPlaybackUrl(src)) {
      return src;
    }

    const tweetVideoMatch = poster?.match(/tweet_video_thumb\/([^/?]+?)(?:\.[a-z0-9]+)?(?:\?|$)/i);
    if (tweetVideoMatch?.[1]) {
      return `https://video.twimg.com/tweet_video/${tweetVideoMatch[1]}.mp4`;
    }

    const mediaKey = extractVideoMediaKey(poster) || extractVideoMediaKey(src);
    if (!mediaKey || typeof performance?.getEntriesByType !== 'function') {
      return null;
    }

    const candidates = performance
      .getEntriesByType('resource')
      .map((entry) => (typeof entry?.name === 'string' ? entry.name : ''))
      .filter(
        (url) =>
          url.includes('video.twimg.com') &&
          url.includes(mediaKey) &&
          isLikelyVideoPlaybackUrl(url)
      )
      .sort((left, right) => Number(/\.mp4(?:\?|$)/i.test(right)) - Number(/\.mp4(?:\?|$)/i.test(left)));

    return candidates[0] || null;
  }

  function isLikelyVideoPlaybackUrl(url) {
    return typeof url === 'string' && /(?:\.mp4|\.m3u8)(?:\?|$)/i.test(url);
  }

  function isPromotedArticle(article) {
    if (!article) {
      return false;
    }

    if (article.querySelector('[data-testid="placementTracking"]')) {
      return true;
    }

    if (article.querySelector('svg[data-testid="icon-ad"]')) {
      return true;
    }

    const ariaPromoted = article.querySelector('[aria-label="Promoted"], [aria-label="广告"], [aria-label="推广"]');
    if (ariaPromoted) {
      return true;
    }

    const contextNode = article.querySelector('[data-testid="socialContext"]');
    const contextText = contextNode?.textContent?.trim().toLowerCase();
    if (contextText && PROMOTED_KEYWORDS.some((keyword) => contextText.includes(keyword))) {
      return true;
    }

    const spans = article.querySelectorAll('span');
    for (const span of spans) {
      const text = span.textContent?.trim().toLowerCase();
      if (!text) {
        continue;
      }
      if (PROMOTED_KEYWORDS.some((keyword) => text === keyword || text.startsWith(`${keyword} ·`) || text.endsWith(`· ${keyword}`))) {
        return true;
      }
    }

    return false;
  }

  function resolveMediaSrc(element) {
    if (!element) {
      return null;
    }

    const attrCandidates = [
      element.getAttribute?.('src'),
      element.getAttribute?.('data-src'),
      element.getAttribute?.('data-image'),
      element.getAttribute?.('data-image-url'),
      element.getAttribute?.('data-full-src'),
      element.getAttribute?.('data-url'),
      element.getAttribute?.('data-testid-url'),
      element.currentSrc || null
    ].filter(Boolean);

    for (const raw of attrCandidates) {
      const normalized = normalizeUrl(raw);
      if (normalized) {
        return normalized;
      }
    }

    const srcset = element.getAttribute?.('srcset');
    if (srcset) {
      const parts = srcset.split(',').map((part) => part.trim().split(' ')[0]).filter(Boolean);
      if (parts.length) {
        const normalized = normalizeUrl(parts[parts.length - 1]);
        if (normalized) {
          return normalized;
        }
      }
    }

    if (element.tagName === 'VIDEO') {
      const poster = element.getAttribute('poster') || element.poster;
      if (poster) {
        const normalizedPoster = normalizeUrl(poster);
        if (normalizedPoster) {
          return normalizedPoster;
        }
      }
    }

    const inlineStyle = element.getAttribute?.('style');
    const inlineUrl = extractUrlFromStyle(inlineStyle);
    if (inlineUrl) {
      const normalizedInline = normalizeUrl(inlineUrl);
      if (normalizedInline) {
        return normalizedInline;
      }
    }

    const computed = window.getComputedStyle(element);
    const background = computed?.getPropertyValue('background-image');
    const backgroundUrl = extractUrlFromStyle(background);
    if (backgroundUrl) {
      const normalizedBg = normalizeUrl(backgroundUrl);
      if (normalizedBg) {
        return normalizedBg;
      }
    }

    const nestedSource = element.querySelector?.('source[src]');
    if (nestedSource) {
      const normalizedSource = normalizeUrl(nestedSource.getAttribute('src'));
      if (normalizedSource) {
        return normalizedSource;
      }
    }

    return null;
  }

  function resolveVideoSrc(video) {
    if (!video) {
      return null;
    }
    const directSrc = video.getAttribute('src') || video.currentSrc;
    if (directSrc) {
      const normalized = normalizeUrl(directSrc);
      if (normalized) {
        return normalized;
      }
    }
    const sourceNode = video.querySelector('source[src]');
    if (sourceNode) {
      const normalized = normalizeUrl(sourceNode.getAttribute('src'));
      if (normalized) {
        return normalized;
      }
    }
    const poster = video.getAttribute('poster') || video.poster;
    if (poster) {
      return normalizeUrl(poster);
    }
    return null;
  }

  function extractUrlFromStyle(styleValue) {
    if (!styleValue || typeof styleValue !== 'string') {
      return null;
    }
    const match = styleValue.match(/url\(["']?(.*?)["']?\)/);
    return match ? match[1] : null;
  }

  function normalizeUrl(raw) {
    if (!raw || typeof raw !== 'string') {
      return null;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      return null;
    }
    try {
      if (trimmed.startsWith('http') || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) {
        return trimmed;
      }
      return new URL(trimmed, window.location.origin).toString();
    } catch (error) {
      return trimmed;
    }
  }

  function extractQuotedTweet(article, quotedDepth = 0) {
    if (!Number.isInteger(quotedDepth) || quotedDepth < 1) {
      quotedDepth = 1;
    }
    if (quotedDepth > MAX_QUOTED_TWEET_DEPTH) {
      return null;
    }
    const quoted = findQuotedTweetScope(article);
    if (!quoted) {
      return null;
    }
    return extractTweetData(quoted, quotedDepth);
  }

  function findQuotedTweetScope(article) {
    if (!article?.querySelector) {
      return null;
    }

    const explicitContainer = article.querySelector('div[data-testid="quoted-tweet"]');
    if (explicitContainer) {
      return (
        explicitContainer.querySelector('article[data-testid="tweet"]') || explicitContainer
      );
    }

    const rootPermalink = article.querySelector('a[href*="/status/"][role="link"]');
    const rootHref = rootPermalink?.getAttribute('href');
    if (!rootHref) {
      return null;
    }
    const rootTweetId = extractTweetId(normalizePermalink(rootHref));
    if (!rootTweetId) {
      return null;
    }

    const statusLinks = article.querySelectorAll('a[href*="/status/"]');
    for (const link of statusLinks) {
      const href = link.getAttribute('href');
      if (!href) {
        continue;
      }
      const linkedTweetId = extractTweetId(normalizePermalink(href));
      if (!linkedTweetId || linkedTweetId === rootTweetId) {
        continue;
      }

      const nestedArticle = link.closest('article[data-testid="tweet"]');
      if (nestedArticle && nestedArticle !== article) {
        return nestedArticle;
      }

      const roleContainer = link.closest('div[role="link"]');
      if (
        roleContainer &&
        article.contains(roleContainer) &&
        roleContainer.querySelector(
          'div[data-testid="User-Name"], div[data-testid="tweetText"], div[data-testid="tweetPhoto"]'
        )
      ) {
        return roleContainer;
      }
    }

    return null;
  }

  async function handleSyncCapturePage(message) {
    const sourceType = typeof message.sourceType === 'string' ? message.sourceType.trim() : '';
    const extractor = getSyncCaptureExtractor(sourceType);
    if (!extractor) {
      return buildSyncCapturePayload({
        ok: false,
        status: 'failed',
        sourceType: sourceType || 'unknown',
        requestId: message.requestId,
        url: message.url,
        error: `Unsupported sync capture source: ${sourceType || 'unknown'}`
      });
    }
    return extractor(message);
  }

  function getSyncCaptureExtractor(sourceType) {
    if (sourceType === 'x_tweet') {
      return captureXTweetThreadSync;
    }
    return null;
  }

  async function captureXTweetThreadSync(message) {
    const requestId =
      typeof message.requestId === 'string' && message.requestId.trim()
        ? message.requestId.trim()
        : `sync-${Date.now()}`;
    const requestedUrl =
      typeof message.url === 'string' && message.url.trim() ? normalizePermalink(message.url.trim()) : window.location.href;
    const sourceType = 'x_tweet';
    const timeoutMs = normalizeSyncCaptureTimeoutMs(message.timeoutSec);
    const timeoutAt = Date.now() + timeoutMs;
    const rootTweetId = extractTweetId(requestedUrl);
    const includeReplies = message.options?.includeReplies !== false;
    const includeNestedReplies = message.options?.includeNestedReplies !== false;
    const includeQuotedSummary = message.options?.includeQuotedSummary !== false;

    if (!rootTweetId) {
      return buildSyncCapturePayload({
        ok: false,
        status: 'failed',
        sourceType,
        requestId,
        url: requestedUrl,
        error: 'URL does not point to a valid tweet detail page'
      });
    }

    if (isLikelyLoginPage()) {
      return buildSyncCapturePayload({
        ok: false,
        status: 'login_required',
        sourceType,
        requestId,
        url: requestedUrl,
        error: 'X login is required before sync capture can run'
      });
    }

    let rootArticle = findRootTweetArticle(rootTweetId);
    while (!rootArticle && Date.now() < timeoutAt) {
      await sleep(SYNC_CAPTURE_POLL_INTERVAL_MS);
      if (isLikelyLoginPage()) {
        return buildSyncCapturePayload({
          ok: false,
          status: 'login_required',
          sourceType,
          requestId,
          url: requestedUrl,
          error: 'X login is required before sync capture can run'
        });
      }
      rootArticle = findRootTweetArticle(rootTweetId);
    }

    if (!rootArticle) {
      return buildSyncCapturePayload({
        ok: false,
        status: 'timeout',
        sourceType,
        requestId,
        url: requestedUrl,
        error: 'Root tweet did not appear before timeout'
      });
    }

    const stability = await collectConversationThread(rootTweetId, timeoutAt);
    rootArticle = findRootTweetArticle(rootTweetId) || rootArticle;

    try {
      const data = buildXTweetThreadData({
        requestedUrl,
        rootTweetId,
        rootArticle,
        includeReplies,
        includeNestedReplies,
        includeQuotedSummary,
        collectionState: stability
      });

      if (stability.timedOut) {
        return buildSyncCapturePayload({
          ok: false,
          status: 'timeout',
          sourceType,
          requestId,
          url: requestedUrl,
          error: 'Sync capture timed out before replies stabilized',
          partial: data
        });
      }

      return buildSyncCapturePayload({
        ok: true,
        status: 'complete',
        sourceType,
        requestId,
        url: requestedUrl,
        data
      });
    } catch (error) {
      return buildSyncCapturePayload({
        ok: false,
        status: 'failed',
        sourceType,
        requestId,
        url: requestedUrl,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }

  function buildXTweetThreadData({
    requestedUrl,
    rootTweetId,
    rootArticle,
    includeReplies,
    includeNestedReplies,
    includeQuotedSummary,
    collectionState
  }) {
    const rawRootTweet = extractTweetData(rootArticle);
    if (!rawRootTweet) {
      throw new Error('Root tweet could not be extracted');
    }

    const rootTweet = sanitizeTweetForSyncCapture(rawRootTweet, includeQuotedSummary);
    const replies = includeReplies
      ? collectLoadedReplies({
          rootTweetId,
          rootArticle,
          includeNestedReplies,
          includeQuotedSummary
        })
      : [];
    const nestedReplyCountLoaded = replies.filter((reply) => (reply.conversation?.depth || 1) > 1).length;

    return {
      entityType: 'x_tweet_thread',
      rootTweet,
      replies,
      page: {
        url: window.location.href,
        requestedUrl,
        title: document.title || null,
        capturedAt: new Date().toISOString(),
        loadedReplyCount: replies.length,
        collectedArticleCount: Number.isFinite(collectionState?.articleCount)
          ? collectionState.articleCount
          : replies.length + 1,
        scrollCount: Number.isFinite(collectionState?.scrollCount) ? collectionState.scrollCount : 0
      },
      summary: {
        replyCountLoaded: replies.length,
        nestedReplyCountLoaded,
        hasMoreHiddenReplies: hasHiddenReplyExpansionHint(),
        idleRounds: Number.isFinite(collectionState?.idleRounds) ? collectionState.idleRounds : 0
      }
    };
  }

  function collectLoadedReplies({ rootTweetId, rootArticle, includeNestedReplies, includeQuotedSummary }) {
    const baseLeft = rootArticle.getBoundingClientRect().left;
    const articles = getConversationArticles(rootTweetId).slice(1);
    const seenTweetIds = new Set();
    const rawReplies = [];

    for (const article of articles) {
      const tweet = extractTweetData(article);
      if (!tweet || !tweet.tweetId || tweet.tweetId === rootTweetId || seenTweetIds.has(tweet.tweetId)) {
        continue;
      }

      seenTweetIds.add(tweet.tweetId);
      rawReplies.push({
        tweet: sanitizeTweetForSyncCapture(tweet, includeQuotedSummary),
        depth: estimateConversationDepth(article, baseLeft)
      });
    }

    const stack = [{ tweetId: rootTweetId, depth: 0 }];
    const replies = [];

    rawReplies.forEach((entry, index) => {
      const depth = entry.depth;
      while (stack.length > 0 && stack[stack.length - 1].depth >= depth) {
        stack.pop();
      }
      const parent = stack[stack.length - 1] || { tweetId: rootTweetId };
      const reply = {
        ...entry.tweet,
        conversation: {
          rootTweetId,
          parentTweetId: depth <= 1 ? rootTweetId : parent.tweetId || null,
          depth,
          position: index
        }
      };
      stack.push({
        tweetId: entry.tweet.tweetId,
        depth
      });
      replies.push(reply);
    });

    if (includeNestedReplies) {
      return replies;
    }

    return replies.filter((reply) => (reply.conversation?.depth || 1) <= 1);
  }

  function sanitizeTweetForSyncCapture(tweet, includeQuotedSummary) {
    if (!tweet || typeof tweet !== 'object') {
      return tweet;
    }

    return {
      ...tweet,
      author: tweet.author ? { ...tweet.author } : null,
      content: tweet.content
        ? {
            text: tweet.content.text || null,
            html: tweet.content.html || null,
            entities: tweet.content.entities
              ? {
                  mentions: Array.isArray(tweet.content.entities.mentions) ? [...tweet.content.entities.mentions] : [],
                  hashtags: Array.isArray(tweet.content.entities.hashtags) ? [...tweet.content.entities.hashtags] : [],
                  cashtags: Array.isArray(tweet.content.entities.cashtags) ? [...tweet.content.entities.cashtags] : [],
                  urls: Array.isArray(tweet.content.entities.urls) ? [...tweet.content.entities.urls] : []
                }
              : {
                  mentions: [],
                  hashtags: [],
                  cashtags: [],
                  urls: []
                },
            segments: Array.isArray(tweet.content.segments) ? [...tweet.content.segments] : []
          }
        : null,
      metrics: tweet.metrics ? { ...tweet.metrics } : null,
      media: Array.isArray(tweet.media) ? [...tweet.media] : [],
      quotedTweet: includeQuotedSummary ? summarizeQuotedTweet(tweet.quotedTweet) : null
    };
  }

  function summarizeQuotedTweet(tweet) {
    if (!tweet || typeof tweet !== 'object') {
      return null;
    }

    return {
      tweetId: tweet.tweetId || null,
      permalink: tweet.permalink || null,
      author: tweet.author ? { ...tweet.author } : null,
      content: {
        text: tweet.content?.text || null
      },
      createdAt: tweet.createdAt || null,
      language: tweet.language || null,
      metrics: tweet.metrics ? { ...tweet.metrics } : null,
      media: Array.isArray(tweet.media) ? [...tweet.media] : []
    };
  }

  function buildSyncCapturePayload({ ok, status, sourceType, requestId, url, error, data, partial }) {
    const payload = {
      ok: Boolean(ok),
      status: status || (ok ? 'complete' : 'failed'),
      sourceType: sourceType || 'unknown',
      requestId:
        typeof requestId === 'string' && requestId.trim() ? requestId.trim() : `sync-${Date.now()}`,
      url: typeof url === 'string' && url.trim() ? normalizePermalink(url.trim()) : window.location.href,
      capturedAt: new Date().toISOString()
    };

    if (typeof error === 'string' && error.trim()) {
      payload.error = error.trim();
    }
    if (data !== undefined) {
      payload.data = data;
    }
    if (partial !== undefined) {
      payload.partial = partial;
    }

    return payload;
  }

  function normalizeSyncCaptureTimeoutMs(value) {
    const numeric = Number(value);
    const seconds = Number.isFinite(numeric) ? Math.round(numeric) : SYNC_CAPTURE_DEFAULT_TIMEOUT_SEC;
    const clamped = Math.min(SYNC_CAPTURE_MAX_TIMEOUT_SEC, Math.max(SYNC_CAPTURE_MIN_TIMEOUT_SEC, seconds));
    return clamped * 1000;
  }

  function findRootTweetArticle(rootTweetId) {
    if (!rootTweetId) {
      return null;
    }

    const articles = Array.from(document.querySelectorAll('article[data-testid="tweet"]'));
    return (
      articles.find((article) => {
        if (!(article instanceof HTMLElement) || isNestedTweetArticle(article) || isPromotedArticle(article)) {
          return false;
        }
        return getArticleTweetId(article) === rootTweetId;
      }) || null
    );
  }

  function getConversationArticles(rootTweetId) {
    const articles = Array.from(document.querySelectorAll('article[data-testid="tweet"]')).filter(
      (article) =>
        article instanceof HTMLElement && !isNestedTweetArticle(article) && !isPromotedArticle(article)
    );
    const rootIndex = articles.findIndex((article) => getArticleTweetId(article) === rootTweetId);
    if (rootIndex === -1) {
      return [];
    }
    return articles.slice(rootIndex);
  }

  function getArticleTweetId(article) {
    if (!(article instanceof HTMLElement)) {
      return null;
    }
    const permalinkAnchor = article.querySelector('a[href*="/status/"][role="link"]');
    const href = permalinkAnchor?.getAttribute('href');
    if (!href) {
      return null;
    }
    return extractTweetId(normalizePermalink(href));
  }

  async function expandConversationTweets(rootTweetId, timeoutAt) {
    const articles = pickConversationArticlesForExpansion(rootTweetId);
    for (const article of articles) {
      if (Date.now() >= timeoutAt) {
        return;
      }
      await expandTweetText(article).catch(() => {});
    }
  }

  function pickConversationArticlesForExpansion(rootTweetId) {
    const articles = getConversationArticles(rootTweetId);
    if (articles.length <= SYNC_CAPTURE_EXPAND_BATCH_SIZE) {
      return articles;
    }

    const rootArticle = articles[0];
    const tail = articles.slice(-Math.max(1, SYNC_CAPTURE_EXPAND_BATCH_SIZE - 1));
    return [rootArticle, ...tail.filter((article) => article !== rootArticle)];
  }

  async function collectConversationThread(rootTweetId, timeoutAt) {
    let lastCount = -1;
    let stableStreak = 0;
    let scrollCount = 0;

    while (Date.now() < timeoutAt) {
      await expandConversationTweets(rootTweetId, timeoutAt);
      const count = getConversationArticles(rootTweetId).length;
      if (count > 0 && count === lastCount) {
        stableStreak += 1;
      } else {
        stableStreak = 0;
      }
      lastCount = count;

      if (count > 0 && stableStreak >= SYNC_CAPTURE_IDLE_ROUNDS) {
        return { timedOut: false, articleCount: count, idleRounds: stableStreak, scrollCount };
      }

      if (scrollCount >= SYNC_CAPTURE_MAX_SCROLLS) {
        return { timedOut: false, articleCount: count, idleRounds: stableStreak, scrollCount };
      }

      const scrolled = scrollConversationThread();
      if (scrolled) {
        scrollCount += 1;
        await sleep(SYNC_CAPTURE_SCROLL_WAIT_MS);
        continue;
      }

      await sleep(SYNC_CAPTURE_POLL_INTERVAL_MS);
    }

    return {
      timedOut: true,
      articleCount: lastCount > 0 ? lastCount : getConversationArticles(rootTweetId).length,
      idleRounds: stableStreak,
      scrollCount
    };
  }

  function scrollConversationThread() {
    const doc = document.documentElement;
    if (!doc) {
      return false;
    }

    const currentY = window.scrollY;
    const maxY = Math.max(0, doc.scrollHeight - window.innerHeight);
    if (currentY >= maxY - 8) {
      return false;
    }

    const nextY = Math.min(maxY, currentY + Math.max(520, Math.round(window.innerHeight * 0.8)));
    if (nextY <= currentY + 8) {
      return false;
    }

    window.scrollTo({
      top: nextY,
      behavior: 'auto'
    });
    return true;
  }

  function estimateConversationDepth(article, baseLeft) {
    const rect = article.getBoundingClientRect();
    if (!Number.isFinite(rect.left) || !Number.isFinite(baseLeft)) {
      return 1;
    }
    const delta = Math.max(0, rect.left - baseLeft);
    if (delta < 20) {
      return 1;
    }
    return Math.max(1, Math.round(delta / 24) + 1);
  }

  function hasHiddenReplyExpansionHint() {
    const candidates = Array.from(document.querySelectorAll('button, [role="button"], a[href]')).slice(0, 200);
    return candidates.some((candidate) => {
      const label = candidate.getAttribute?.('aria-label') || candidate.textContent || '';
      if (!label) {
        return false;
      }
      return /(reply|repl|conversation|回复|回覆|对话)/i.test(label) && /(show|more|更多|查看|展开)/i.test(label);
    });
  }

  function isLikelyLoginPage() {
    const normalizedPath = normalizePathname(window.location.pathname.toLowerCase());
    if (
      normalizedPath === '/login' ||
      normalizedPath === '/signup' ||
      normalizedPath.startsWith('/i/flow/login')
    ) {
      return true;
    }

    const title = document.title || '';
    if (/log in|sign in|登录/i.test(title) && !document.querySelector('article[data-testid="tweet"]')) {
      return true;
    }

    const bodyText = document.body?.innerText?.slice(0, 1200) || '';
    return /登录 X|sign in to x|log in to x|登录到 x/i.test(bodyText);
  }

  function sleep(ms) {
    return new Promise((resolve) => {
      window.setTimeout(resolve, ms);
    });
  }

  function scanExistingTweets() {
    document.querySelectorAll('article[data-testid="tweet"]').forEach(ingestArticle);
  }

  function start() {
    observer.observe(document.body, { childList: true, subtree: true });
    scanExistingTweets();
  }

  start();
})();
