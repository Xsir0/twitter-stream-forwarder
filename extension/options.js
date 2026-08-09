(async function () {
  const form = document.getElementById('config-form');
  const apiBaseUrlInput = document.getElementById('apiBaseUrl');
  const enableBackendPushInput = document.getElementById('enableBackendPush');
  const localTweetLimitInput = document.getElementById('localTweetLimit');
  const batchSizeInput = document.getElementById('batchSize');
  const flushIntervalInput = document.getElementById('flushIntervalMs');
  const translationSupplierInput = document.getElementById('translationSupplier');
  const translationBaseUrlInput = document.getElementById('translationBaseUrl');
  const translationTokenInput = document.getElementById('translationToken');
  const tokenStatusEl = document.getElementById('tokenStatus');
  const statusEl = document.getElementById('status');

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

  function updateTokenStatus(present) {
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
        setStatus(`设置已保存，但翻译配置同步失败：${message}`, true);
      });
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    setStatus('正在保存…');
    form.querySelector('button[type="submit"]').disabled = true;

    const payload = {
      apiBaseUrl: normalizeBaseUrl(apiBaseUrlInput.value),
      enableBackendPush: Boolean(enableBackendPushInput.checked),
      localTweetLimit: Number.parseInt(localTweetLimitInput.value, 10),
      batchSize: Number.parseInt(batchSizeInput.value, 10),
      flushIntervalMs: Number.parseInt(flushIntervalInput.value, 10),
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

      setStatus('设置已保存。');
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
      setStatus('后台暂不可用；设置已保存在本地，重新加载扩展后生效。', true);
    } finally {
      form.querySelector('button[type="submit"]').disabled = false;
    }
  });

  await loadConfig();
})();
