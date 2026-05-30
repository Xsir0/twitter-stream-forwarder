(async function () {
  const form = document.getElementById('config-form');
  const apiBaseUrlInput = document.getElementById('apiBaseUrl');
  const enableBackendPushInput = document.getElementById('enableBackendPush');
  const localTweetLimitInput = document.getElementById('localTweetLimit');
  const batchSizeInput = document.getElementById('batchSize');
  const flushIntervalInput = document.getElementById('flushIntervalMs');
  const enableBrowserBridgeInput = document.getElementById('enableBrowserBridge');
  const bridgeAdapterTypeInput = document.getElementById('bridgeAdapterType');
  const bridgeTargetModeInput = document.getElementById('bridgeTargetMode');
  const bridgeHttpConfigEl = document.getElementById('bridgeHttpConfig');
  const bridgeHttpEndpointInput = document.getElementById('bridgeHttpEndpoint');
  const bridgeSharedTokenInput = document.getElementById('bridgeSharedToken');
  const enableHttpRelaySyncInput = document.getElementById('enableHttpRelaySync');
  const relayHttpEndpointInput = document.getElementById('relayHttpEndpoint');
  const relaySharedTokenInput = document.getElementById('relaySharedToken');
  const bridgeStatusSummaryEl = document.getElementById('bridgeStatusSummary');
  const bridgeTargetUrlInput = document.getElementById('bridgeTargetUrl');
  const bridgeEvalExpressionInput = document.getElementById('bridgeEvalExpression');
  const bridgeCookieUrlInput = document.getElementById('bridgeCookieUrl');
  const bridgeRefreshStatusButton = document.getElementById('bridgeRefreshStatus');
  const bridgeListTabsButton = document.getElementById('bridgeListTabs');
  const bridgeNavigateButton = document.getElementById('bridgeNavigate');
  const bridgeFocusManagedTabButton = document.getElementById('bridgeFocusManagedTab');
  const bridgeExportHistoryButton = document.getElementById('bridgeExportHistory');
  const bridgeRunEvalButton = document.getElementById('bridgeRunEval');
  const bridgeGetCookiesButton = document.getElementById('bridgeGetCookies');
  const bridgeCaptureScreenshotButton = document.getElementById('bridgeCaptureScreenshot');
  const bridgeClearHistoryButton = document.getElementById('bridgeClearHistory');
  const bridgeHistoryFilterInput = document.getElementById('bridgeHistoryFilter');
  const bridgeResultEl = document.getElementById('bridgeResult');
  const bridgeScreenshotPreviewEl = document.getElementById('bridgeScreenshotPreview');
  const bridgeHistoryEl = document.getElementById('bridgeHistory');
  const translationSupplierInput = document.getElementById('translationSupplier');
  const translationBaseUrlInput = document.getElementById('translationBaseUrl');
  const translationTokenInput = document.getElementById('translationToken');
  const tokenStatusEl = document.getElementById('tokenStatus');
  const statusEl = document.getElementById('status');

  let tokenPresent = false;
  let lastBridgeStatus = null;

  async function loadConfig() {
    try {
      const response = await withTimeout(
        chrome.runtime.sendMessage({ type: 'getConfig' }),
        4000,
        '读取配置超时'
      );
      if (response?.config) {
        applyConfig(response.config);
      }
    } catch (error) {
      console.warn('options: failed to ask service worker for config, falling back to storage', error);
    }

    const stored = await chrome.storage.local.get({
      apiBaseUrl: '',
      backendUrl: '',
      enableBackendPush: true,
      localTweetLimit: 200,
      batchSize: 10,
      flushIntervalMs: 10000,
      enableBrowserBridge: false,
      bridgeAdapterType: 'local',
      bridgeTargetMode: 'managed',
      bridgeHttpEndpoint: '',
      bridgeSharedToken: '',
      enableHttpRelaySync: false,
      relayHttpEndpoint: '',
      relaySharedToken: '',
      translationSupplier: 'siliconflow',
      translationBaseUrl: 'https://api.siliconflow.cn/v1/chat/completions',
      translationToken: ''
    });
    applyConfig(stored);

    loadTranslationConfig().catch((error) => {
      console.warn('options: background translation config refresh failed', error);
    });
  }

  function applyConfig(config) {
    const baseFromConfig = deriveBaseUrl(config);
    apiBaseUrlInput.value = baseFromConfig ?? '';
    enableBackendPushInput.checked = config.enableBackendPush !== false;
    localTweetLimitInput.value = config.localTweetLimit ?? 200;
    batchSizeInput.value = config.batchSize ?? 10;
    flushIntervalInput.value = config.flushIntervalMs ?? 10000;
    enableBrowserBridgeInput.checked = config.enableBrowserBridge === true;
    bridgeAdapterTypeInput.value = normalizeBridgeAdapterType(config.bridgeAdapterType);
    bridgeTargetModeInput.value = normalizeBridgeTargetMode(config.bridgeTargetMode);
    bridgeHttpEndpointInput.value = config.bridgeHttpEndpoint ?? '';
    bridgeSharedTokenInput.value = config.bridgeSharedToken ?? '';
    enableHttpRelaySyncInput.checked = config.enableHttpRelaySync === true;
    relayHttpEndpointInput.value = config.relayHttpEndpoint ?? '';
    relaySharedTokenInput.value = config.relaySharedToken ?? '';
    syncBridgeAdapterVisibility();
    translationSupplierInput.value = config.translationSupplier ?? 'siliconflow';
    translationBaseUrlInput.value =
      config.translationBaseUrl ?? 'https://api.siliconflow.cn/v1/chat/completions';
    translationTokenInput.value = config.translationToken ?? '';
    updateTokenStatus(Boolean(config.translationToken));
  }

  function setStatus(message, isError = false) {
    statusEl.textContent = message;
    statusEl.classList.toggle('error', isError);
  }

  function withTimeout(promise, timeoutMs, message) {
    return Promise.race([
      promise,
      new Promise((_, reject) => {
        window.setTimeout(() => reject(new Error(message)), timeoutMs);
      })
    ]);
  }

  function normalizeBaseUrl(raw) {
    if (typeof raw !== 'string') {
      return '';
    }
    let value = raw.trim();
    if (!value) {
      return '';
    }
    value = value.replace(/\/*$/, '');
    return value;
  }

  function buildEndpoint(baseUrl, suffix) {
    const base = normalizeBaseUrl(baseUrl);
    if (!base) {
      return '';
    }
    const path = suffix.startsWith('/') ? suffix : `/${suffix}`;
    return `${base}${path}`;
  }

  function deriveBaseUrl(config) {
    if (typeof config?.apiBaseUrl === 'string' && config.apiBaseUrl.trim()) {
      return normalizeBaseUrl(config.apiBaseUrl);
    }
    const ingestUrl = typeof config?.backendUrl === 'string' ? config.backendUrl : '';
    if (ingestUrl) {
      return ingestUrl.replace(/\/ingest\/?$/i, '');
    }
    const historyUrl = typeof config?.historyUrl === 'string' ? config.historyUrl : '';
    if (historyUrl) {
      return historyUrl.replace(/\/tweets\/?$/i, '');
    }
    return '';
  }

  function normalizeBridgeTargetMode(raw) {
    return raw === 'active' ? 'active' : 'managed';
  }

  function normalizeBridgeAdapterType(raw) {
    return raw === 'http' ? 'http' : 'local';
  }

  function syncBridgeAdapterVisibility() {
    if (!bridgeHttpConfigEl) {
      return;
    }
    bridgeHttpConfigEl.style.display =
      normalizeBridgeAdapterType(bridgeAdapterTypeInput.value) === 'http' ? 'grid' : 'none';
  }

  function updateTokenStatus(present) {
    tokenPresent = present;
    if (tokenStatusEl) {
      tokenStatusEl.textContent = present
        ? '已设置 Token。留空将清除现有值。'
        : 'Token 未设置。保存时会写入新的值。';
    }
  }

  async function loadTranslationConfig() {
    try {
      const response = await withTimeout(
        chrome.runtime.sendMessage({ type: 'getTranslationConfig' }),
        5000,
        '读取翻译配置超时'
      );
      if (response?.ok && response.config) {
        const { supplier, baseUrl, tokenPresent: present, token } = response.config;
        translationSupplierInput.value = supplier ?? translationSupplierInput.value;
        translationBaseUrlInput.value = baseUrl ?? translationBaseUrlInput.value;
        if (typeof token === 'string' && token) {
          translationTokenInput.value = token;
        } else if (!present) {
          translationTokenInput.value = '';
        }
        updateTokenStatus(Boolean(present || token));
      } else if (response?.config) {
        updateTokenStatus(Boolean(response.config.tokenPresent));
      }
    } catch (error) {
      console.warn('options: failed to load translation config from backend', error);
    }
  }

  function resetBridgePreview() {
    if (!bridgeScreenshotPreviewEl) {
      return;
    }
    bridgeScreenshotPreviewEl.hidden = true;
    bridgeScreenshotPreviewEl.removeAttribute('src');
  }

  function renderBridgeResult(value, options = {}) {
    if (!bridgeResultEl) {
      return;
    }

    const title = options.title ? `${options.title}\n\n` : '';
    if (typeof value === 'string') {
      bridgeResultEl.textContent = `${title}${value}`;
      return;
    }

    try {
      bridgeResultEl.textContent = `${title}${JSON.stringify(value, null, 2)}`;
    } catch (error) {
      bridgeResultEl.textContent = `${title}${String(value)}`;
    }
  }

  function formatBridgeStatus(bridge) {
    if (!bridge) {
      return 'Browser Bridge 状态不可用。';
    }

    const lines = [
      `状态: ${bridge.enabled ? '已启用' : '未启用'}`,
      `适配器: ${bridge.adapterLabel || bridge.adapterType || 'local'}`,
      `默认目标: ${bridge.defaultTargetMode === 'active' ? '当前活动标签页' : '扩展托管标签页'}`,
      `托管标签页: ${bridge.managedTab ? `${bridge.managedTab.id} ${bridge.managedTab.url || ''}`.trim() : '未创建'}`,
      `当前活动标签页: ${bridge.activeTab ? `${bridge.activeTab.id} ${bridge.activeTab.url || ''}`.trim() : '未知'}`,
      `最近命令: ${bridge.lastCommandName || '无'}`,
      `最近执行时间: ${bridge.lastCommandAt || '无'}`,
      `最近错误: ${bridge.lastError || '无'}`
    ];
    return lines.join('\n');
  }

  function renderBridgeHistory(history) {
    if (!bridgeHistoryEl) {
      return;
    }

    const mode = bridgeHistoryFilterInput?.value === 'failures' ? 'failures' : 'all';
    const filteredHistory = Array.isArray(history)
      ? history.filter((item) => (mode === 'failures' ? item?.success === false : true))
      : [];

    if (!filteredHistory.length) {
      bridgeHistoryEl.textContent = '暂无历史。';
      return;
    }

    bridgeHistoryEl.textContent = filteredHistory
      .map((item) => {
        const at = item?.at ? new Date(item.at).toLocaleTimeString('zh-CN', { hour12: false }) : '--:--:--';
        const status = item?.success ? '成功' : '失败';
        const target = item?.targetMode === 'active' ? '当前标签页' : '托管标签页';
        const detail = item?.success ? item?.summary || '执行完成' : item?.error || '执行失败';
        return `${at} · ${item?.command || 'unknown'} · ${status} · ${target}\n${detail}`;
      })
      .join('\n\n');
  }

  async function refreshBridgeStatus() {
    try {
      const response = await withTimeout(
        chrome.runtime.sendMessage({ type: 'bridgeGetStatus' }),
        4000,
        '读取 Bridge 状态超时'
      );
      if (!response?.ok) {
        throw new Error(response?.error || 'Browser Bridge 状态读取失败');
      }
      lastBridgeStatus = response.bridge || null;
      if (bridgeStatusSummaryEl) {
        bridgeStatusSummaryEl.textContent = formatBridgeStatus(response.bridge);
      }
      renderBridgeHistory(response.bridge?.history || []);
      return response.bridge;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (bridgeStatusSummaryEl) {
        bridgeStatusSummaryEl.textContent = `Browser Bridge 状态读取失败：${message}`;
      }
      lastBridgeStatus = null;
      renderBridgeHistory([]);
      throw error;
    }
  }

  function syncTranslationConfigAfterSave(payload) {
    if (!payload.apiBaseUrl) {
      return;
    }

    withTimeout(
      chrome.runtime.sendMessage({
        type: 'setTranslationConfig',
        supplier: payload.translationSupplier,
        baseUrl: payload.translationBaseUrl,
        token: payload.translationToken
      }),
      5000,
      '翻译配置同步超时'
    )
      .then((translationResponse) => {
        if (!translationResponse?.ok) {
          throw new Error(translationResponse?.error || 'Failed to update translation config');
        }
        updateTokenStatus(Boolean(payload.translationToken));
        loadTranslationConfig().catch((error) => {
          console.warn('options: failed to refresh translation config after save', error);
        });
      })
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        console.warn('options: translation config sync failed after settings save', error);
        setStatus(`Settings saved. 翻译配置同步失败：${message}`, true);
      });
  }

  async function executeBridgeCommand(command, params = {}) {
    resetBridgePreview();
    renderBridgeResult('执行中…', { title: `bridge:${command}` });

    const response = await chrome.runtime.sendMessage({
      type: 'bridgeExecute',
      command,
      params,
      targetMode: normalizeBridgeTargetMode(bridgeTargetModeInput.value)
    });

    if (!response?.ok) {
      throw new Error(response?.error || `Bridge command failed: ${command}`);
    }

    if (command === 'screenshot' && response.result?.data && bridgeScreenshotPreviewEl) {
      bridgeScreenshotPreviewEl.src = `data:${response.result.contentType || 'image/png'};base64,${response.result.data}`;
      bridgeScreenshotPreviewEl.hidden = false;
    }

    renderBridgeResult(response.result, { title: `bridge:${command}` });
    await refreshBridgeStatus().catch(() => {});
    return response.result;
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    setStatus('Saving…');
    form.querySelector('button[type="submit"]').disabled = true;

    const payload = {
      apiBaseUrl: normalizeBaseUrl(apiBaseUrlInput.value),
      enableBackendPush: Boolean(enableBackendPushInput.checked),
      localTweetLimit: Number.parseInt(localTweetLimitInput.value, 10),
      batchSize: Number.parseInt(batchSizeInput.value, 10),
      flushIntervalMs: Number.parseInt(flushIntervalInput.value, 10),
      enableBrowserBridge: Boolean(enableBrowserBridgeInput.checked),
      bridgeAdapterType: normalizeBridgeAdapterType(bridgeAdapterTypeInput.value),
      bridgeTargetMode: normalizeBridgeTargetMode(bridgeTargetModeInput.value),
      bridgeHttpEndpoint: bridgeHttpEndpointInput.value.trim(),
      bridgeSharedToken: bridgeSharedTokenInput.value.trim(),
      enableHttpRelaySync: Boolean(enableHttpRelaySyncInput.checked),
      relayHttpEndpoint: relayHttpEndpointInput.value.trim(),
      relaySharedToken: relaySharedTokenInput.value.trim(),
      translationSupplier: translationSupplierInput.value.trim(),
      translationBaseUrl: translationBaseUrlInput.value.trim(),
      translationToken: translationTokenInput.value.trim()
    };

    try {
      const derivedConfig = {
        backendUrl: buildEndpoint(payload.apiBaseUrl, '/ingest'),
        historyUrl: buildEndpoint(payload.apiBaseUrl, '/tweets'),
        deleteUrlTemplate: buildEndpoint(payload.apiBaseUrl, '/ingest/tweets/{id}')
      };

      const response = await chrome.runtime.sendMessage({
        type: 'setConfig',
        ...payload,
        ...derivedConfig
      });
      if (!response?.ok) {
        throw new Error('Unexpected response from service worker');
      }
      await chrome.storage.local.set({
        ...payload,
        ...derivedConfig
      });

      setStatus('Settings saved.');
      refreshBridgeStatus().catch((error) => {
        console.warn('options: bridge status refresh failed after save', error);
      });
      syncTranslationConfigAfterSave(payload);
    } catch (error) {
      console.error('options: failed to persist configuration', error);
      const fallbackPayload = {
        ...payload,
        backendUrl: buildEndpoint(payload.apiBaseUrl, '/ingest'),
        historyUrl: buildEndpoint(payload.apiBaseUrl, '/tweets'),
        deleteUrlTemplate: buildEndpoint(payload.apiBaseUrl, '/ingest/tweets/{id}')
      };
      await chrome.storage.local.set(fallbackPayload);
      setStatus('Service worker unavailable; settings saved locally but may require reload.', true);
    } finally {
      form.querySelector('button[type="submit"]').disabled = false;
    }
  });

  if (bridgeRefreshStatusButton) {
    bridgeRefreshStatusButton.addEventListener('click', async () => {
      try {
        await refreshBridgeStatus();
        renderBridgeResult('Bridge 状态已刷新。', { title: 'bridge:status' });
      } catch (error) {
        renderBridgeResult(error instanceof Error ? error.message : String(error), {
          title: 'bridge:status'
        });
      }
    });
  }

  if (bridgeClearHistoryButton) {
    bridgeClearHistoryButton.addEventListener('click', async () => {
      try {
        resetBridgePreview();
        const response = await chrome.runtime.sendMessage({ type: 'bridgeClearHistory' });
        if (!response?.ok) {
          throw new Error(response?.error || 'Bridge 历史清理失败');
        }
        renderBridgeResult('Bridge 历史、最近错误和最近自检已清空。', {
          title: 'bridge:clear-history'
        });
        if (bridgeStatusSummaryEl) {
          bridgeStatusSummaryEl.textContent = formatBridgeStatus(response.bridge);
        }
        lastBridgeStatus = response.bridge || null;
        renderBridgeHistory(response.bridge?.history || []);
      } catch (error) {
        renderBridgeResult(error instanceof Error ? error.message : String(error), {
          title: 'bridge:clear-history'
        });
      }
    });
  }

  if (bridgeListTabsButton) {
    bridgeListTabsButton.addEventListener('click', async () => {
      try {
        await executeBridgeCommand('tabs');
      } catch (error) {
        renderBridgeResult(error instanceof Error ? error.message : String(error), {
          title: 'bridge:tabs'
        });
      }
    });
  }

  if (bridgeFocusManagedTabButton) {
    bridgeFocusManagedTabButton.addEventListener('click', async () => {
      try {
        const response = await chrome.runtime.sendMessage({ type: 'bridgeFocusManagedTab' });
        if (!response?.ok) {
          throw new Error(response?.error || '无法聚焦托管标签页');
        }
        renderBridgeResult(response.result, { title: 'bridge:focus-managed-tab' });
        await refreshBridgeStatus().catch(() => {});
      } catch (error) {
        renderBridgeResult(error instanceof Error ? error.message : String(error), {
          title: 'bridge:focus-managed-tab'
        });
      }
    });
  }

  if (bridgeExportHistoryButton) {
    bridgeExportHistoryButton.addEventListener('click', async () => {
      try {
        const bridge = lastBridgeStatus || (await refreshBridgeStatus());
        const payload = {
          exportedAt: new Date().toISOString(),
          bridge
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], {
          type: 'application/json'
        });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `tsf-bridge-history-${Date.now()}.json`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        URL.revokeObjectURL(url);
        renderBridgeResult('Bridge 历史已导出为 JSON。', {
          title: 'bridge:export-history'
        });
      } catch (error) {
        renderBridgeResult(error instanceof Error ? error.message : String(error), {
          title: 'bridge:export-history'
        });
      }
    });
  }

  if (bridgeNavigateButton) {
    bridgeNavigateButton.addEventListener('click', async () => {
      try {
        await executeBridgeCommand('navigate', {
          url: bridgeTargetUrlInput.value.trim()
        });
      } catch (error) {
        renderBridgeResult(error instanceof Error ? error.message : String(error), {
          title: 'bridge:navigate'
        });
      }
    });
  }

  if (bridgeRunEvalButton) {
    bridgeRunEvalButton.addEventListener('click', async () => {
      try {
        await executeBridgeCommand('exec', {
          expression: bridgeEvalExpressionInput.value.trim()
        });
      } catch (error) {
        renderBridgeResult(error instanceof Error ? error.message : String(error), {
          title: 'bridge:exec'
        });
      }
    });
  }

  if (bridgeGetCookiesButton) {
    bridgeGetCookiesButton.addEventListener('click', async () => {
      try {
        await executeBridgeCommand('cookies', {
          url: bridgeCookieUrlInput.value.trim()
        });
      } catch (error) {
        renderBridgeResult(error instanceof Error ? error.message : String(error), {
          title: 'bridge:cookies'
        });
      }
    });
  }

  if (bridgeCaptureScreenshotButton) {
    bridgeCaptureScreenshotButton.addEventListener('click', async () => {
      try {
        await executeBridgeCommand('screenshot');
      } catch (error) {
        renderBridgeResult(error instanceof Error ? error.message : String(error), {
          title: 'bridge:screenshot'
        });
      }
    });
  }

  bridgeAdapterTypeInput?.addEventListener('change', syncBridgeAdapterVisibility);
  bridgeHistoryFilterInput?.addEventListener('change', () => {
    renderBridgeHistory(lastBridgeStatus?.history || []);
  });

  await loadConfig();
  await refreshBridgeStatus().catch(() => {});
})();
