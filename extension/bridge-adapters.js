export const DEFAULT_BRIDGE_ADAPTER = 'local';

/**
 * Normalize adapter types so future transports can be added without
 * changing every caller.
 */
export function normalizeBridgeAdapterType(value) {
  return value === 'http' ? 'http' : DEFAULT_BRIDGE_ADAPTER;
}

/**
 * Build a browser bridge adapter instance.
 * MVP ships only with the built-in local adapter.
 */
export function createBridgeAdapter({ type, executor, statusProvider, httpConfig }) {
  const normalizedType = normalizeBridgeAdapterType(type);

  switch (normalizedType) {
    case 'http':
      return createHttpBridgeAdapter({ statusProvider, httpConfig });
    case 'local':
    default:
      return createLocalBridgeAdapter({ executor, statusProvider });
  }
}

function createLocalBridgeAdapter({ executor, statusProvider }) {
  if (typeof executor !== 'function') {
    throw new Error('Local bridge adapter requires an executor function');
  }
  if (typeof statusProvider !== 'function') {
    throw new Error('Local bridge adapter requires a status provider function');
  }

  return {
    type: 'local',
    label: 'Built-in local adapter',
    async execute(command) {
      return executor(command);
    },
    async getStatus() {
      const status = await statusProvider();
      return {
        ...status,
        adapterType: 'local',
        adapterLabel: 'Built-in local adapter'
      };
    }
  };
}

function createHttpBridgeAdapter({ statusProvider, httpConfig }) {
  if (typeof statusProvider !== 'function') {
    throw new Error('HTTP bridge adapter requires a status provider function');
  }

  const endpoint =
    typeof httpConfig?.endpoint === 'string' && httpConfig.endpoint.trim()
      ? httpConfig.endpoint.trim().replace(/\/*$/, '')
      : '';
  const token =
    typeof httpConfig?.token === 'string' && httpConfig.token.trim() ? httpConfig.token.trim() : '';

  const request = async (path, options = {}) => {
    if (!endpoint) {
      throw new Error('HTTP adapter 未配置 endpoint');
    }

    const timeoutMs = Number.isFinite(options.timeoutMs) ? Math.max(1000, options.timeoutMs) : 8000;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timeoutId =
      controller !== null
        ? setTimeout(() => {
            controller.abort();
          }, timeoutMs)
        : null;
    const headers = {
      Accept: 'application/json',
      ...(options.headers || {})
    };

    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    try {
      const response = await fetch(`${endpoint}${path}`, {
        method: options.method || 'GET',
        headers,
        body: options.body,
        signal: controller?.signal
      });

      if (!response.ok) {
        throw new Error(`HTTP adapter request failed with status ${response.status}`);
      }

      return response.json().catch(() => null);
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error(`HTTP adapter request timed out after ${timeoutMs}ms`);
      }
      throw error;
    } finally {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
    }
  };

  return {
    type: 'http',
    label: endpoint ? `HTTP adapter · ${endpoint}` : 'HTTP adapter（未配置）',
    async execute(command) {
      const data = await request('/execute', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ command }),
        timeoutMs: 15000
      });
      return data?.result ?? data;
    },
    async getStatus() {
      const localStatus = await statusProvider();

      if (!endpoint) {
        return {
          ...localStatus,
          adapterType: 'http',
          adapterLabel: 'HTTP adapter（未配置）',
          lastError: localStatus.lastError || 'HTTP adapter 未配置 endpoint'
        };
      }

      try {
        const remoteStatus = await request('/status', { timeoutMs: 3000 });
        return {
          ...localStatus,
          ...(remoteStatus && typeof remoteStatus === 'object' ? remoteStatus : {}),
          adapterType: 'http',
          adapterLabel: `HTTP adapter · ${endpoint}`
        };
      } catch (error) {
        return {
          ...localStatus,
          adapterType: 'http',
          adapterLabel: `HTTP adapter · ${endpoint}`,
          lastError: error instanceof Error ? error.message : String(error)
        };
      }
    }
  };
}
