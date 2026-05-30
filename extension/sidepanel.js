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
  const bridgeSummaryEl = document.getElementById('bridgeSummary');
  const bridgeDefaultTargetEl = document.getElementById('bridgeDefaultTarget');
  const bridgeManagedTabEl = document.getElementById('bridgeManagedTab');
  const bridgeRelayStateEl = document.getElementById('bridgeRelayState');
  const bridgeRelaySyncEl = document.getElementById('bridgeRelaySync');
  const bridgeLastCommandEl = document.getElementById('bridgeLastCommand');
  const bridgeRelayDetailEl = document.getElementById('bridgeRelayDetail');
  const bridgeSmokeSummaryEl = document.getElementById('bridgeSmokeSummary');
  const bridgeSmokeAdviceEl = document.getElementById('bridgeSmokeAdvice');
  const bridgeHistoryListEl = document.getElementById('bridgeHistoryList');
  const bridgeErrorEl = document.getElementById('bridgeError');
  const bridgeRefreshBtn = document.getElementById('bridgeRefresh');
  const bridgeFocusManagedBtn = document.getElementById('bridgeFocusManaged');
  const bridgeClearHistoryBtn = document.getElementById('bridgeClearHistory');
  const bridgeSmokeTestBtn = document.getElementById('bridgeSmokeTest');
  const bridgeOpenXBtn = document.getElementById('bridgeOpenX');
  const captureSummaryEl = document.getElementById('captureSummary');
  const captureSurfaceEl = document.getElementById('captureSurface');
  const captureProgressEl = document.getElementById('captureProgress');
  const captureDetailEl = document.getElementById('captureDetail');
  const captureMaxTweetsInput = document.getElementById('captureMaxTweets');
  const captureMaxDurationInput = document.getElementById('captureMaxDurationSec');
  const captureExportLimitInput = document.getElementById('captureExportLimit');
  const captureStartHomeBtn = document.getElementById('captureStartHome');
  const captureStartBookmarksBtn = document.getElementById('captureStartBookmarks');
  const captureExportBookmarksBtn = document.getElementById('captureExportBookmarks');
  const captureExportCurrentBookmarksBtn = document.getElementById('captureExportCurrentBookmarks');
  const capturePauseBtn = document.getElementById('capturePause');
  const captureResumeBtn = document.getElementById('captureResume');
  const captureStopBtn = document.getElementById('captureStop');

  const emptyStateDefaultText = emptyStateEl?.textContent ?? '';
  const emptyStateFilteredText = '未找到匹配的推文，请尝试其他关键词。';

  let allTweets = [];
  let searchKeyword = '';
  let currentCaptureJob = null;
  let pendingExportJobId = null;
  const expandedTweetKeys = new Set();
  const translatingTweetKeys = new Set();
  const downloadedExportJobIds = new Set();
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
          const mediaItem = document.createElement('a');
          mediaItem.href = resolveMediaLinkUrl(item, tweet.permalink);
          mediaItem.target = '_blank';
          mediaItem.rel = 'noreferrer noopener';
          mediaItem.style.display = 'flex';
          mediaItem.style.flexDirection = 'column';
          mediaItem.style.gap = '6px';
          mediaItem.style.textDecoration = 'none';

          const previewUrl = resolveMediaPreviewUrl(item);
          if (previewUrl && (item.type === 'image' || item.type === 'gif' || item.poster)) {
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
          label.textContent = `${index + 1}. ${item.type}${item.alt ? ` (${item.alt})` : ''}`;
          mediaItem.appendChild(label);

          if (item.src) {
            const source = document.createElement('span');
            source.textContent = item.src;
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
    const previewUrl = item.type === 'video' && item.poster ? item.poster : item.src;
    return previewUrl && !isBlobMediaUrl(previewUrl) ? previewUrl : null;
  }

  function resolveMediaLinkUrl(item, fallbackUrl) {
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

  function formatBridgeTarget(mode) {
    return mode === 'active' ? '当前活动标签页' : '扩展托管标签页';
  }

  function summarizeBridgeTab(tab, emptyText) {
    if (!tab || typeof tab !== 'object') {
      return emptyText;
    }
    const id = Number.isFinite(tab.id) ? `#${tab.id}` : '#?';
    const url =
      typeof tab.url === 'string' && tab.url.trim()
        ? tab.url.replace(/^https?:\/\//i, '')
        : 'about:blank';
    return `${id} · ${url}`;
  }

  function summarizeRelayEndpoint(endpoint) {
    if (typeof endpoint !== 'string' || !endpoint.trim()) {
      return '未配置';
    }
    return endpoint.replace(/^https?:\/\//i, '');
  }

  function renderBridgeStatus(bridge) {
    const relay = bridge?.relay;
    const relaySyncError = relay?.lastSyncError || null;
    const relayCommandError = relay?.lastCommandError || null;

    if (bridgeSummaryEl) {
      if (!bridge?.enabled) {
        bridgeSummaryEl.textContent = '未启用。开启后可在真实 Chrome 标签页里执行调试命令。';
      } else if (bridge.lastError) {
        bridgeSummaryEl.textContent = '已启用，但最近一次执行失败。';
      } else if (relay?.enabled && (relaySyncError || relayCommandError)) {
        bridgeSummaryEl.textContent = '已启用，但 HTTP Relay 最近一次同步或命令执行失败。';
      } else if (bridge.managedTab) {
        bridgeSummaryEl.textContent = '已启用，托管标签页可直接复用。';
      } else {
        bridgeSummaryEl.textContent = '已启用，等待首次创建目标标签页。';
      }
    }

    if (bridgeDefaultTargetEl) {
      bridgeDefaultTargetEl.textContent = `默认目标：${formatBridgeTarget(bridge?.defaultTargetMode)}`;
    }

    if (bridgeManagedTabEl) {
      bridgeManagedTabEl.textContent = `托管标签页：${summarizeBridgeTab(
        bridge?.managedTab,
        '未创建'
      )}`;
    }

    if (bridgeRelayStateEl) {
      if (!relay?.enabled) {
        bridgeRelayStateEl.textContent = 'HTTP Relay：未启用';
      } else if (relaySyncError || relayCommandError) {
        bridgeRelayStateEl.textContent = 'HTTP Relay：异常';
      } else if (relay?.lastSyncAt) {
        bridgeRelayStateEl.textContent = 'HTTP Relay：已连接';
      } else {
        bridgeRelayStateEl.textContent = 'HTTP Relay：等待首次同步';
      }
    }

    if (bridgeRelaySyncEl) {
      bridgeRelaySyncEl.textContent = `最近同步：${
        relay?.lastSyncAt ? formatRelative(relay.lastSyncAt) : '—'
      }`;
    }

    if (bridgeLastCommandEl) {
      const commandName = bridge?.lastCommandName || '—';
      const commandTime = bridge?.lastCommandAt ? formatRelative(bridge.lastCommandAt) : '—';
      bridgeLastCommandEl.textContent = `最近命令：${commandName} · ${commandTime}`;
    }

    if (bridgeRelayDetailEl) {
      if (!relay?.enabled) {
        bridgeRelayDetailEl.textContent = 'Relay 详情：未启用 HTTP relay；当前仍是纯扩展本地模式。';
      } else {
        const pieces = [
          `endpoint ${summarizeRelayEndpoint(relay.endpoint)}`
        ];
        if (relay.lastPollAt) {
          pieces.push(`最近轮询 ${formatRelative(relay.lastPollAt)}`);
        }
        if (relay.lastCommandType) {
          pieces.push(`最近外部命令 ${relay.lastCommandType}`);
        }
        if (relay.lastCommandResultAt) {
          pieces.push(`命令结果 ${formatRelative(relay.lastCommandResultAt)}`);
        }
        if (relaySyncError) {
          pieces.push(`同步错误 ${relaySyncError}`);
        }
        if (relayCommandError) {
          pieces.push(`命令错误 ${relayCommandError}`);
        }
        bridgeRelayDetailEl.textContent = `Relay 详情：${pieces.join(' · ')}`;
      }
    }

    if (bridgeSmokeSummaryEl) {
      const smoke = bridge?.lastSmokeTest;
      if (!smoke) {
        bridgeSmokeSummaryEl.textContent = '最近自检：尚未运行。';
      } else {
        const outcomeLabels = {
          success: '成功',
          login_required: '需要登录',
          page_ready_no_capture: '页面可达但未捕获',
          load_timeout: '加载超时',
          partial: '部分通过'
        };
        const outcomeText = outcomeLabels[smoke.outcome] || smoke.outcome || '未知';
        bridgeSmokeSummaryEl.textContent = `最近自检：${outcomeText} · ${formatRelative(
          smoke.finishedAt || smoke.startedAt
        )} · 捕获增量 ${smoke.capturedDelta ?? 0}`;
      }
    }

    if (bridgeSmokeAdviceEl) {
      const smoke = bridge?.lastSmokeTest;
      if (!smoke?.advice) {
        bridgeSmokeAdviceEl.textContent = '自检建议：运行后会显示下一步动作。';
      } else {
        const headline = smoke.advice.headline || '请查看最近错误。';
        const detail = smoke.advice.detail ? ` ${smoke.advice.detail}` : '';
        bridgeSmokeAdviceEl.textContent = `自检建议：${headline}${detail}`;
      }
    }

    if (bridgeHistoryListEl) {
      bridgeHistoryListEl.innerHTML = '';
      const history = Array.isArray(bridge?.history) ? bridge.history.slice(0, 3) : [];
      if (!history.length) {
        const empty = document.createElement('div');
        empty.className = 'bridge-history-item';
        empty.textContent = '暂无最近历史。';
        bridgeHistoryListEl.appendChild(empty);
      } else {
        history.forEach((item) => {
          const row = document.createElement('div');
          row.className = 'bridge-history-item';
          const target = item?.targetMode === 'active' ? '当前标签页' : '托管标签页';
          row.textContent = `${item?.command || 'unknown'} · ${item?.success ? '成功' : '失败'} · ${target} · ${
            item?.summary || item?.error || '执行完成'
          }`;
          bridgeHistoryListEl.appendChild(row);
        });
      }
    }

    if (bridgeErrorEl) {
      const errors = [];
      if (bridge?.lastError) {
        errors.push(`Bridge：${bridge.lastError}`);
      }
      if (relaySyncError) {
        errors.push(`Relay 同步：${relaySyncError}`);
      }
      if (relayCommandError) {
        errors.push(`Relay 命令：${relayCommandError}`);
      }
      if (errors.length) {
        bridgeErrorEl.hidden = false;
        bridgeErrorEl.textContent = `最近错误：${errors.join(' | ')}`;
      } else {
        bridgeErrorEl.hidden = true;
        bridgeErrorEl.textContent = '';
      }
    }
  }

  function formatCaptureJobStatus(status) {
    const labels = {
      idle: '空闲',
      starting: '启动中',
      running: '运行中',
      paused: '已暂停',
      stopping: '停止中',
      completed: '已完成',
      stopped: '已停止',
      error: '错误',
      interrupted: '已中断'
    };
    return labels[status] || status || '未知';
  }

  function renderCaptureJob(job) {
    currentCaptureJob = job || null;
    const status = job?.status || 'idle';
    const canStart = ['idle', 'completed', 'stopped', 'error', 'interrupted'].includes(status);
    const canPause = status === 'running';
    const canResume = status === 'paused';
    const canStop = ['starting', 'running', 'paused', 'stopping'].includes(status);

    if (captureSummaryEl) {
      if (!job?.jobId) {
        captureSummaryEl.textContent = '尚未启动自动采集任务。';
      } else {
        const count = job.exportOnComplete
          ? job.exportTweetCount ?? job.capturedCount ?? 0
          : job.capturedCount ?? 0;
        captureSummaryEl.textContent = `${formatCaptureJobStatus(status)} · 已抓取 ${count} 条`;
      }
    }

    if (captureSurfaceEl) {
      captureSurfaceEl.textContent = `来源：${
        job?.surface === 'bookmarks' ? 'Bookmarks' : job?.surface === 'home' ? 'Home' : '—'
      }`;
    }

    if (captureProgressEl) {
      captureProgressEl.textContent = `进度：滚动 ${job?.scrollCount ?? 0} 次 · 空转 ${
        job?.idleStreak ?? 0
      } 次 · 底部 ${job?.bottomStreak ?? 0} 次`;
    }

    if (captureDetailEl) {
      if (!job?.jobId) {
        captureDetailEl.textContent = '采集任务会在托管标签页中滚动，不会打断你当前浏览。';
      } else {
        const pieces = [];
        if (job.pageUrl) {
          pieces.push(`页面 ${job.pageUrl}`);
        }
        if (job.completionReason) {
          pieces.push(`结束原因 ${job.completionReason}`);
        }
        if (job.exportOnComplete) {
          pieces.push(job.exportReady ? 'JSON 已准备下载' : '完成后自动导出 JSON');
        }
        if (job.lastError) {
          pieces.push(`错误 ${job.lastError}`);
        }
        captureDetailEl.textContent = pieces.length
          ? pieces.join(' · ')
          : '采集任务正在运行。';
      }
    }

    if (captureStartHomeBtn) {
      captureStartHomeBtn.disabled = !canStart;
    }
    if (captureStartBookmarksBtn) {
      captureStartBookmarksBtn.disabled = !canStart;
    }
    if (captureExportBookmarksBtn) {
      captureExportBookmarksBtn.disabled = !canStart;
    }
    if (captureExportCurrentBookmarksBtn) {
      captureExportCurrentBookmarksBtn.disabled = false;
    }
    if (capturePauseBtn) {
      capturePauseBtn.disabled = !canPause;
    }
    if (captureResumeBtn) {
      captureResumeBtn.disabled = !canResume;
    }
    if (captureStopBtn) {
      captureStopBtn.disabled = !canStop;
    }

    maybeDownloadCaptureExport(job);
  }

  async function loadCaptureJobStatus() {
    try {
      const response = await chrome.runtime.sendMessage({ type: 'captureJobGetStatus' });
      if (!response?.ok) {
        throw new Error(response?.error || '未知错误');
      }
      renderCaptureJob(response.job);
      return response.job;
    } catch (error) {
      console.error('sidepanel: failed to load capture job status', error);
      renderCaptureJob(null);
      return null;
    }
  }

  async function sendCaptureJobAction(message, button) {
    if (button) {
      button.disabled = true;
    }
    try {
      const response = await chrome.runtime.sendMessage(message);
      if (!response?.ok) {
        throw new Error(response?.error || '未知错误');
      }
      renderCaptureJob(response.job);
      await loadBridgeStatus();
      return response.job;
    } catch (error) {
      console.error('sidepanel: capture job action failed', error);
      alert(`自动采集操作失败：${error instanceof Error ? error.message : String(error)}`);
      return null;
    } finally {
      await loadCaptureJobStatus();
    }
  }

  function buildExportFilename(job) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const suffix = job?.jobId ? `-${job.jobId}` : '';
    return `twitter-bookmarks-export${suffix}-${stamp}.json`;
  }

  function downloadJsonFile(filename, value) {
    const blob = new Blob([JSON.stringify(value, null, 2)], {
      type: 'application/json'
    });
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }

  function readExportLimit() {
    const rawValue = captureExportLimitInput?.value;
    if (!rawValue) {
      return 0;
    }
    const parsed = Number(rawValue);
    if (!Number.isInteger(parsed) || parsed < 0) {
      throw new Error('导出条数上限必须是 0 或正整数');
    }
    return parsed;
  }

  async function fetchCaptureExportTweets(job) {
    const response = await chrome.runtime.sendMessage({
      type: 'captureJobGetExport',
      jobId: job.jobId
    });
    if (!response?.ok) {
      throw new Error(response?.error || '未知错误');
    }

    return Array.isArray(response.tweets) ? response.tweets : [];
  }

  async function downloadCaptureExport(job) {
    if (!job?.jobId || downloadedExportJobIds.has(job.jobId)) {
      return;
    }

    const tweets = await fetchCaptureExportTweets(job);
    downloadJsonFile(buildExportFilename(job), tweets);
    downloadedExportJobIds.add(job.jobId);
    pendingExportJobId = null;

    if (captureDetailEl) {
      captureDetailEl.textContent = `Bookmarks JSON 已导出 ${tweets.length} 条。`;
    }
  }

  async function downloadCurrentBookmarksExport() {
    let tweets = null;
    let filenameJob = { jobId: 'current-bookmarks' };
    if (currentCaptureJob?.exportOnComplete && currentCaptureJob.jobId) {
      try {
        tweets = await fetchCaptureExportTweets(currentCaptureJob);
        filenameJob = { jobId: `${currentCaptureJob.jobId}-manual` };
      } catch (error) {
        console.warn('sidepanel: current capture export unavailable, falling back to cache', error);
      }
    }

    if (!tweets) {
      const response = await chrome.runtime.sendMessage({ type: 'captureExportCurrentBookmarks' });
      if (!response?.ok) {
        throw new Error(response?.error || '未知错误');
      }
      tweets = Array.isArray(response.tweets) ? response.tweets : [];
    }

    downloadJsonFile(buildExportFilename(filenameJob), tweets);

    if (captureDetailEl) {
      captureDetailEl.textContent = `Bookmarks JSON 已手动导出 ${tweets.length} 条。`;
    }
  }

  function maybeDownloadCaptureExport(job) {
    if (
      !job?.jobId ||
      !job.exportOnComplete ||
      !job.exportReady ||
      pendingExportJobId !== job.jobId ||
      downloadedExportJobIds.has(job.jobId)
    ) {
      return;
    }

    downloadCaptureExport(job).catch((error) => {
      console.error('sidepanel: failed to download capture export', error);
      alert(`Bookmarks 导出失败：${error instanceof Error ? error.message : String(error)}`);
    });
  }

  async function loadBridgeStatus() {
    try {
      const response = await chrome.runtime.sendMessage({ type: 'bridgeGetStatus' });
      if (!response?.ok) {
        throw new Error(response?.error || '未知错误');
      }
      renderBridgeStatus(response.bridge);
      return response.bridge;
    } catch (error) {
      console.error('sidepanel: failed to load bridge status', error);
      if (bridgeSummaryEl) {
        bridgeSummaryEl.textContent = 'Browser Bridge 状态读取失败。';
      }
      if (bridgeErrorEl) {
        bridgeErrorEl.hidden = false;
        bridgeErrorEl.textContent = `最近错误：${error instanceof Error ? error.message : String(error)}`;
      }
      return null;
    }
  }

  async function touchRelay() {
    try {
      await chrome.runtime.sendMessage({ type: 'relaySyncNow' });
    } catch (error) {
      console.debug('sidepanel: relay sync skipped', error);
    }

    try {
      await chrome.runtime.sendMessage({ type: 'relayPollNow' });
    } catch (error) {
      console.debug('sidepanel: relay poll skipped', error);
    }
  }

  async function executeBridgeCommand(command, params = {}, button) {
    if (button) {
      button.disabled = true;
    }
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'bridgeExecute',
        command,
        params
      });
      if (!response?.ok) {
        throw new Error(response?.error || '未知错误');
      }
      await loadBridgeStatus();
      return response.result;
    } catch (error) {
      console.error(`sidepanel: bridge ${command} failed`, error);
      await loadBridgeStatus();
      alert(`Bridge 执行失败：${error instanceof Error ? error.message : String(error)}`);
      return null;
    } finally {
      if (button) {
        button.disabled = false;
      }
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
      if (message.reason === 'configUpdated' || message.reason === 'tweetsCaptured') {
        loadBridgeStatus();
      }
    }
    if (message.type === 'captureJobUpdated') {
      renderCaptureJob(message.job);
      loadBridgeStatus();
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

  bridgeRefreshBtn?.addEventListener('click', async () => {
    bridgeRefreshBtn.disabled = true;
    try {
      await touchRelay();
      await loadBridgeStatus();
      await loadCaptureJobStatus();
    } finally {
      bridgeRefreshBtn.disabled = false;
    }
  });

  bridgeClearHistoryBtn?.addEventListener('click', async () => {
    bridgeClearHistoryBtn.disabled = true;
    try {
      const response = await chrome.runtime.sendMessage({ type: 'bridgeClearHistory' });
      if (!response?.ok) {
        throw new Error(response?.error || '未知错误');
      }
      renderBridgeStatus(response.bridge);
    } catch (error) {
      console.error('sidepanel: clear bridge history failed', error);
      alert(`清理 Bridge 历史失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      bridgeClearHistoryBtn.disabled = false;
    }
  });

  bridgeFocusManagedBtn?.addEventListener('click', async () => {
    bridgeFocusManagedBtn.disabled = true;
    try {
      const response = await chrome.runtime.sendMessage({ type: 'bridgeFocusManagedTab' });
      if (!response?.ok) {
        throw new Error(response?.error || '未知错误');
      }
      await loadBridgeStatus();
    } catch (error) {
      console.error('sidepanel: focus managed tab failed', error);
      alert(`查看托管标签页失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      bridgeFocusManagedBtn.disabled = false;
    }
  });

  bridgeOpenXBtn?.addEventListener('click', async () => {
    await executeBridgeCommand(
      'navigate',
      {
        url: 'https://x.com/home'
      },
      bridgeOpenXBtn
    );
  });

  bridgeSmokeTestBtn?.addEventListener('click', async () => {
    bridgeSmokeTestBtn.disabled = true;
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'bridgeRunSmokeTest',
        params: {
          url: 'https://x.com/home'
        }
      });
      if (!response?.ok) {
        throw new Error(response?.error || '未知错误');
      }
      await loadBridgeStatus();
    } catch (error) {
      console.error('sidepanel: bridge smoke test failed', error);
      await loadBridgeStatus();
      alert(`Bridge 自检失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      bridgeSmokeTestBtn.disabled = false;
    }
  });

  captureStartHomeBtn?.addEventListener('click', async () => {
    await sendCaptureJobAction(
      {
        type: 'captureJobStart',
        surface: 'home',
        maxTweets: Number.parseInt(captureMaxTweetsInput?.value, 10),
        maxDurationSec: Number.parseInt(captureMaxDurationInput?.value, 10)
      },
      captureStartHomeBtn
    );
  });

  captureStartBookmarksBtn?.addEventListener('click', async () => {
    await sendCaptureJobAction(
      {
        type: 'captureJobStart',
        surface: 'bookmarks',
        maxTweets: Number.parseInt(captureMaxTweetsInput?.value, 10),
        maxDurationSec: Number.parseInt(captureMaxDurationInput?.value, 10)
      },
      captureStartBookmarksBtn
    );
  });

  captureExportBookmarksBtn?.addEventListener('click', async () => {
    pendingExportJobId = null;
    try {
      const exportLimit = readExportLimit();
      const job = await sendCaptureJobAction(
        {
          type: 'captureJobStart',
          surface: 'bookmarks',
          maxTweets: exportLimit,
          maxDurationSec: 0,
          exportOnComplete: true
        },
        captureExportBookmarksBtn
      );
      if (job?.jobId) {
        pendingExportJobId = job.jobId;
        maybeDownloadCaptureExport(job);
      }
    } catch (error) {
      alert(`Bookmarks 导出失败：${error instanceof Error ? error.message : String(error)}`);
    }
  });

  captureExportCurrentBookmarksBtn?.addEventListener('click', async () => {
    captureExportCurrentBookmarksBtn.disabled = true;
    try {
      await downloadCurrentBookmarksExport();
    } catch (error) {
      console.error('sidepanel: current bookmarks export failed', error);
      alert(`Bookmarks 导出失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      captureExportCurrentBookmarksBtn.disabled = false;
    }
  });

  capturePauseBtn?.addEventListener('click', async () => {
    await sendCaptureJobAction({ type: 'captureJobPause' }, capturePauseBtn);
  });

  captureResumeBtn?.addEventListener('click', async () => {
    await sendCaptureJobAction({ type: 'captureJobResume' }, captureResumeBtn);
  });

  captureStopBtn?.addEventListener('click', async () => {
    await sendCaptureJobAction({ type: 'captureJobStop', reason: 'manual_stop' }, captureStopBtn);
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
  loadBridgeStatus();
  loadCaptureJobStatus();
})();
