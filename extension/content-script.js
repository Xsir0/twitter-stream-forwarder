(function () {
  if (window.__twitterStreamForwarderInitialized) {
    return;
  }
  window.__twitterStreamForwarderInitialized = true;

  const pendingTweets = [];
  const observedArticles = new WeakSet();
  let flushTimerId = null;
  const FLUSH_DELAY_MS = 2000;
  const ALLOWED_PATHS = new Set(['/home', '/i/bookmarks']);
  const ALLOWED_HOSTS = new Set(['x.com']);
  const PROMOTED_KEYWORDS = ['promoted', '推广', '广告', '赞助', 'sponsored'];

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
    if (node.matches?.('article[data-testid="tweet"]')) {
      ingestArticle(node);
    }

    const nestedTweets = node.querySelectorAll?.('article[data-testid="tweet"]');
    if (nestedTweets?.length) {
      nestedTweets.forEach(ingestArticle);
    }
  }

  function ingestArticle(article) {
    if (observedArticles.has(article)) {
      return;
    }
    observedArticles.add(article);

    processArticle(article).catch((error) => {
      console.warn('twitter-stream-forwarder: failed to process article', error);
    });
  }

  async function processArticle(article) {
    if (!isAllowedRoute()) {
      return;
    }

    if (isPromotedArticle(article)) {
      return;
    }

    await expandTweetText(article);

    const tweet = extractTweetData(article);
    if (!tweet) {
      return;
    }

    pendingTweets.push(tweet);
    scheduleFlush();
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

  function extractTweetData(article) {
    const permalinkAnchor = article.querySelector('a[href*="/status/"][role="link"]');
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

    const textContainer = article.querySelector('div[data-testid="tweetText"]');
    const timeElement = article.querySelector('time');
    const authorBlock = article.querySelector('div[data-testid="User-Name"]') || article.querySelector('div[data-testid="User-Names"]');

    const authorDisplayName = authorBlock?.querySelector('span span')?.textContent?.trim() || null;
    const authorUsername = extractUsername(permalink) || extractUsernameFromAuthorBlock(authorBlock) || null;

    const profileLink = authorBlock?.querySelector('a[href^="/"][role="link"]');
    const authorProfileUrl = profileLink ? new URL(profileLink.getAttribute('href'), 'https://twitter.com').toString() : null;
    const authorAvatar = findAvatarUrl(article);

    const metrics = {
      replies: parseCountfromTestId(article.querySelector('div[data-testid="reply"]')),
      retweets: parseCountfromTestId(article.querySelector('div[data-testid="retweet"]')),
      quotes: parseCountfromTestId(article.querySelector('div[data-testid="quote"]')),
      likes: parseCountfromTestId(article.querySelector('div[data-testid="like"]')),
      views: parseCountfromTestId(article.querySelector('div[data-testid="view"]'))
    };

    const media = extractMedia(article);
    const quotedTweet = extractQuotedTweet(article);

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
      content: {
        text: textContainer?.textContent?.trim() || null,
        html: textContainer?.innerHTML || null
      },
      createdAt: timeElement?.getAttribute('datetime') || null,
      language: article.getAttribute('lang') || null,
      metrics,
      media,
      quotedTweet
    };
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
      '[role="button"][data-focusable="true"]:not([data-testid])'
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
    const match = text.replace(/,/g, '').match(/([0-9]*\.?[0-9]+)\s*(K|M|B)?/i);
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

    const imageContainers = article.querySelectorAll(
      [
        'div[data-testid="tweetPhoto"]',
        'div[data-testid="tweetPhoto"] img',
        'picture img',
        'div[data-testid="card.wrapper"] img',
        'div[data-testid="cardThumbnail"]',
        'div[aria-label="Image"]'
      ].join(', ')
    );
    imageContainers.forEach((node) => {
      const img = node instanceof HTMLImageElement ? node : node.querySelector?.('img');
      const src = resolveMediaSrc(img || node);
      if (!src) {
        return;
      }
      add({
        type: 'image',
        src,
        alt: img?.getAttribute('alt') || node.getAttribute('aria-label') || null
      });
    });

    const videoNodes = article.querySelectorAll(
      'div[data-testid="videoPlayer"] video, div[data-testid="videoComponent"] video, video'
    );
    videoNodes.forEach((video) => {
      const src = resolveVideoSrc(video);
      if (!src) {
        return;
      }
      const isGif = Boolean(video.closest('div[data-testid="animatedGif"]'));
      add({
        type: isGif ? 'gif' : 'video',
        src,
        poster: normalizeUrl(video.getAttribute('poster') || video.poster || null),
        duration: Number.isFinite(video.duration) ? video.duration : null
      });
    });

    const gifImages = article.querySelectorAll('img[src*="tweet_video"], img[src*="animated_gif"]');
    gifImages.forEach((img) => {
      const src = resolveMediaSrc(img);
      if (!src) {
        return;
      }
      add({
        type: 'gif',
        src,
        alt: img.getAttribute('alt') || null
      });
    });

    return media.length > 0 ? media : null;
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

  function extractQuotedTweet(article) {
    const quoted = article.querySelector('div[data-testid="quoted-tweet"] article[data-testid="tweet"]');
    if (!quoted) {
      return null;
    }
    return extractTweetData(quoted);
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
