(function () {
  const summaryQueueEl = document.getElementById('summaryQueue');
  const summaryCapturedEl = document.getElementById('summaryCaptured');
  const summaryLastFlushEl = document.getElementById('summaryLastFlush');
  const summaryLastFlushValueEl = summaryLastFlushEl?.querySelector('.value');
  const emptyStateEl = document.getElementById('emptyState');
  const tweetListEl = document.getElementById('tweetList');
  const flushBtn = document.getElementById('actionFlush');
  const clearBtn = document.getElementById('actionClear');
  const optionsBtn = document.getElementById('actionOptions');
  const openArchiveBtn = document.getElementById('openArchive');
  const searchInput = document.getElementById('tweetSearch');
  const themeToggleBtn = document.getElementById('toggleTheme');

  const emptyStateDefaultText = emptyStateEl?.textContent ?? '';
  const emptyStateFilteredText = '未找到匹配的推文，请尝试其他关键词。';

  let allTweets = [];
  let searchKeyword = '';
  const expandedTweetKeys = new Set();
  const translatingTweetKeys = new Set();
  const THEME_STORAGE_KEY = 'tsfTheme';
  let currentTheme = null;

  function applyTheme(theme) {
    const root = document.documentElement;
    currentTheme = theme;
    if (theme === 'dark') {
      root.setAttribute('data-theme', 'dark');
      root.style.colorScheme = 'dark';
    } else {
      root.setAttribute('data-theme', 'light');
      root.style.colorScheme = 'light';
    }
    if (themeToggleBtn) {
      themeToggleBtn.setAttribute('aria-pressed', theme === 'dark' ? 'true' : 'false');
      themeToggleBtn.setAttribute('aria-label', theme === 'dark' ? '切换为明亮模式' : '切换为深色模式');
      themeToggleBtn.setAttribute('title', theme === 'dark' ? '切换为明亮模式' : '切换为深色模式');
      themeToggleBtn.innerHTML =
        theme === 'dark'
          ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.742 13.045A8.004 8.004 0 0 1 11 3.258 7 7 0 1 0 20.742 13.045z"/></svg>'
          : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4a1 1 0 0 1 .993.883L13 5v1a1 1 0 0 1-1.993.117L11 6V5a1 1 0 0 1 1-1zm6.364 1.05a1 1 0 0 1 1.32.083l.094.083.707.707a1 1 0 1 1-1.414 1.414l-.707-.707a1 1 0 0 1 0-1.414zM12 16a4 4 0 1 1 0-8 4 4 0 0 1 0 8zm8 2a1 1 0 0 1 .117 1.993L20 20h-1a1 1 0 0 1-.117-1.993L19 18h1zm-8 2a1 1 0 0 1 .993.883L13 21v1a1 1 0 0 1-1.993.117L11 22v-1a1 1 0 0 1 1-1zm-8-2a1 1 0 0 1 .117 1.993L4 20H3a1 1 0 0 1-.117-1.993L3 18h1zm-.95-12.364a1 1 0 0 1 1.32-.083l.094.083.707.707a1 1 0 0 1-1.32 1.497l-.094-.083-.707-.707a1 1 0 0 1 0-1.414zM5 11a1 1 0 0 1 .117 1.993L5 13H4a1 1 0 0 1-.117-1.993L4 11h1zm14 0a1 1 0 0 1 .117 1.993L19 13h-1a1 1 0 0 1-.117-1.993L18 11h1z"/></svg>';
    }
  }

  function resolveInitialTheme() {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === 'light' || stored === 'dark') {
      return stored;
    }
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function toggleTheme() {
    const nextTheme = currentTheme === 'dark' ? 'light' : 'dark';
    applyTheme(nextTheme);
    localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
  }

  function formatDateTime(isoString) {
    if (!isoString) {
      return '—';
    }
    try {
      const date = new Date(isoString);
      if (Number.isNaN(date.getTime())) {
        return '—';
      }
      return new Intl.DateTimeFormat('zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      }).format(date);
    } catch (error) {
      return '—';
    }
  }

  function formatRelative(isoString) {
    if (!isoString) {
      return '—';
    }
    try {
      const date = new Date(isoString);
      const diffMs = Date.now() - date.getTime();
      const diffMinutes = Math.round(diffMs / 60000);
      if (!Number.isFinite(diffMinutes)) {
        return '—';
      }
      if (diffMinutes < 1) {
        return '刚刚';
      }
      if (diffMinutes < 60) {
        return `${diffMinutes} 分钟前`;
      }
      const diffHours = Math.round(diffMinutes / 60);
      if (diffHours < 24) {
        return `${diffHours} 小时前`;
      }
      const diffDays = Math.round(diffHours / 24);
      return `${diffDays} 天前`;
    } catch (error) {
      return '—';
    }
  }

  function resolveTweetTimestamp(tweet) {
    if (!tweet || typeof tweet !== 'object') {
      return 0;
    }

    const sources = [tweet.capturedAt, tweet.recordedAt, tweet.createdAt];
    for (const value of sources) {
      if (typeof value !== 'string' || !value) {
        continue;
      }

      const time = Date.parse(value);
      if (Number.isFinite(time)) {
        return time;
      }
    }

    return 0;
  }

  function sortTweetsByRecency(tweets) {
    return tweets.slice().sort((a, b) => resolveTweetTimestamp(b) - resolveTweetTimestamp(a));
  }

  function buildTransferableTweet(tweet) {
    if (!tweet || typeof tweet !== 'object') {
      return null;
    }

    return {
      tweetId: tweet.tweetId,
      permalink: tweet.permalink ?? null,
      capturedAt: tweet.capturedAt ?? null,
      author: tweet.author ? { ...tweet.author } : null,
      content: tweet.content ? { ...tweet.content } : null,
      createdAt: tweet.createdAt ?? null,
      language: tweet.language ?? null,
      metrics: tweet.metrics ? { ...tweet.metrics } : null,
      media: Array.isArray(tweet.media) ? tweet.media.map((item) => ({ ...item })) : null,
      quotedTweet: tweet.quotedTweet ?? null,
      context: tweet.context ? { ...tweet.context } : null
    };
  }

  async function handleTranslate(tweet, button) {
    const text = tweet?.content?.text;
    if (typeof text !== 'string' || !text.trim()) {
      alert('该推文没有可翻译的文本内容。');
      return;
    }

    const payload = {
      type: 'translateCapturedTweet',
      tweetId: tweet?.tweetId != null ? String(tweet.tweetId) : null,
      permalink: tweet?.permalink ?? null,
      language: tweet?.language ?? null,
      text,
      tweet: buildTransferableTweet(tweet),
      recordId: Number.isFinite(tweet?.storedId) ? tweet.storedId : null
    };

    const originalLabel = button.textContent;
    const tweetKey = getTweetKey(tweet);
    if (tweetKey) {
      translatingTweetKeys.add(tweetKey);
    }

    button.disabled = true;
    button.dataset.state = 'loading';
    button.textContent = '翻译中…';

    let shouldPersistRefresh = false;

    try {
      const response = await chrome.runtime.sendMessage(payload);
      if (!response?.ok) {
        throw new Error(response?.error || '未知错误');
      }
      const translatedText = response?.result?.translatedText;
      shouldPersistRefresh = typeof translatedText === 'string' && translatedText.trim().length > 0;
      if (shouldPersistRefresh) {
        button.textContent = '刷新翻译';
        if (tweetKey) {
          expandedTweetKeys.add(tweetKey);
          translatingTweetKeys.delete(tweetKey);
        }
      }
    } catch (error) {
      console.error('sidepanel: captured tweet translation failed', error);
      alert(`翻译失败：${error instanceof Error ? error.message : String(error)}`);
      button.textContent = originalLabel;
      button.dataset.state = 'idle';
      if (tweetKey) {
        translatingTweetKeys.delete(tweetKey);
      }
    } finally {
      try {
        await loadTweets();
      } finally {
        button.disabled = false;
        delete button.dataset.state;
        if (button.textContent === '翻译中…') {
          button.textContent = originalLabel;
        }
        if (tweetKey && !shouldPersistRefresh) {
          translatingTweetKeys.delete(tweetKey);
        }
      }
    }
  }

  function getFilteredTweets() {
    const keyword = searchKeyword.trim().toLowerCase();
    if (!keyword) {
      return allTweets.slice();
    }

    return allTweets.filter((tweet) => {
      const text = tweet?.content?.text;
      if (typeof text !== 'string') {
        return false;
      }
      return text.toLowerCase().includes(keyword);
    });
  }

  function updateTweetList() {
    const filtered = getFilteredTweets();
    const hasFilter = Boolean(searchKeyword.trim());
    renderTweets(filtered, hasFilter);
  }

  function getTweetKey(tweet) {
    if (!tweet || typeof tweet !== 'object') {
      return null;
    }
    if (tweet.tweetId != null) {
      return String(tweet.tweetId);
    }
    if (typeof tweet.permalink === 'string' && tweet.permalink.trim()) {
      return tweet.permalink.trim();
    }
    if (typeof tweet.context?.pageUrl === 'string') {
      return tweet.context.pageUrl.trim();
    }
    return null;
  }

  function renderTweets(tweets, hasFilter) {
    tweetListEl.innerHTML = '';

    if (!tweets.length) {
      if (emptyStateEl) {
        emptyStateEl.textContent = hasFilter ? emptyStateFilteredText : emptyStateDefaultText;
      }
      emptyStateEl.style.display = 'block';
      return;
    }

    if (emptyStateEl) {
      emptyStateEl.textContent = emptyStateDefaultText;
    }
    emptyStateEl.style.display = 'none';
    const fragment = document.createDocumentFragment();

    const seenKeys = new Set();

    tweets.forEach((tweet) => {
      const article = document.createElement('article');
      article.className = 'tweet';
      const tweetKey = getTweetKey(tweet);
      if (tweetKey) {
        article.dataset.tweetKey = tweetKey;
        seenKeys.add(tweetKey);
      }

      const header = document.createElement('div');
      header.className = 'header';

      const authorLine = document.createElement('div');
      authorLine.className = 'author';
      authorLine.textContent = tweet.author?.displayName || tweet.author?.username || '未知用户';

      if (tweet.author?.username) {
        const usernameSpan = document.createElement('span');
        usernameSpan.className = 'username';
        usernameSpan.textContent = `@${tweet.author.username}`;
        authorLine.appendChild(usernameSpan);
      }

      header.appendChild(authorLine);

      const meta = document.createElement('div');
      meta.className = 'meta';

      const captured = document.createElement('span');
      captured.textContent = formatDateTime(tweet.capturedAt);
      meta.appendChild(captured);

      header.appendChild(meta);
      article.appendChild(header);

      const toolbar = document.createElement('div');
      toolbar.className = 'tweet-toolbar';

      const hasTranslation = typeof tweet.translatedText === 'string' && tweet.translatedText.trim();
      if (tweetKey && hasTranslation) {
        translatingTweetKeys.delete(tweetKey);
      }

      const isTranslating = tweetKey && translatingTweetKeys.has(tweetKey);

      if (tweet.permalink) {
        const originLink = document.createElement('a');
        originLink.href = tweet.permalink;
        originLink.target = '_blank';
        originLink.rel = 'noreferrer noopener';
        originLink.textContent = '原文';
        toolbar.appendChild(originLink);
      }

      if (typeof tweet.content?.text === 'string' && tweet.content.text.trim()) {
        const translateBtn = document.createElement('button');
        translateBtn.className = 'tweet-action-translate';
        translateBtn.textContent = hasTranslation ? '刷新翻译' : '翻译';
        if (isTranslating && !hasTranslation) {
          translateBtn.textContent = '翻译中…';
          translateBtn.disabled = true;
        }
        translateBtn.addEventListener('click', () => handleTranslate(tweet, translateBtn));
        toolbar.appendChild(translateBtn);
      }

      article.appendChild(toolbar);

      if (tweet.content?.text) {
        const content = document.createElement('div');
        content.className = 'content';
        content.textContent = tweet.content.text;
        article.appendChild(content);
      }

      const metricsEntries = Object.entries(tweet.metrics || {}).filter(([, value]) => Number.isFinite(value));
      if (metricsEntries.length) {
        const metricsEl = document.createElement('div');
        metricsEl.className = 'metrics';
        metricsEntries.forEach(([key, value]) => {
          const span = document.createElement('span');
          span.textContent = `${key}: ${value}`;
          metricsEl.appendChild(span);
        });
        article.appendChild(metricsEl);
      }

      if (Array.isArray(tweet.media) && tweet.media.length) {
        const mediaList = document.createElement('div');
        mediaList.className = 'media-list';
        tweet.media.forEach((item, index) => {
          const playbackUrl = resolveMediaPlaybackUrl(item);
          const canPlayInline = isPlayableVideoMedia(item, playbackUrl);
          const mediaItem = document.createElement(canPlayInline ? 'div' : 'a');
          if (!canPlayInline) {
            mediaItem.href = resolveMediaLinkUrl(item, tweet.permalink);
            mediaItem.target = '_blank';
            mediaItem.rel = 'noreferrer noopener';
          }
          mediaItem.style.display = 'flex';
          mediaItem.style.flexDirection = 'column';
          mediaItem.style.gap = '6px';
          mediaItem.style.textDecoration = 'none';

          const previewUrl = resolveMediaPreviewUrl(item);
          if (canPlayInline) {
            const video = document.createElement('video');
            video.src = playbackUrl;
            video.controls = true;
            video.preload = 'metadata';
            video.playsInline = true;
            if (previewUrl) {
              video.poster = previewUrl;
            }
            video.style.width = '100%';
            video.style.maxHeight = '220px';
            video.style.objectFit = 'cover';
            video.style.borderRadius = '10px';
            mediaItem.appendChild(video);
          } else if (previewUrl && (item.type === 'image' || item.type === 'gif' || item.poster)) {
            const preview = document.createElement('img');
            preview.src = previewUrl;
            preview.alt = item.alt || `${item.type || 'media'} ${index + 1}`;
            preview.loading = 'lazy';
            preview.style.maxWidth = '100%';
            preview.style.maxHeight = '160px';
            preview.style.objectFit = 'cover';
            preview.style.borderRadius = '10px';
            mediaItem.appendChild(preview);
          }

          const label = document.createElement('span');
          const duration = formatMediaDuration(item.duration);
          label.textContent = `${index + 1}. ${item.type}${duration ? ` · ${duration}` : ''}${item.alt ? ` (${item.alt})` : ''}`;
          mediaItem.appendChild(label);

          const sourceUrl = playbackUrl || (isBlobMediaUrl(item.src) ? item.poster : item.src);
          if (sourceUrl) {
            const source = document.createElement('span');
            source.textContent = sourceUrl;
            source.style.fontSize = '12px';
            source.style.wordBreak = 'break-all';
            mediaItem.appendChild(source);
          }

          mediaList.appendChild(mediaItem);
        });
        article.appendChild(mediaList);
      }

      if (typeof tweet.translatedText === 'string' && tweet.translatedText.trim()) {
        const translation = document.createElement('div');
        translation.className = 'translation';
        translation.textContent = tweet.translatedText;
        article.appendChild(translation);

        if (tweet.translationSupplier) {
          const translationMeta = document.createElement('div');
          translationMeta.className = 'translation-meta';
          translationMeta.textContent = `翻译来源：${tweet.translationSupplier}`;
          article.appendChild(translationMeta);
        }
      }

      const shouldExpand = tweetKey && expandedTweetKeys.has(tweetKey);
      if (shouldExpand) {
        article.classList.add('expanded');
        article.classList.remove('collapsed', 'has-overflow');
      }

      fragment.appendChild(article);
    });

    tweetListEl.appendChild(fragment);
    scheduleOverflowEvaluation(Array.from(tweetListEl.children));

    if (seenKeys.size) {
      expandedTweetKeys.forEach((key) => {
        if (!seenKeys.has(key)) {
          expandedTweetKeys.delete(key);
        }
      });
      translatingTweetKeys.forEach((key) => {
        if (!seenKeys.has(key)) {
          translatingTweetKeys.delete(key);
        }
      });
    }
  }

  function isBlobMediaUrl(url) {
    return typeof url === 'string' && url.startsWith('blob:');
  }

  function resolveMediaPreviewUrl(item) {
    const previewUrl =
      (item.type === 'video' || item.type === 'gif') && item.poster ? item.poster : item.src;
    return previewUrl && !isBlobMediaUrl(previewUrl) ? previewUrl : null;
  }

  function resolveMediaPlaybackUrl(item) {
    const playbackUrl = item?.playbackUrl || item?.playback_url;
    if (playbackUrl && !isBlobMediaUrl(playbackUrl)) {
      return playbackUrl;
    }
    const src = item?.src;
    return src && !isBlobMediaUrl(src) && /(?:\.mp4|\.m3u8)(?:\?|$)/i.test(src) ? src : null;
  }

  function isPlayableVideoMedia(item, playbackUrl) {
    if (!playbackUrl || !['video', 'gif'].includes(item?.type)) {
      return false;
    }
    return /\.mp4(?:\?|$)/i.test(playbackUrl);
  }

  function formatMediaDuration(rawDuration) {
    const duration = Number(rawDuration);
    if (!Number.isFinite(duration) || duration <= 0) {
      return '';
    }
    const totalSeconds = Math.round(duration);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = String(totalSeconds % 60).padStart(2, '0');
    return `${minutes}:${seconds}`;
  }

  function resolveMediaLinkUrl(item, fallbackUrl) {
    const playbackUrl = resolveMediaPlaybackUrl(item);
    if (playbackUrl) {
      return playbackUrl;
    }
    if (['video', 'gif'].includes(item?.type)) {
      return fallbackUrl || item?.poster || item?.src || '#';
    }
    if (item?.src && !isBlobMediaUrl(item.src)) {
      return item.src;
    }
    if (item?.poster && !isBlobMediaUrl(item.poster)) {
      return item.poster;
    }
    return fallbackUrl || '#';
  }

  function toggleArticleExpansion(article, toggle) {
    const isExpanded = article.classList.toggle('expanded');
    if (isExpanded) {
      article.classList.remove('collapsed');
      toggle.textContent = '收起';
      toggle.setAttribute('aria-expanded', 'true');
      article.classList.remove('has-overflow');
      if (article.dataset.tweetKey) {
        expandedTweetKeys.add(article.dataset.tweetKey);
      }
    } else {
      article.classList.add('collapsed');
      article.classList.add('has-overflow');
      toggle.textContent = '展开';
      toggle.setAttribute('aria-expanded', 'false');
      article.scrollIntoView({ block: 'nearest' });
      if (article.dataset.tweetKey) {
        expandedTweetKeys.delete(article.dataset.tweetKey);
      }
    }
  }

  function applyOverflowClamp(article) {
    const styles = getComputedStyle(article);
    const maxHeightValue = styles.getPropertyValue('--tweet-collapsed-height');
    const maxHeight = Number.parseInt(maxHeightValue, 10);
    const toggle = article.querySelector('.tweet-toggle');

    if (!Number.isFinite(maxHeight) || article.scrollHeight <= maxHeight + 8) {
      article.classList.remove('collapsed', 'has-overflow', 'expanded');
      toggle?.remove();
      if (article.dataset.tweetKey) {
        expandedTweetKeys.delete(article.dataset.tweetKey);
      }
      return;
    }

    let toggleBtn = toggle;
    if (!toggleBtn) {
      toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'tweet-toggle';
      toggleBtn.addEventListener('click', () => toggleArticleExpansion(article, toggleBtn));
      const toolbar = article.querySelector('.tweet-toolbar');
      toolbar?.appendChild(toggleBtn);
    }

    if (article.classList.contains('expanded')) {
      article.classList.remove('collapsed', 'has-overflow');
      toggleBtn.textContent = '收起';
      toggleBtn.setAttribute('aria-expanded', 'true');
      return;
    }

    article.classList.add('collapsed', 'has-overflow');
    toggleBtn.textContent = '展开';
    toggleBtn.setAttribute('aria-expanded', 'false');
  }

  function scheduleOverflowEvaluation(articles) {
    if (!articles.length) {
      return;
    }
    requestAnimationFrame(() => {
      articles.forEach((article) => applyOverflowClamp(article));
    });
  }

  function updateSummary({ queueLength, tweets, config, lastFlush }) {
    const canPush = Boolean(config?.enableBackendPush && config?.backendUrl);
    if (flushBtn) {
      flushBtn.disabled = !canPush;
      const title = canPush
        ? '立即推送'
        : config?.enableBackendPush
        ? '未配置后端地址，无法推送'
        : '推送已关闭，仅本地保存';
      flushBtn.title = title;
      flushBtn.setAttribute('aria-label', title);
    }

    summaryQueueEl.textContent = queueLength ?? 0;
    summaryCapturedEl.textContent = tweets.length;

    if (lastFlush && summaryLastFlushValueEl) {
      const status = lastFlush.success ? '成功' : '失败';
      const retryDetail =
        !lastFlush.success && lastFlush.nextRetryAt ? ` · 重试 ${formatRelative(lastFlush.nextRetryAt)}` : '';
      const detail = `${status} (${lastFlush.count ?? 0}) · ${formatRelative(lastFlush.at)}${retryDetail}`;
      summaryLastFlushValueEl.textContent = detail;
      summaryLastFlushEl?.classList.toggle('error', !lastFlush.success);
    } else {
      if (summaryLastFlushValueEl) {
        summaryLastFlushValueEl.textContent = canPush ? '—' : '本地保存模式';
      } else if (summaryLastFlushEl) {
        summaryLastFlushEl.textContent = canPush ? 'Last flush: —' : '本地保存模式';
      }
      summaryLastFlushEl?.classList.remove('error');
    }
  }

  async function loadTweets() {
    try {
      const response = await chrome.runtime.sendMessage({ type: 'getCapturedTweets' });
      const tweets = Array.isArray(response?.tweets) ? response.tweets : [];
      allTweets = sortTweetsByRecency(tweets);
      updateSummary({
        queueLength: response?.queueLength ?? 0,
        tweets: allTweets,
        config: response?.config,
        lastFlush: response?.lastFlush
      });
      updateTweetList();
    } catch (error) {
      console.error('sidepanel: failed to load tweets', error);
      summaryLastFlushEl.textContent = '无法获取后台状态，请稍后重试。';
      summaryLastFlushEl.classList.add('error');
    }
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (!message || typeof message !== 'object') {
      return;
    }
    if (message.type === 'capturedTweetsUpdated') {
      loadTweets();
    }
  });

  flushBtn.addEventListener('click', async () => {
    flushBtn.disabled = true;
    try {
      const result = await chrome.runtime.sendMessage({ type: 'forceFlush' });
      if (!result?.ok) {
        throw new Error(result?.error || '未知错误');
      }
    } catch (error) {
      console.error('sidepanel: force flush failed', error);
      alert(`触发失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      flushBtn.disabled = false;
      loadTweets();
    }
  });

  clearBtn.addEventListener('click', async () => {
    clearBtn.disabled = true;
    try {
      const result = await chrome.runtime.sendMessage({ type: 'clearCapturedTweets', clearQueue: true });
      if (!result?.ok) {
        throw new Error(result?.error || '未知错误');
      }
    } catch (error) {
      console.error('sidepanel: clear tweets failed', error);
      alert(`清空失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      clearBtn.disabled = false;
      loadTweets();
    }
  });

  optionsBtn.addEventListener('click', () => {
    chrome.runtime.openOptionsPage().catch((error) => {
      console.error('sidepanel: failed to open options page', error);
      alert('无法打开设置页面，请从 chrome://extensions/ 手动打开。');
    });
  });

  openArchiveBtn.addEventListener('click', async () => {
    const url = chrome.runtime.getURL('history.html');
    await chrome.tabs.create({ url });
  });

  if (themeToggleBtn) {
    const initialTheme = resolveInitialTheme();
    applyTheme(initialTheme);
    themeToggleBtn.addEventListener('click', toggleTheme);
  } else {
    applyTheme(resolveInitialTheme());
  }

  searchInput?.addEventListener('input', (event) => {
    searchKeyword = event.target.value ?? '';
    updateTweetList();
  });

  loadTweets();
})();
