(async function () {
  const statusEl = document.getElementById('status');
  const listEl = document.getElementById('list');
  const emptyEl = document.getElementById('empty');
  const loaderEl = document.getElementById('loader');
  const refreshBtn = document.getElementById('refreshBtn');
  const optionsBtn = document.getElementById('optionsBtn');
  const limitInput = document.getElementById('limitInput');
  const pagerSummaryEl = document.getElementById('pagerSummary');
  const usernameInput = document.getElementById('usernameInput');
  const textInput = document.getElementById('textInput');
  const tweetIdInput = document.getElementById('tweetIdInput');
  const languageInput = document.getElementById('languageInput');
  const pageInput = document.getElementById('pageInput');
  const translationInput = document.getElementById('translationInput');
  const mediaInput = document.getElementById('mediaInput');
  const resetBtn = document.getElementById('resetBtn');
  const exportNdjsonBtn = document.getElementById('exportNdjsonBtn');
  const exportCsvBtn = document.getElementById('exportCsvBtn');
  const recordModal = document.getElementById('recordModal');
  const modalContent = document.getElementById('modalContent');
  const searchForm = document.getElementById('searchForm');
  const advancedFilters = document.getElementById('advancedFilters');
  const activeFiltersEl = document.getElementById('activeFilters');
  const filterCountEl = document.getElementById('filterCount');
  const titleHintEl = document.getElementById('titleHint');
  const emptyMessageEl = document.getElementById('emptyMessage');
  const emptyActionBtn = document.getElementById('emptyActionBtn');
  const endStateEl = document.getElementById('endState');

  let config = null;
  let limit = Number.parseInt(limitInput?.value, 10) || 20;
  let records = [];
  let total = null;
  let lastCount = 0;
  let hasMore = true;
  let loading = false;
  let loadFailed = false;
  let pendingReset = false;
  let shouldScrollTop = false;
  let filterUsername = '';
  let filterText = '';
  let filterTweetId = '';
  let filterLanguage = '';
  let filterPage = '';
  let filterHasTranslation;
  let filterHasMedia;
  const masonryGap = 12;
  const masonryMinWidth = 320;
  let masonryRafId = 0;

  function getMasonryColumns(containerWidth) {
    return Math.max(1, Math.floor((containerWidth + masonryGap) / (masonryMinWidth + masonryGap)));
  }

  function layoutRecordCards() {
    if (!listEl) {
      return;
    }

    const cards = Array.from(listEl.querySelectorAll('.record'));
    if (cards.length === 0) {
      listEl.style.height = '';
      return;
    }

    const containerWidth = listEl.clientWidth;
    if (!containerWidth) {
      listEl.style.height = '';
      return;
    }

    const columnCount = getMasonryColumns(containerWidth);
    const totalGap = Math.max(0, columnCount - 1) * masonryGap;
    const cardWidth = Math.max(240, (containerWidth - totalGap) / columnCount);
    const columnHeights = Array.from({ length: columnCount }, () => 0);

    cards.forEach((card) => {
      let shortestCol = 0;
      for (let i = 1; i < columnHeights.length; i += 1) {
        if (columnHeights[i] < columnHeights[shortestCol]) {
          shortestCol = i;
        }
      }

      const top = columnHeights[shortestCol];
      const left = shortestCol * (cardWidth + masonryGap);
      card.style.left = `${left}px`;
      card.style.top = `${top}px`;
      card.style.width = `${cardWidth}px`;

      const cardHeight = card.offsetHeight;
      columnHeights[shortestCol] = top + cardHeight + masonryGap;
    });

    const contentHeight = columnHeights.reduce(
      (acc, value) => (value > acc ? value : acc),
      0
    );
    listEl.style.height = `${Math.max(contentHeight, 0)}px`;
  }

  function scheduleLayout() {
    if (masonryRafId) {
      return;
    }
    masonryRafId = requestAnimationFrame(() => {
      masonryRafId = 0;
      layoutRecordCards();
    });
  }

  function setStatus(message, isError = false) {
    statusEl.textContent = message;
    statusEl.classList.toggle('error', isError);
  }

  function buildRecordsUrl({
    limit: pageLimit,
    offset,
    username,
    text,
    tweetId,
    language,
    page,
    hasTranslation,
    hasMedia
  } = {}) {
    const url = new URL(config.historyUrl);
    const params = {
      limit: pageLimit,
      offset,
      username,
      text,
      tweetId,
      language,
      page,
      hasTranslation,
      hasMedia
    };

    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') {
        url.searchParams.set(key, String(value));
      }
    });
    return url.toString();
  }

  async function requestJson(url, options = {}) {
    const response = await fetch(url, {
      ...options,
      headers: {
        Accept: 'application/json',
        ...options.headers
      }
    });
    if (!response.ok) {
      let detail = '';
      try {
        const payload = await response.json();
        detail = payload?.detail ? `：${payload.detail}` : '';
      } catch (error) {
        detail = '';
      }
      throw new Error(`后端接口返回 ${response.status}${detail}`);
    }
    if (response.status === 204) {
      return null;
    }
    return response.json();
  }

  async function fetchStoredRecords(options = {}) {
    const payload = await requestJson(buildRecordsUrl(options));
    return {
      ok: true,
      ...payload
    };
  }

  function normalizeBooleanFilter(value) {
    if (value === 'true') {
      return true;
    }
    if (value === 'false') {
      return false;
    }
    return undefined;
  }

  function getActiveFilters() {
    return [
      filterText ? { key: 'text', label: `正文：${filterText}` } : null,
      filterUsername ? { key: 'username', label: `作者：@${filterUsername.replace(/^@/, '')}` } : null,
      filterTweetId ? { key: 'tweetId', label: `ID：${filterTweetId}` } : null,
      filterLanguage ? { key: 'language', label: `语言：${filterLanguage}` } : null,
      filterPage ? { key: 'page', label: `来源：${filterPage === 'bookmarks' ? 'Bookmarks' : 'Home'}` } : null,
      typeof filterHasTranslation === 'boolean'
        ? { key: 'translation', label: filterHasTranslation ? '已翻译' : '未翻译' }
        : null,
      typeof filterHasMedia === 'boolean'
        ? { key: 'media', label: filterHasMedia ? '带媒体' : '纯文本' }
        : null
    ].filter(Boolean);
  }

  function clearFilter(key) {
    if (key === 'text') {
      filterText = '';
      textInput.value = '';
    } else if (key === 'username') {
      filterUsername = '';
      usernameInput.value = '';
    } else if (key === 'tweetId') {
      filterTweetId = '';
      tweetIdInput.value = '';
    } else if (key === 'language') {
      filterLanguage = '';
      languageInput.value = '';
    } else if (key === 'page') {
      filterPage = '';
      pageInput.value = '';
    } else if (key === 'translation') {
      filterHasTranslation = undefined;
      translationInput.value = '';
    } else if (key === 'media') {
      filterHasMedia = undefined;
      mediaInput.value = '';
    }
    shouldScrollTop = true;
    renderActiveFilters();
    loadRecords({ reset: true });
  }

  function renderActiveFilters() {
    const filters = getActiveFilters();
    const advancedFilterCount = filters.filter(
      ({ key }) => !['text', 'username'].includes(key)
    ).length;

    if (filterCountEl) {
      filterCountEl.textContent = advancedFilterCount ? String(advancedFilterCount) : '';
    }
    if (resetBtn) {
      resetBtn.disabled = filters.length === 0;
    }
    if (!activeFiltersEl) {
      return;
    }

    activeFiltersEl.innerHTML = '';
    activeFiltersEl.hidden = filters.length === 0;
    if (!filters.length) {
      return;
    }

    const label = document.createElement('span');
    label.className = 'active-filter-label';
    label.textContent = '当前筛选';
    activeFiltersEl.appendChild(label);

    filters.forEach(({ key, label: filterLabel }) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'filter-chip';
      chip.textContent = filterLabel;
      chip.setAttribute('aria-label', `移除筛选：${filterLabel}`);
      chip.addEventListener('click', () => clearFilter(key));
      activeFiltersEl.appendChild(chip);
    });
  }

  const east8Formatter = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
  const updateTimeFormatter = new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });

  function formatDate(iso) {
    if (!iso) {
      return '—';
    }
    try {
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) {
        return iso;
      }
      const parts = east8Formatter.formatToParts(date);
      const map = {};
      parts.forEach((part) => {
        if (part.type !== 'literal') {
          map[part.type] = part.value;
        }
      });
      const yyyy = map.year ?? '0000';
      const mm = map.month ?? '00';
      const dd = map.day ?? '00';
      const hh = map.hour ?? '00';
      const mi = map.minute ?? '00';
      const ss = map.second ?? '00';
      return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
    } catch (error) {
      return iso;
    }
  }

  function formatDateShort(iso) {
    const full = formatDate(iso);
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(full)) {
      return full.slice(5, 16);
    }
    return full;
  }

  function recordIdentifier(record) {
    return String(record.id ?? record.tweetId ?? '');
  }

  function buildMeta(record) {
    const meta = document.createElement('div');
    meta.className = 'record-meta';
    const authorDisplay = record.author?.displayName || record.author?.name;
    const authorUser = record.author?.username || record.username;

    const makeAvatarPlaceholder = () => {
      const seed = authorUser || authorDisplay || 'tweet';
      let hue = 0;
      for (let i = 0; i < seed.length; i += 1) {
        hue = (hue * 31 + seed.charCodeAt(i)) % 360;
      }
      const placeholder = document.createElement('span');
      placeholder.className = 'author-avatar';
      placeholder.style.background = `oklch(0.6 0.11 ${hue})`;
      placeholder.textContent = (authorDisplay || authorUser || '?').charAt(0).toUpperCase();
      return placeholder;
    };

    const avatarUrl = record.author?.avatarUrl;
    if (avatarUrl) {
      const avatar = document.createElement('img');
      avatar.className = 'author-avatar';
      avatar.alt = '';
      avatar.loading = 'lazy';
      avatar.src = avatarUrl;
      avatar.addEventListener('load', scheduleLayout);
      avatar.addEventListener(
        'error',
        () => {
          avatar.replaceWith(makeAvatarPlaceholder());
          scheduleLayout();
        },
        { once: true }
      );
      meta.appendChild(avatar);
    } else {
      meta.appendChild(makeAvatarPlaceholder());
    }

    const identity = document.createElement('div');
    identity.className = 'record-identity';
    const nameLine = document.createElement('div');
    nameLine.className = 'record-name-line';
    if (authorDisplay) {
      const displayTag = document.createElement('span');
      displayTag.className = 'author-tag';
      displayTag.textContent = authorDisplay;
      nameLine.appendChild(displayTag);
    }
    if (authorUser) {
      const handleTag = document.createElement('span');
      handleTag.className = 'author-handle';
      handleTag.textContent = `@${authorUser}`;
      nameLine.appendChild(handleTag);
    }
    if (nameLine.childNodes.length) {
      identity.appendChild(nameLine);
    }
    const timeLine = document.createElement('div');
    timeLine.className = 'record-time';
    if (record.capturedAt) {
      timeLine.appendChild(document.createTextNode(`捕获 ${formatDateShort(record.capturedAt)}`));
    }
    if (record.createdAt) {
      if (timeLine.childNodes.length) {
        timeLine.appendChild(document.createTextNode(' · '));
      }
      timeLine.appendChild(document.createTextNode(`发布 ${formatDateShort(record.createdAt)}`));
    }
    if (timeLine.childNodes.length) {
      timeLine.title = [
        record.capturedAt ? `捕获时间: ${formatDate(record.capturedAt)}` : '',
        record.createdAt ? `创建时间: ${formatDate(record.createdAt)}` : ''
      ]
        .filter(Boolean)
        .join('\n');
      identity.appendChild(timeLine);
    }
    if (identity.childNodes.length) {
      meta.appendChild(identity);
    }
    return meta;
  }

  function buildFacts(record) {
    const facts = document.createElement('div');
    facts.className = 'record-facts';
    const pageUrl = record.context?.pageUrl || record.pageUrl || '';
    const mediaCount = Array.isArray(record.media) ? record.media.length : 0;
    const translatedText = record.translatedText || record.translated_text;
    const entries = [];

    if (/\/i\/bookmarks(?:\/|$|\?)/i.test(pageUrl)) {
      entries.push({ label: 'BOOKMARKS' });
    } else if (/\/home(?:\/|$|\?)/i.test(pageUrl)) {
      entries.push({ label: 'HOME' });
    }
    if (record.language) {
      entries.push({ label: String(record.language).toUpperCase() });
    }
    if (mediaCount) {
      entries.push({ label: `${mediaCount} 个媒体` });
    }
    if (translatedText) {
      entries.push({ label: '已翻译', className: 'translated' });
    }

    entries.forEach(({ label, className }) => {
      const fact = document.createElement('span');
      fact.className = `record-fact${className ? ` ${className}` : ''}`;
      fact.textContent = label;
      facts.appendChild(fact);
    });
    return facts;
  }

  function buildMedia(record, { detailed = false } = {}) {
    if (!Array.isArray(record.media) || !record.media.length) {
      return null;
    }
    const mediaBlock = document.createElement('div');
    mediaBlock.className = 'record-media';
    record.media.forEach((item, index) => {
      const playbackUrl = resolveMediaPlaybackUrl(item);
      const canPlayInline = isPlayableVideoMedia(item, playbackUrl);
      const mediaLink = document.createElement(canPlayInline ? 'div' : 'a');
      if (!canPlayInline) {
        mediaLink.href = resolveMediaLinkUrl(item, record.permalink);
        mediaLink.target = '_blank';
        mediaLink.rel = 'noreferrer noopener';
      }
      mediaLink.className = `media-item${canPlayInline ? ' playable' : ''}`;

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
        video.addEventListener('loadedmetadata', scheduleLayout);
        mediaLink.appendChild(video);
      } else if (previewUrl && (item.type === 'image' || item.type === 'gif' || item.poster)) {
        const preview = document.createElement('img');
        preview.src = previewUrl;
        preview.alt = item.alt || `${item.type || 'media'} ${index + 1}`;
        preview.loading = 'lazy';
        preview.addEventListener('load', scheduleLayout);
        mediaLink.appendChild(preview);
      }

      const label = document.createElement('span');
      label.className = 'media-label';
      const duration = formatMediaDuration(item.duration);
      label.textContent = `${index + 1}/${record.media.length} · ${item.type || 'media'}${duration ? ` · ${duration}` : ''}${item.alt ? ` · ${item.alt}` : ''}`;
      mediaLink.appendChild(label);

      const detailSource = playbackUrl || (isBlobMediaUrl(item.src) ? item.poster : item.src);
      if (detailed && detailSource) {
        const source = document.createElement('span');
        source.className = 'media-source';
        source.textContent = detailSource;
        mediaLink.appendChild(source);
      }

      mediaBlock.appendChild(mediaLink);
    });
    return mediaBlock;
  }

  function buildBody(record, { detailed = false } = {}) {
    const body = document.createElement('div');
    body.className = 'record-body';

    const htmlContent = record.content?.html || record.content_html;
    if (htmlContent) {
      const htmlBlock = document.createElement('pre');
      htmlBlock.className = 'record-body-html';
      htmlBlock.textContent = htmlContent;
      htmlBlock.style.whiteSpace = 'pre-wrap';
      htmlBlock.style.wordBreak = 'break-word';
      body.appendChild(htmlBlock);
    }

    const text = record.content?.text || record.text || record.message;
    if (typeof text === 'string' && text.trim()) {
      const textBlock = document.createElement('div');
      textBlock.className = 'record-body-text';
      textBlock.textContent = text;
      body.appendChild(textBlock);
    } else if (!htmlContent) {
      const rawBlock = document.createElement('pre');
      rawBlock.className = 'record-body-text';
      rawBlock.textContent = JSON.stringify(record, null, 2);
      body.appendChild(rawBlock);
    }

    const translatedText = record.translatedText || record.translated_text;
    if (translatedText) {
      const translationBlock = document.createElement('div');
      translationBlock.className = 'record-translation';
      translationBlock.textContent = translatedText;
      body.appendChild(translationBlock);
    }

    const mediaBlock = buildMedia(record, { detailed });
    if (mediaBlock) {
      body.appendChild(mediaBlock);
    }
    return body;
  }

  function buildActions(record, { onExpand } = {}) {
    const actions = document.createElement('div');
    actions.className = 'record-actions';
    actions.dataset.role = 'record-actions';

    const hasTextContent = Boolean(record.content?.text || record.text || record.message);
    const translatedText = record.translatedText || record.translated_text;

    if (onExpand) {
      const expandBtn = document.createElement('button');
      expandBtn.textContent = '详情';
      expandBtn.className = 'toggle-expand';
      expandBtn.addEventListener('click', onExpand);
      actions.appendChild(expandBtn);
    }

    const htmlContent = record.content?.html || record.content_html;
    if (htmlContent) {
      const toggle = document.createElement('button');
      toggle.className = 'toggle-html';
      toggle.textContent = '展开 HTML 原文';
      toggle.addEventListener('click', () => {
        const htmlBlock = toggle.closest('.record, .modal-scroll')?.querySelector('.record-body-html');
        if (!htmlBlock) {
          return;
        }
        const expanded = !htmlBlock.classList.contains('expanded');
        htmlBlock.classList.toggle('expanded', expanded);
        htmlBlock.toggleAttribute('hidden', !expanded);
        toggle.textContent = expanded ? '收起 HTML 原文' : '展开 HTML 原文';
        scheduleLayout();
      });
      actions.appendChild(toggle);
    }

    const translateBtn = document.createElement('button');
    translateBtn.textContent = translatedText ? '刷新翻译' : '翻译';
    translateBtn.className = 'secondary';
    translateBtn.addEventListener('click', () => handleTranslate(record, translateBtn));
    translateBtn.disabled = !config?.backendUrl || !hasTextContent;
    actions.appendChild(translateBtn);

    if (record.permalink) {
      const link = document.createElement('a');
      link.href = record.permalink;
      link.target = '_blank';
      link.rel = 'noreferrer noopener';
      link.textContent = '原文';
      actions.appendChild(link);
    }

    const deleteBtn = document.createElement('button');
    deleteBtn.textContent = '删除';
    deleteBtn.className = 'danger';
    deleteBtn.addEventListener('click', () => handleDelete(record));
    actions.appendChild(deleteBtn);

    return actions;
  }

  function buildCard(record) {
    const wrapper = document.createElement('article');
    wrapper.className = 'record';
    const identifier = recordIdentifier(record);
    if (identifier) {
      wrapper.dataset.recordId = identifier;
    }

    const header = document.createElement('header');
    const actions = buildActions(record, { onExpand: () => openRecordModal(record) });
    header.appendChild(actions);
    wrapper.appendChild(header);
    wrapper.appendChild(buildMeta(record));
    const facts = buildFacts(record);
    if (facts.childNodes.length) {
      wrapper.appendChild(facts);
    }

    const body = buildBody(record);
    // 卡片里 HTML 原文默认折叠
    const htmlBlock = body.querySelector('.record-body-html');
    if (htmlBlock) {
      htmlBlock.hidden = true;
    }
    wrapper.appendChild(body);
    return wrapper;
  }

  // 长文截断：超过限高时保留 clamp 并显示「展开全文」，否则移除 clamp
  function applyTextClamp(card) {
    const textBlock = card.querySelector('div.record-body-text');
    if (!textBlock) {
      return;
    }
    textBlock.classList.add('clamped');
    if (textBlock.scrollHeight <= textBlock.clientHeight + 4) {
      textBlock.classList.remove('clamped');
      return;
    }
    const expandBtn = card.querySelector('.toggle-expand');
    if (expandBtn) {
      expandBtn.textContent = '展开全文';
    }
  }

  function appendCards(items) {
    const fragment = document.createDocumentFragment();
    const cards = items.map((record) => {
      const card = buildCard(record);
      fragment.appendChild(card);
      return { card, record };
    });
    listEl.appendChild(fragment);
    // 先同步布局确定卡片宽度，再测量截断，否则按全宽折行会误判为短文本
    layoutRecordCards();
    cards.forEach(({ card }) => applyTextClamp(card));
    scheduleLayout();
  }

  function openRecordModal(record) {
    if (!recordModal || !modalContent) {
      return;
    }
    modalContent.innerHTML = '';

    const meta = buildMeta(record);
    modalContent.appendChild(meta);
    const facts = buildFacts(record);
    if (facts.childNodes.length) {
      modalContent.appendChild(facts);
    }

    const body = buildBody(record, { detailed: true });
    body.querySelector('.record-body-text')?.classList.remove('clamped');
    const htmlBlock = body.querySelector('.record-body-html');
    if (htmlBlock) {
      htmlBlock.hidden = true;
    }
    modalContent.appendChild(body);

    const actions = buildActions(record);
    actions.classList.add('modal-actions');
    modalContent.appendChild(actions);

    if (!recordModal.open && typeof recordModal.showModal === 'function') {
      recordModal.showModal();
    }
  }

  function updateSummary() {
    const totalText = total != null ? ` / 总计 ${total} 条` : '';
    if (pagerSummaryEl) {
      pagerSummaryEl.textContent = `已加载 ${records.length} 条${totalText}`;
    }
    if (titleHintEl) {
      titleHintEl.textContent = total != null
        ? `${total.toLocaleString('zh-CN')} 条存档`
        : `${records.length.toLocaleString('zh-CN')} 条已加载`;
    }
  }

  function updateEmptyState() {
    const hasFilters = getActiveFilters().length > 0;
    const isEmpty = records.length === 0 && !loading;
    emptyEl.hidden = !isEmpty;

    if (endStateEl) {
      endStateEl.hidden = loading || loadFailed || records.length === 0 || hasMore;
      endStateEl.textContent = `已加载全部 ${records.length.toLocaleString('zh-CN')} 条记录`;
    }
    if (!isEmpty || !emptyMessageEl || !emptyActionBtn) {
      return;
    }

    if (!config?.historyUrl) {
      emptyMessageEl.textContent = '还没有配置后端查询接口。';
      emptyActionBtn.textContent = '前往设置';
      emptyActionBtn.dataset.action = 'options';
      emptyActionBtn.hidden = false;
    } else if (loadFailed) {
      emptyMessageEl.textContent = '加载失败，请检查接口配置或稍后重试。';
      emptyActionBtn.textContent = '重新加载';
      emptyActionBtn.dataset.action = 'retry';
      emptyActionBtn.hidden = false;
    } else if (hasFilters) {
      emptyMessageEl.textContent = '没有符合当前筛选条件的记录。';
      emptyActionBtn.textContent = '清除筛选';
      emptyActionBtn.dataset.action = 'clear';
      emptyActionBtn.hidden = false;
    } else {
      emptyMessageEl.textContent = '存档里还没有记录。';
      emptyActionBtn.hidden = true;
      delete emptyActionBtn.dataset.action;
    }
  }

  async function loadRecords({ reset = false } = {}) {
    if (loading) {
      if (reset) {
        pendingReset = true;
      }
      return;
    }
    if (!reset && !hasMore) {
      return;
    }
    if (!config?.historyUrl) {
      setStatus('未配置查询接口，请在扩展设置中填写。', true);
      loadFailed = false;
      hasMore = false;
      updateEmptyState();
      return;
    }

    loading = true;
    loadFailed = false;
    if (loaderEl) {
      loaderEl.hidden = false;
    }
    if (reset) {
      records = [];
      listEl.innerHTML = '';
      total = null;
      hasMore = true;
      listEl.style.height = '';
    }
    updateEmptyState();
    setStatus(`正在加载… (已 ${records.length} 条)`);
    refreshBtn.disabled = true;
    try {
      const response = await fetchStoredRecords({
        limit,
        offset: records.length,
        username: filterUsername || undefined,
        text: filterText || undefined,
        tweetId: filterTweetId || undefined,
        language: filterLanguage || undefined,
        page: filterPage || undefined,
        hasTranslation: filterHasTranslation,
        hasMedia: filterHasMedia
      });
      if (!response?.ok) {
        throw new Error(response?.error || '未知错误');
      }
      if (pendingReset) {
        return;
      }
      const items = Array.isArray(response.items)
        ? response.items
        : Array.isArray(response.raw)
          ? response.raw
          : [];
      lastCount = items.length;

      if (Number.isFinite(response.limit) && response.limit > 0) {
        limit = response.limit;
        if (limitInput) {
          limitInput.value = limit;
        }
      }
      if (Number.isFinite(response.total)) {
        total = response.total;
      }

      records.push(...items);
      appendCards(items);
      hasMore = total != null ? records.length < total : lastCount === limit;

      updateSummary();
      setStatus(`更新于 ${updateTimeFormatter.format(new Date())}`);
      if (shouldScrollTop) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
        shouldScrollTop = false;
      }
    } catch (error) {
      console.error('history: failed to fetch records', error);
      setStatus(`查询失败：${error instanceof Error ? error.message : String(error)}`, true);
      if (pagerSummaryEl && records.length === 0) {
        pagerSummaryEl.textContent = '暂无数据';
      }
      lastCount = 0;
      hasMore = false;
      loadFailed = true;
      shouldScrollTop = false;
    } finally {
      loading = false;
      if (loaderEl) {
        loaderEl.hidden = true;
      }
      refreshBtn.disabled = false;
      if (pendingReset) {
        pendingReset = false;
        loadRecords({ reset: true });
        return;
      }
      updateEmptyState();
    }
    prefillIfNeeded();
  }

  // 首屏或内容不足以滚动时自动预加载下一页
  function prefillIfNeeded() {
    layoutRecordCards();
    if (
      hasMore &&
      !loading &&
      document.documentElement.scrollHeight <= window.innerHeight + 4
    ) {
      loadRecords();
    }
  }

  function onScroll() {
    if (loading || !hasMore) {
      return;
    }
    if (window.innerHeight + window.scrollY >= document.body.offsetHeight - 800) {
      loadRecords();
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

  async function handleDelete(record) {
    if (!config?.deleteUrlTemplate) {
      alert('未配置删除接口。');
      return;
    }
    const identifier = record.id ?? record.tweetId;
    if (!identifier) {
      alert('记录缺少可删除的 ID。');
      return;
    }
    if (!window.confirm(`确认删除记录 ${identifier} ?`)) {
      return;
    }
    try {
      const deleteUrl = config.deleteUrlTemplate.replace(
        '{id}',
        encodeURIComponent(String(identifier))
      );
      await requestJson(deleteUrl, { method: 'DELETE' });
      const key = recordIdentifier(record);
      const card = key
        ? listEl.querySelector(`[data-record-id="${CSS.escape(key)}"]`)
        : null;
      card?.remove();
      records = records.filter((item) => recordIdentifier(item) !== key);
      if (total != null) {
        total = Math.max(0, total - 1);
      }
      scheduleLayout();
      updateSummary();
      updateEmptyState();
      setStatus(`已删除 ${identifier}。`);
      if (recordModal?.open) {
        recordModal.close();
      }
      prefillIfNeeded();
    } catch (error) {
      console.error('history: failed to delete record', error);
      alert(`删除失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function handleTranslate(record, button) {
    if (!config?.backendUrl) {
      alert('未配置后端 URL，无法翻译。');
      return;
    }
    if (!record?.id) {
      alert('记录缺少可翻译的 ID。');
      return;
    }
    const originalLabel = button.textContent;
    button.disabled = true;
    button.textContent = '翻译中…';
    setStatus(`正在请求翻译 ${record.id} …`);
    try {
      const translateUrl = config.translateUrlTemplate.replace(
        '{id}',
        encodeURIComponent(String(record.id))
      );
      await requestJson(translateUrl, { method: 'POST' });
      setStatus('翻译完成，正在更新卡片…');
      await refreshSingleRecord(record);
    } catch (error) {
      console.error('history: failed to translate tweet', error);
      alert(`翻译失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      button.disabled = false;
      button.textContent = originalLabel;
    }
  }

  // 翻译成功后精确拉取该条记录并原地替换卡片，避免全量刷新丢失滚动位置
  async function refreshSingleRecord(record) {
    const key = recordIdentifier(record);
    try {
      const response = await fetchStoredRecords({
        limit: 1,
        offset: 0,
        tweetId: String(record.tweetId ?? record.id)
      });
      const item = Array.isArray(response?.items) ? response.items[0] : null;
      if (!response?.ok || !item) {
        setStatus('翻译完成，滚动或刷新后显示最新翻译。');
        return;
      }
      const index = records.findIndex((entry) => recordIdentifier(entry) === key);
      if (index >= 0) {
        records[index] = item;
      }
      const oldCard = key
        ? listEl.querySelector(`[data-record-id="${CSS.escape(key)}"]`)
        : null;
      if (oldCard) {
        const newCard = buildCard(item);
        oldCard.replaceWith(newCard);
        applyTextClamp(newCard);
        scheduleLayout();
      }
      if (recordModal?.open) {
        openRecordModal(item);
      }
      setStatus(`翻译完成：${record.id}`);
    } catch (error) {
      console.warn('history: failed to refresh translated record', error);
      setStatus('翻译完成，滚动或刷新后显示最新翻译。');
    }
  }

  refreshBtn.addEventListener('click', () => {
    shouldScrollTop = true;
    loadRecords({ reset: true });
  });

  limitInput.addEventListener('change', () => {
    const value = Number.parseInt(limitInput.value, 10);
    if (!Number.isFinite(value) || value <= 0) {
      limitInput.value = limit;
      return;
    }
    limit = value;
    shouldScrollTop = true;
    loadRecords({ reset: true });
  });

  optionsBtn.addEventListener('click', () => {
    window.location.assign('/docs');
  });

  window.addEventListener('resize', () => {
    if (listEl?.children.length) {
      scheduleLayout();
    }
    prefillIfNeeded();
  });
  window.addEventListener('scroll', onScroll, { passive: true });

  recordModal?.addEventListener('click', (event) => {
    if (event.target === recordModal) {
      recordModal.close();
    }
  });
  document.getElementById('modalCloseBtn')?.addEventListener('click', () => {
    recordModal?.close();
  });

  function applyFilters() {
    filterUsername = usernameInput?.value.trim().replace(/^@/, '') ?? '';
    filterText = textInput?.value.trim() ?? '';
    filterTweetId = tweetIdInput?.value.trim() ?? '';
    filterLanguage = languageInput?.value.trim() ?? '';
    filterPage = pageInput?.value ?? '';
    filterHasTranslation = normalizeBooleanFilter(translationInput?.value ?? '');
    filterHasMedia = normalizeBooleanFilter(mediaInput?.value ?? '');
    shouldScrollTop = true;
    renderActiveFilters();
    if (advancedFilters && window.matchMedia('(max-width: 640px)').matches) {
      advancedFilters.open = false;
    }
    loadRecords({ reset: true });
  }

  function clearFilters() {
    if (usernameInput) {
      usernameInput.value = '';
    }
    if (textInput) {
      textInput.value = '';
    }
    if (tweetIdInput) {
      tweetIdInput.value = '';
    }
    if (languageInput) {
      languageInput.value = '';
    }
    if (pageInput) {
      pageInput.value = '';
    }
    if (translationInput) {
      translationInput.value = '';
    }
    if (mediaInput) {
      mediaInput.value = '';
    }
    filterUsername = '';
    filterText = '';
    filterTweetId = '';
    filterLanguage = '';
    filterPage = '';
    filterHasTranslation = undefined;
    filterHasMedia = undefined;
    shouldScrollTop = true;
    renderActiveFilters();
    loadRecords({ reset: true });
  }

  searchForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    applyFilters();
  });
  resetBtn?.addEventListener('click', clearFilters);

  emptyActionBtn?.addEventListener('click', () => {
    if (emptyActionBtn.dataset.action === 'options') {
      optionsBtn?.click();
    } else if (emptyActionBtn.dataset.action === 'clear') {
      clearFilters();
    } else if (emptyActionBtn.dataset.action === 'retry') {
      loadRecords({ reset: true });
    }
  });

  document.addEventListener('keydown', (event) => {
    const target = event.target;
    const isTyping =
      target instanceof HTMLInputElement ||
      target instanceof HTMLSelectElement ||
      target instanceof HTMLTextAreaElement ||
      target?.isContentEditable;
    if (event.key === '/' && !isTyping && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      textInput?.focus();
    }
  });

  function buildExportUrl(format) {
    if (!config?.historyUrl) {
      throw new Error('未配置查询接口，无法导出。');
    }

    const targetPath = format === 'csv' ? '/tweets.csv' : '/tweets.ndjson';

    try {
      const url = new URL(config.historyUrl);
      const replacedPath = url.pathname.replace(/\/tweets(?:\.[a-z0-9]+)?$/i, targetPath);
      url.pathname =
        replacedPath === url.pathname
          ? `${url.pathname.replace(/\/$/, '')}.${format === 'csv' ? 'csv' : 'ndjson'}`
          : replacedPath;
      url.search = '';
      url.searchParams.set('limit', '5000');
      if (filterUsername) {
        url.searchParams.set('username', filterUsername);
      }
      if (filterText) {
        url.searchParams.set('text', filterText);
      }
      if (filterTweetId) {
        url.searchParams.set('tweetId', filterTweetId);
      }
      if (filterLanguage) {
        url.searchParams.set('language', filterLanguage);
      }
      if (filterPage) {
        url.searchParams.set('page', filterPage);
      }
      if (typeof filterHasTranslation === 'boolean') {
        url.searchParams.set('hasTranslation', filterHasTranslation ? 'true' : 'false');
      }
      if (typeof filterHasMedia === 'boolean') {
        url.searchParams.set('hasMedia', filterHasMedia ? 'true' : 'false');
      }
      return url.toString();
    } catch (error) {
      const replacedUrl = config.historyUrl.replace(
        /\/tweets(?:\.[a-z0-9]+)?(?:\?.*)?$/i,
        targetPath
      );
      const baseUrl =
        replacedUrl === config.historyUrl
          ? `${config.historyUrl.replace(/\?.*$/, '').replace(/\/$/, '')}.${format === 'csv' ? 'csv' : 'ndjson'}`
          : replacedUrl;
      const params = new URLSearchParams();
      params.set('limit', '5000');
      if (filterUsername) {
        params.set('username', filterUsername);
      }
      if (filterText) {
        params.set('text', filterText);
      }
      if (filterTweetId) {
        params.set('tweetId', filterTweetId);
      }
      if (filterLanguage) {
        params.set('language', filterLanguage);
      }
      if (filterPage) {
        params.set('page', filterPage);
      }
      if (typeof filterHasTranslation === 'boolean') {
        params.set('hasTranslation', filterHasTranslation ? 'true' : 'false');
      }
      if (typeof filterHasMedia === 'boolean') {
        params.set('hasMedia', filterHasMedia ? 'true' : 'false');
      }
      return `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}${params.toString()}`;
    }
  }

  async function handleExport(format) {
    const button = format === 'csv' ? exportCsvBtn : exportNdjsonBtn;
    const label = format === 'csv' ? 'CSV' : 'NDJSON';
    const originalText = button?.textContent;

    if (button) {
      button.disabled = true;
      button.textContent = '导出中…';
    }

    try {
      const response = await fetch(buildExportUrl(format), {
        headers: {
          Accept: format === 'csv' ? 'text/csv' : 'application/x-ndjson'
        }
      });
      if (!response.ok) {
        throw new Error(`导出接口返回 ${response.status}`);
      }

      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const downloadLink = document.createElement('a');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      downloadLink.href = objectUrl;
      downloadLink.download = `twitter-stream-forwarder-${stamp}.${format === 'csv' ? 'csv' : 'ndjson'}`;
      document.body.appendChild(downloadLink);
      downloadLink.click();
      downloadLink.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      setStatus(`已导出当前筛选结果（${label}）。`);
    } catch (error) {
      console.error('history: failed to export records', error);
      alert(`导出失败：${error instanceof Error ? error.message : String(error)}`);
      setStatus(`导出失败：${error instanceof Error ? error.message : String(error)}`, true);
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = originalText || `导出 ${label}`;
      }
    }
  }

  exportNdjsonBtn?.addEventListener('click', () => handleExport('ndjson'));
  exportCsvBtn?.addEventListener('click', () => handleExport('csv'));

  renderActiveFilters();

  const apiOrigin = window.location.origin.replace(/\/$/, '');
  config = {
    historyUrl: `${apiOrigin}/tweets`,
    deleteUrlTemplate: `${apiOrigin}/ingest/tweets/{id}`,
    translateUrlTemplate: `${apiOrigin}/tweets/{id}/translate`,
    backendUrl: apiOrigin
  };
  setStatus('后端已连接。');
  await loadRecords({ reset: true });
})();
