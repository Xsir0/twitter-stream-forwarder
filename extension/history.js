(async function () {
  const statusEl = document.getElementById('status');
  const listEl = document.getElementById('list');
  const emptyEl = document.getElementById('empty');
  const refreshBtn = document.getElementById('refreshBtn');
  const optionsBtn = document.getElementById('optionsBtn');
  const limitInput = document.getElementById('limitInput');
  const prevBtn = document.getElementById('prevBtn');
  const nextBtn = document.getElementById('nextBtn');
  const pagerSummaryEl = document.getElementById('pagerSummary');
  const usernameInput = document.getElementById('usernameInput');
  const textInput = document.getElementById('textInput');
  const tweetIdInput = document.getElementById('tweetIdInput');
  const languageInput = document.getElementById('languageInput');
  const pageInput = document.getElementById('pageInput');
  const translationInput = document.getElementById('translationInput');
  const mediaInput = document.getElementById('mediaInput');
  const searchBtn = document.getElementById('searchBtn');
  const resetBtn = document.getElementById('resetBtn');
  const exportNdjsonBtn = document.getElementById('exportNdjsonBtn');
  const exportCsvBtn = document.getElementById('exportCsvBtn');

  let config = null;
  let limit = Number.parseInt(limitInput?.value, 10) || 20;
  let offset = 0;
  let total = null;
  let lastCount = 0;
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

  function normalizeBooleanFilter(value) {
    if (value === 'true') {
      return true;
    }
    if (value === 'false') {
      return false;
    }
    return undefined;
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

  function render(records) {
    listEl.innerHTML = '';
    if (!Array.isArray(records) || records.length === 0) {
      emptyEl.hidden = false;
      if (listEl) {
        listEl.style.height = '';
      }
      return;
    }
    emptyEl.hidden = true;

    const fragment = document.createDocumentFragment();

    records.forEach((record) => {
      const wrapper = document.createElement('article');
      wrapper.className = 'record';

      const header = document.createElement('header');
      const meta = document.createElement('div');
      meta.className = 'record-meta';
      const authorDisplay = record.author?.displayName || record.author?.name;
      const authorUser = record.author?.username || record.username;
      if (authorDisplay) {
        const displayTag = document.createElement('span');
        displayTag.className = 'author-tag';
        displayTag.textContent = authorDisplay;
        meta.appendChild(displayTag);
      }
      if (authorUser) {
        const handleTag = document.createElement('span');
        handleTag.className = 'author-handle';
        handleTag.textContent = `@${authorUser}`;
        meta.appendChild(handleTag);
      }
      if (record.capturedAt) {
        meta.appendChild(
          document.createTextNode(` 捕获时间: ${formatDate(record.capturedAt)}`)
        );
      }
      if (record.createdAt) {
        meta.appendChild(
          document.createTextNode(` 创建时间: ${formatDate(record.createdAt)}`)
        );
      }

      const body = document.createElement('div');
      body.className = 'record-body';
      const actions = document.createElement('div');
      actions.className = 'record-actions';
      actions.dataset.role = 'record-actions';

      const hasTextContent = Boolean(record.content?.text || record.text || record.message);

      const translatedText = record.translatedText || record.translated_text;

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

      const htmlContent = record.content?.html || record.content_html;
      let htmlBlock = null;
      if (htmlContent) {
        htmlBlock = document.createElement('pre');
        htmlBlock.className = 'record-body-html';
        htmlBlock.textContent = htmlContent;
        htmlBlock.style.whiteSpace = 'pre-wrap';
        htmlBlock.style.wordBreak = 'break-word';
        const toggle = document.createElement('button');
        toggle.className = 'toggle-html';
        toggle.textContent = '展开 HTML 原文';

        let expanded = false;
        toggle.addEventListener('click', () => {
          expanded = !expanded;
          htmlBlock.classList.toggle('expanded', expanded);
          htmlBlock.toggleAttribute('hidden', !expanded);
          toggle.textContent = expanded ? '收起 HTML 原文' : '展开 HTML 原文';
          scheduleLayout();
        });

        actions.insertBefore(toggle, actions.firstChild);
        htmlBlock.hidden = true;
      }
      const text = record.content?.text || record.text || record.message;
      let textBlock = null;
      if (typeof text === 'string' && text.trim()) {
        textBlock = document.createElement('div');
        textBlock.className = 'record-body-text';
        textBlock.textContent = text;
      } else if (!htmlContent) {
        const rawBlock = document.createElement('pre');
        rawBlock.className = 'record-body-text';
        rawBlock.textContent = JSON.stringify(record, null, 2);
        textBlock = rawBlock;
      }

      if (actions.childNodes.length > 0) {
        header.appendChild(actions);
        wrapper.appendChild(header);
      }
      if (htmlBlock) {
        body.appendChild(htmlBlock);
      }
      if (textBlock) {
        body.appendChild(textBlock);
      }
      if (translatedText) {
        const translationBlock = document.createElement('div');
        translationBlock.className = 'record-translation';
        translationBlock.textContent = translatedText;
        body.appendChild(translationBlock);
      }

      if (Array.isArray(record.media) && record.media.length) {
        const mediaBlock = document.createElement('div');
        mediaBlock.className = 'record-media';
        record.media.forEach((item, index) => {
          const mediaLink = document.createElement('a');
          mediaLink.href = resolveMediaLinkUrl(item, record.permalink);
          mediaLink.target = '_blank';
          mediaLink.rel = 'noreferrer noopener';
          mediaLink.style.display = 'flex';
          mediaLink.style.flexDirection = 'column';
          mediaLink.style.gap = '6px';
          mediaLink.style.marginTop = '10px';
          mediaLink.style.textDecoration = 'none';

          const previewUrl = resolveMediaPreviewUrl(item);
          if (previewUrl && (item.type === 'image' || item.type === 'gif' || item.poster)) {
            const preview = document.createElement('img');
            preview.src = previewUrl;
            preview.alt = item.alt || `${item.type || 'media'} ${index + 1}`;
            preview.loading = 'lazy';
            preview.style.maxWidth = '100%';
            preview.style.maxHeight = '220px';
            preview.style.objectFit = 'cover';
            preview.style.borderRadius = '10px';
            mediaLink.appendChild(preview);
          }

          const label = document.createElement('span');
          label.textContent = `${index + 1}. ${item.type}${item.alt ? ` (${item.alt})` : ''}`;
          mediaLink.appendChild(label);

          if (item.src) {
            const source = document.createElement('span');
            source.textContent = item.src;
            source.style.fontSize = '12px';
            source.style.wordBreak = 'break-all';
            mediaLink.appendChild(source);
          }

          mediaBlock.appendChild(mediaLink);
        });
        body.appendChild(mediaBlock);
      }

      wrapper.appendChild(meta);
      wrapper.appendChild(body);

      fragment.appendChild(wrapper);
    });

    listEl.appendChild(fragment);
    scheduleLayout();
  }

  function updatePagerState() {
    prevBtn.disabled = offset <= 0;
    const hasMore = total != null ? offset + limit < total : lastCount === limit;
    nextBtn.disabled = !hasMore;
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

  async function fetchRecords(allowRetry = true) {
    if (!config?.historyUrl) {
      setStatus('未配置查询接口，请在扩展设置中填写。', true);
      render([]);
      total = null;
      offset = 0;
      lastCount = 0;
      updatePagerState();
      return;
    }

    setStatus(`正在查询… (offset=${offset}, limit=${limit})`);
    console.debug('history: fetch params', {
      limit,
      offset,
      username: filterUsername,
      text: filterText,
      tweetId: filterTweetId,
      language: filterLanguage,
      page: filterPage,
      hasTranslation: filterHasTranslation,
      hasMedia: filterHasMedia
    });
    refreshBtn.disabled = true;
    nextBtn.disabled = true;
    prevBtn.disabled = true;
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'fetchStoredRecords',
        limit,
        offset,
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
      if (Number.isFinite(response.offset) && response.offset >= 0) {
        offset = response.offset;
      }
      total = Number.isFinite(response.total) ? response.total : null;

      if (items.length === 0 && offset > 0 && allowRetry) {
        offset = Math.max(0, offset - limit);
        return fetchRecords(false);
      }

      render(items);
      const startIndex = items.length ? offset + 1 : offset;
      const endIndex = offset + items.length;
      const totalText = total != null ? ` / 总计 ${total} 条` : '';
      setStatus(`展示 ${startIndex}-${endIndex} 条${totalText}`);
      if (pagerSummaryEl) {
        pagerSummaryEl.textContent =
          total != null
            ? `展示 ${startIndex}-${endIndex} 条 / 总计 ${total} 条`
            : `展示 ${startIndex}-${endIndex} 条`;
      }
      if (shouldScrollTop) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
        shouldScrollTop = false;
      }
    } catch (error) {
      console.error('history: failed to fetch records', error);
      setStatus(`查询失败：${error instanceof Error ? error.message : String(error)}`, true);
      render([]);
      if (pagerSummaryEl) {
        pagerSummaryEl.textContent = '暂无数据';
      }
      lastCount = 0;
      shouldScrollTop = false;
    } finally {
      refreshBtn.disabled = false;
      updatePagerState();
    }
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
      const response = await chrome.runtime.sendMessage({
        type: 'deleteStoredRecord',
        id: identifier,
        record
      });
      if (!response?.ok) {
        throw new Error(response?.error || '未知错误');
      }
      setStatus(`已删除 ${identifier}，正在刷新…`);
      await fetchRecords();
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
      const response = await chrome.runtime.sendMessage({
        type: 'translateTweet',
        tweetId: record.id
      });
      if (!response?.ok) {
        throw new Error(response?.error || '未知错误');
      }
      setStatus(`翻译完成，刷新列表中…`);
      await fetchRecords();
    } catch (error) {
      console.error('history: failed to translate tweet', error);
      alert(`翻译失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      button.disabled = false;
      button.textContent = originalLabel;
    }
  }

  refreshBtn.addEventListener('click', () => fetchRecords());
  prevBtn.addEventListener('click', () => {
    if (offset <= 0) {
      return;
    }
    offset = Math.max(0, offset - limit);
    shouldScrollTop = true;
    fetchRecords();
  });
  nextBtn.addEventListener('click', () => {
    offset += limit;
    shouldScrollTop = true;
    fetchRecords();
  });

  limitInput.addEventListener('change', () => {
    const value = Number.parseInt(limitInput.value, 10);
    if (!Number.isFinite(value) || value <= 0) {
      limitInput.value = limit;
      return;
    }
    limit = value;
    offset = 0;
    shouldScrollTop = true;
    fetchRecords();
  });

  optionsBtn.addEventListener('click', () => {
    chrome.runtime.openOptionsPage().catch((error) => {
      console.error('history: failed to open options page', error);
      alert('无法打开设置页面，请从 chrome://extensions/ 手动打开。');
    });
  });

  window.addEventListener('resize', () => {
    if (listEl?.children.length) {
      scheduleLayout();
    }
  });

  function applyFilters() {
    filterUsername = usernameInput?.value.trim() ?? '';
    filterText = textInput?.value.trim() ?? '';
    filterTweetId = tweetIdInput?.value.trim() ?? '';
    filterLanguage = languageInput?.value.trim() ?? '';
    filterPage = pageInput?.value ?? '';
    filterHasTranslation = normalizeBooleanFilter(translationInput?.value ?? '');
    filterHasMedia = normalizeBooleanFilter(mediaInput?.value ?? '');
    offset = 0;
    shouldScrollTop = true;
    fetchRecords();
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
    offset = 0;
    shouldScrollTop = true;
    fetchRecords();
  }

  function handleFilterKey(event) {
    if (event.key === 'Enter') {
      event.preventDefault();
      applyFilters();
    }
  }

  searchBtn?.addEventListener('click', applyFilters);
  resetBtn?.addEventListener('click', clearFilters);
  usernameInput?.addEventListener('keydown', handleFilterKey);
  textInput?.addEventListener('keydown', handleFilterKey);
  tweetIdInput?.addEventListener('keydown', handleFilterKey);
  languageInput?.addEventListener('keydown', handleFilterKey);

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

  try {
    const response = await chrome.runtime.sendMessage({ type: 'getConfig' });
    if (response?.config) {
      config = response.config;
      setStatus('配置加载完成。');
      await fetchRecords();
      return;
    }
  } catch (error) {
    console.warn('history: failed to obtain config from service worker', error);
  }

  config = await chrome.storage.local.get({
    historyUrl: '',
    deleteUrlTemplate: '',
    backendUrl: ''
  });
  setStatus('已从存储加载配置。');
  fetchRecords();
})();
