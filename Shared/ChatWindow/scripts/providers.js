    'use strict';

    // Short-deadline helper for model discovery and metadata only. Never use it for chat generation.
    // Callers must use the returned cleanup function after consuming the response body.
    async function fetchWithTimeout(url, options = {}, timeoutMs = DISCOVERY_TIMEOUT_MS) {
      const controller = new AbortController();
      const startedAt = Date.now();
      let connectionTimer = null;
      let bodyTimer = null;
      const connectionTimeoutMs = Math.min(15000, Math.max(1, timeoutMs));
      connectionTimer = setTimeout(() => controller.abort(new DOMException('Connection timed out before response headers arrived.', 'TimeoutError')), connectionTimeoutMs);
      try {
        const response = await fetch(url, { ...options, signal: controller.signal });
        clearTimeout(connectionTimer);
        const remainingDeadlineMs = Math.max(1, timeoutMs - (Date.now() - startedAt));
        bodyTimer = setTimeout(() => controller.abort(new DOMException('Response body exceeded the request deadline.', 'TimeoutError')), remainingDeadlineMs);
        // The deadline covers the complete metadata response, including its body.
        const cleanup = () => { clearTimeout(connectionTimer); clearTimeout(bodyTimer); };
        Object.defineProperty(response, '__localLlmCleanup', { value: cleanup, configurable: true });
        return response;
      } catch (error) {
        clearTimeout(connectionTimer);
        clearTimeout(bodyTimer);
        throw error;
      }
    }
    async function readResponseText(response, maxBytes = 8 * 1024 * 1024) {
      try { return await readBoundedResponseText(response, maxBytes); }
      finally { response?.__localLlmCleanup?.(); }
    }
    async function getJson(url, timeoutMs = DISCOVERY_TIMEOUT_MS, connection = activeModelConnection) {
      // Model discovery has its own short deadline; chat generation has no deadline.
      const response = await fetchWithTimeout(url, { headers: { 'Accept': 'application/json', ...modelAuthorizationHeaders(connection) } }, timeoutMs);
      const text = await readResponseText(response);
      if (!response.ok) throw new Error(`HTTP ${response.status}${text ? `: ${text.slice(0, 350)}` : ''}`);
      try { return JSON.parse(text); } catch (_) { throw new Error('The endpoint returned invalid JSON.'); }
    }
    function setConnectionOptions(config, names) {
      const group = document.createElement('optgroup');
      let host = config.baseUrl; try { host = new URL(normalizeBase(config.baseUrl)).host; } catch (_) {}
      group.label = `${config.name} · ${config.type === 'ollama' ? 'Ollama' : 'OpenAI-compatible'} · ${host}`;
      const unique = [...new Set((names || []).map(v => String(v || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
      if (!unique.length) {
        const opt = document.createElement('option'); opt.value = ''; opt.textContent = 'No models found'; opt.disabled = true; group.appendChild(opt);
      }
      for (const name of unique) {
        const opt = document.createElement('option'); opt.value = `${config.id}::${name}`; opt.textContent = name;
        opt.dataset.provider = config.type; opt.dataset.model = name; opt.dataset.serverId = config.id;
        group.appendChild(opt);
      }
      modelSelect.appendChild(group);
    }
    function loadModelConnections() {
      try {
        const saved = JSON.parse(localStorage.getItem(MODEL_CONNECTIONS_KEY) || 'null');
        if (Array.isArray(saved) && saved.length) {
          const configs = saved
            .filter(row => row && row.id && ['ollama','lmstudio'].includes(row.type) && typeof row.baseUrl === 'string' && /^https?:\/\//i.test(row.baseUrl))
            .map(row => {
              const config = { ...row, apiKey: String(row.apiKey || ''), authHeader: String(row.authHeader || 'Authorization'), builtIn: String(row.id).startsWith('default-'), lmStudioMetadataApi: row.lmStudioMetadataApi === true || String(row.id) === 'default-lmstudio' };
              // PowerToys Run inline endpoints are intentionally isolated from full-chat
              // connections. A chat launched from an inline result keeps its own saved URLs.
              return config;
            });
          // Preserve the two built-in providers even if an older/corrupt settings record
          // omitted one; custom connections remain alongside them.
          if (!configs.some(config => config.id === 'default-ollama')) configs.push({ id: 'default-ollama', name: 'Ollama', type: 'ollama', baseUrl: 'http://localhost:11434', enabled: true, builtIn: true });
          if (!configs.some(config => config.id === 'default-lmstudio')) configs.push({ id: 'default-lmstudio', name: 'LM Studio', type: 'lmstudio', baseUrl: 'http://localhost:1234/v1', enabled: true, builtIn: true, lmStudioMetadataApi: true });
          return configs;
        }
      } catch (_) {}
      return [
        { id: 'default-ollama', name: 'Ollama', type: 'ollama', baseUrl: 'http://localhost:11434', enabled: true, builtIn: true },
        { id: 'default-lmstudio', name: 'LM Studio', type: 'lmstudio', baseUrl: 'http://localhost:1234/v1', enabled: true, builtIn: true, lmStudioMetadataApi: true }
      ];
    }
    function saveModelConnections() {
      try { localStorage.setItem(MODEL_CONNECTIONS_KEY, JSON.stringify(modelConnections.map(({ id, name, type, baseUrl, enabled, apiKey, authHeader, lmStudioMetadataApi }) => ({ id, name, type, baseUrl, enabled, apiKey: apiKey || '', authHeader: authHeader || 'Authorization', lmStudioMetadataApi: type === 'lmstudio' && lmStudioMetadataApi === true })))); }
      catch (_) { showToast('Could not save model server connections in this WebView profile.'); }
    }
    function renderModelConnections() {
      modelConnectionList.replaceChildren();
      if (!modelConnections.length) { const note = document.createElement('p'); note.className = 'setting-note'; note.textContent = 'No model connections configured.'; modelConnectionList.appendChild(note); return; }
      for (const config of modelConnections) {
        const row = document.createElement('div'); row.className = 'capability-row';
        const title = document.createElement('strong'); title.textContent = config.name;
        const detail = document.createElement('span');
        const discovery = modelConnectionResults.get(config.id);
        detail.textContent = `${config.type === 'ollama' ? 'Ollama' : 'OpenAI-compatible'} · ${config.baseUrl}${config.enabled === false ? ' · Disabled' : discovery ? (discovery.ok ? ` · Connected · ${discovery.models.length} model(s)` : ` · Unavailable: ${discovery.error}`) : ' · Not checked yet'}`;
        const keyStatus = document.createElement('span'); keyStatus.textContent = config.apiKey ? `API key saved · ${config.authHeader || 'Authorization'}` : 'No API key';
        const actions = document.createElement('div'); actions.className = 'capability-actions';
        const edit = document.createElement('button'); edit.type = 'button'; edit.className = 'setting-reset'; edit.textContent = 'Edit'; edit.addEventListener('click', () => { editingModelConnectionId = config.id; modelConnectionName.value = config.name; modelConnectionType.value = config.type; modelConnectionUrl.value = config.baseUrl; modelConnectionApiKey.value = ''; modelConnectionApiKey.placeholder = config.apiKey ? 'Saved key retained if left blank' : 'Optional'; modelConnectionAuthHeader.value = config.authHeader || 'Authorization'; modelConnectionLmStudioMetadata.checked = config.lmStudioMetadataApi === true; modelConnectionLmStudioMetadataField.hidden = config.type !== 'lmstudio' || !!config.builtIn; $('#addModelConnection').textContent = 'Save changes'; cancelEditModelConnection.hidden = false; modelConnectionName.focus(); });
        const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'setting-reset'; toggle.textContent = config.enabled === false ? 'Enable' : 'Disable'; toggle.addEventListener('click', () => { config.enabled = config.enabled === false; saveModelConnections(); renderModelConnections(); void refreshModels(false); });
        const clearKey = document.createElement('button'); clearKey.type = 'button'; clearKey.className = 'setting-reset'; clearKey.textContent = 'Clear API key'; clearKey.disabled = !config.apiKey; clearKey.addEventListener('click', () => { config.apiKey = ''; saveModelConnections(); renderModelConnections(); void refreshModels(false); showToast(`API key cleared for ${config.name}.`); });
        const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'setting-reset'; remove.textContent = 'Remove'; remove.disabled = !!config.builtIn; remove.title = config.builtIn ? 'Built-in connections cannot be removed; disable them instead.' : 'Remove connection'; remove.addEventListener('click', () => { modelConnections = modelConnections.filter(item => item.id !== config.id); saveModelConnections(); renderModelConnections(); void refreshModels(false); });
        actions.append(edit, toggle, clearKey, remove); row.append(title, detail, keyStatus, actions); modelConnectionList.appendChild(row);
      }
    }
    function applyConnectionForSelection(selection) {
      if (!selection?.connection) return;
      activeModelConnection = selection.connection ? { ...selection.connection } : null;
      if (selection.provider === 'ollama') BOOT.ollamaBaseUrl = selection.connection.baseUrl;
      else { BOOT.lmStudioBaseUrl = selection.connection.baseUrl; if (!selection.connection.builtIn) settingLmStudioApiMode.value = 'openai'; }
    }
    function currentModelKey() { return modelSelect.selectedOptions[0]?.value || ''; }
    function selectedProviderLabel(provider) { return provider === 'lmstudio' ? 'OpenAI-compatible' : 'Ollama'; }
    function capabilityLabels(raw) {
      const labels = { completion: 'Text', generate: 'Text', vision: 'Vision', tools: 'Tools', trained_for_tool_use: 'Tools', thinking: 'Thinking', reasoning: 'Thinking', embedding: 'Embeddings', embeddings: 'Embeddings', audio: 'Audio', video: 'Video' };
      if (Array.isArray(raw)) return [...new Set(raw.map(value => String(value || '').trim()).filter(Boolean).map(value => labels[value.toLowerCase()] || value.charAt(0).toUpperCase() + value.slice(1)))];
      if (!raw || typeof raw !== 'object') return [];
      const result = [];
      for (const [key, value] of Object.entries(raw)) {
        const enabled = value === true || (key === 'reasoning' && value && typeof value === 'object');
        if (enabled && labels[key.toLowerCase()]) result.push(labels[key.toLowerCase()]);
      }
      return [...new Set(result)];
    }
    function updateModelInfoMarkup(selection, details, capabilitySource, note) {
      modelInfoTitle.textContent = selection?.model || 'No model selected';
      const providerName = selection ? `${selection.serverName || selectedProviderLabel(selection.provider)} · ${selectedProviderLabel(selection.provider)}` : 'No provider selected';
      const available = selection ? providerAvailability[selection.provider] : null;
      const connection = available === true ? 'Connected' : available === false ? 'Unavailable' : 'Checking connection';
      modelInfoProvider.textContent = selection ? `${providerName} · ${connection}` : 'Choose a model to see its connection and reported capabilities.';
      modelCapabilities.replaceChildren();
      const capabilities = capabilityLabels(capabilitySource);
      if (capabilities.length) {
        for (const label of capabilities) { const badge = document.createElement('span'); badge.className = 'capability-badge'; badge.textContent = label; modelCapabilities.appendChild(badge); }
      } else {
        const empty = document.createElement('span'); empty.className = 'capability-empty';
        empty.textContent = selection?.provider === 'lmstudio'
          ? 'This OpenAI-compatible model list did not report capabilities. Vision, tools, and reasoning support depend on the loaded model and template.'
          : 'The endpoint did not report capabilities for this model.';
        modelCapabilities.appendChild(empty);
      }
      const metadata = [];
      const size = details?.details?.parameter_size || details?.parameter_size || details?.params_string;
      const quantization = details?.details?.quantization_level || details?.quantization_level || details?.quantization?.name;
      const family = details?.details?.family || details?.details?.families?.join?.(', ') || details?.architecture;
      if (size) metadata.push(String(size));
      if (quantization) metadata.push(String(quantization));
      if (family) metadata.push(String(family));
      modelInfoNote.textContent = [metadata.join(' · '), note].filter(Boolean).join(' — ') || 'Capability metadata is not always available; reported capabilities may be incomplete.';
    }
    function positiveContextLength(value) {
      const number = Number(value);
      return Number.isSafeInteger(number) && number >= 256 && number <= 16777216 ? number : null;
    }
    function modelNameMatches(candidate, selected) {
      const normalize = value => String(value || '').trim().toLowerCase().replace(/:latest$/, '');
      return !!candidate && (normalize(candidate) === normalize(selected));
    }
    function contextLengthFromOllamaShow(details) {
      const info = details?.model_info;
      if (!info || typeof info !== 'object') return null;
      const entry = Object.entries(info).find(([key]) => /(?:^|\.)context_length$/i.test(key));
      return entry ? positiveContextLength(entry[1]) : null;
    }
    function lmStudioRestRoot(connection) {
      const parsed = new URL(normalizeBase(connection?.baseUrl || BOOT.lmStudioBaseUrl || 'http://localhost:1234/v1'));
      parsed.pathname = parsed.pathname.replace(/\/v1\/?$/i, '').replace(/\/$/, '');
      parsed.search = ''; parsed.hash = '';
      return parsed.toString().replace(/\/$/, '');
    }
    async function readOllamaContextMetadata(model, details) {
      const cacheKey = `ollama::${normalizeBase(BOOT.ollamaBaseUrl)}::${model}`;
      let activeContextLength = null;
      let modelMaxContextLength = contextLengthFromOllamaShow(details);
      try {
        const running = await getJson(`${normalizeBase(BOOT.ollamaBaseUrl)}/api/ps`, Math.min(DISCOVERY_TIMEOUT_MS, 5000));
        const active = (Array.isArray(running.models) ? running.models : []).find(item =>
          modelNameMatches(item?.name || item?.model, model));
        activeContextLength = positiveContextLength(active?.context_length);
      } catch (_) { /* /api/ps may be unavailable on older servers; retain model metadata. */ }
      if (modelMaxContextLength === null && !details) {
        try {
          const response = await fetchWithTimeout(`${normalizeBase(BOOT.ollamaBaseUrl)}/api/show`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', ...modelAuthorizationHeaders() },
            body: JSON.stringify({ model, verbose: false })
          }, Math.min(DISCOVERY_TIMEOUT_MS, 5000));
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          details = JSON.parse(await readResponseText(response));
          modelInfoCache.set(cacheKey, details);
          modelMaxContextLength = contextLengthFromOllamaShow(details);
        } catch (_) { /* Context metadata is optional; the chat itself remains available. */ }
      }
      const result = { provider: 'ollama', model, activeContextLength, modelMaxContextLength };
      return { details, context: result };
    }
    async function readLmStudioContextMetadata(model, connection) {
      const cacheKey = `lmstudio::${normalizeBase(connection?.baseUrl || BOOT.lmStudioBaseUrl || 'http://localhost:1234/v1')}::${model}`;
      let payload = null;
      try {
        payload = await getJson(`${lmStudioRestRoot(connection)}/api/v1/models`, Math.min(DISCOVERY_TIMEOUT_MS, 5000));
      } catch (_) {
        // Compatibility fallback for older LM Studio installations.
        try { payload = await getJson(`${lmStudioRestRoot(connection)}/api/v0/models`, Math.min(DISCOVERY_TIMEOUT_MS, 5000)); }
        catch (_) { payload = null; }
      }
      const list = Array.isArray(payload?.models) ? payload.models : Array.isArray(payload?.data) ? payload.data : [];
      const item = list.find(entry => [entry?.key, entry?.id, entry?.display_name, entry?.name, entry?.path].some(name => modelNameMatches(name, model))) || null;
      const loaded = Array.isArray(item?.loaded_instances) ? item.loaded_instances : [];
      const activeContextLength = positiveContextLength(loaded.find(instance => positiveContextLength(instance?.config?.context_length))?.config?.context_length);
      const modelMaxContextLength = positiveContextLength(item?.max_context_length);
      if (item) modelMetadata.lmstudio[model] = { ...(modelMetadata.lmstudio[model] || {}), ...item };
      const result = { provider: 'lmstudio', model, activeContextLength, modelMaxContextLength };
      return { details: item || modelMetadata.lmstudio[model] || null, context: result };
    }
    async function updateSelectedModelInfo() {
      const requestId = ++modelInfoRequestId;
      const selection = selectedModel();
      applyConnectionForSelection(selection);
      updateContextSettingForProvider(selection?.provider);
      if (!selection) {
        selectedModelDot.className = 'status-dot'; selectedModelHealthText.textContent = 'No model';
        updateModelInfoMarkup(null, null, null, 'Refresh model lists and choose a model.');
        updateNemotronConversationalModeControl(null);
        updateContextManagerUI();
        return;
      }
      const available = providerAvailability[selection.provider];
      selectedModelDot.className = `status-dot${available === true ? ' good' : available === false ? ' bad' : ''}`;
      selectedModelHealthText.textContent = available === true ? 'Ready' : available === false ? 'Offline' : 'Checking…';
      const key = `${selection.provider}::${normalizeBase(selection.connection?.baseUrl || (selection.provider === 'ollama' ? BOOT.ollamaBaseUrl : BOOT.lmStudioBaseUrl))}::${selection.model}`;
      let details = modelInfoCache.get(key) || null;
      let context = null;
      if (available !== false) {
        if (selection.provider === 'ollama') {
          if (!details) {
            try {
              const response = await fetchWithTimeout(`${normalizeBase(BOOT.ollamaBaseUrl)}/api/show`, {
                method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', ...modelAuthorizationHeaders(selection.connection) },
                body: JSON.stringify({ model: selection.model, verbose: false })
              }, Math.min(DISCOVERY_TIMEOUT_MS, 5000));
              if (!response.ok) throw new Error(`HTTP ${response.status}`);
              details = JSON.parse(await readResponseText(response)); modelInfoCache.set(key, details);
            } catch (_) { details = null; }
          }
          const result = await readOllamaContextMetadata(selection.model, details);
          details = result.details || details; context = result.context;
        } else if (selection.connection?.lmStudioMetadataApi === true || selection.connection?.builtIn === true && selection.connection?.id === 'default-lmstudio') {
          const result = await readLmStudioContextMetadata(selection.model, selection.connection);
          details = result.details || details; context = result.context;
        } else {
          details = details || null;
          context = { provider: 'lmstudio', model: selection.model, activeContextLength: null, modelMaxContextLength: null };
        }
      }
      if (requestId !== modelInfoRequestId) return;
      selectedContextMetadata = context;
      const caps = details?.capabilities || details?.modalities || details?.metadata?.capabilities || null;
      const note = selection.provider === 'lmstudio'
        ? (selection.connection?.lmStudioMetadataApi === true || selection.connection?.builtIn === true && selection.connection?.id === 'default-lmstudio'
          ? (context?.activeContextLength || context?.modelMaxContextLength ? 'Context metadata reported by LM Studio’s native model-management API.' : 'LM Studio native metadata API is enabled but did not report context metadata.')
          : 'This OpenAI-compatible connection does not have LM Studio native metadata enabled.')
        : (details?.details?.parameter_size || details?.details?.quantization_level
          ? 'Model metadata reported by Ollama.' : 'Ollama context metadata may be unavailable on older server versions.');
      updateModelInfoMarkup(selection, details, caps, note);
      updateNemotronConversationalModeControl(selection);
      updateContextManagerUI();
    }
    let modelRefreshPromise = null;
    let modelRefreshQueued = false;
    let modelRefreshQueuedAnnounce = false;
    function refreshModels(announce = true) {
      if (modelRefreshPromise) {
        modelRefreshQueued = true;
        modelRefreshQueuedAnnounce = modelRefreshQueuedAnnounce || announce;
        return modelRefreshPromise;
      }
      modelRefreshPromise = (async () => {
        let announceCurrent = announce;
        do {
          modelRefreshQueued = false;
          modelRefreshQueuedAnnounce = false;
          await refreshModelsInternal(announceCurrent);
          announceCurrent = modelRefreshQueuedAnnounce;
        } while (modelRefreshQueued);
      })().finally(() => {
        modelRefreshPromise = null;
        // A refresh can be requested during the final promise-settlement microtask.
        if (modelRefreshQueued) void refreshModels(modelRefreshQueuedAnnounce);
      });
      return modelRefreshPromise;
    }
    async function refreshModelsInternal(announce = true) {
      const prior = currentModelKey() || preferredModelKey;
      modelInfoCache.clear();
      refreshButton.disabled = true;
      modelSelect.replaceChildren();
      setStatus('Discovering configured model servers…');
      modelConnectionResults = new Map();
      const enabled = modelConnections.filter(config => config.enabled !== false).map(config => ({ ...config }));
      const results = [];
      for (const config of enabled) {
        try {
          const models = await PROVIDERS[config.type].discoverModels(config);
          modelConnectionResults.set(config.id, { ok: true, models });
          results.push({ config, models, ok: true });
        } catch (error) {
          const rawError = error?.message || String(error);
          const errorMessage = /failed to fetch|networkerror/i.test(rawError)
            ? `${rawError}. Check that the server is running and allows browser requests from https://localhost (CORS).`
            : rawError;
          modelConnectionResults.set(config.id, { ok: false, error: errorMessage, models: [] });
          results.push({ config, models: [], ok: false, error: errorMessage });
        }
      }
      for (const result of results) setConnectionOptions(result.config, result.models);
      renderModelConnections();
      const allOptions = [...modelSelect.querySelectorAll('option')].filter(option => !option.disabled && option.dataset.model);
      const matchedPrior = allOptions.find(option => option.value === prior);
      const initialProvider = BOOT.initialProvider === 'lmstudio' ? 'lmstudio' : 'ollama';
      const initialConnectionId = String(BOOT.initialConnectionId || (initialProvider === 'lmstudio' ? 'default-lmstudio' : 'default-ollama'));
      const seeded = allOptions.find(option => option.dataset.serverId === initialConnectionId
        && option.dataset.provider === initialProvider && option.dataset.model === BOOT.initialModel)
        || allOptions.find(option => option.dataset.provider === initialProvider && option.dataset.model === BOOT.initialModel);
      const hasBootstrapModel = !!BOOT.initialModel && !!BOOT.initialProvider;
      if (hasBootstrapModel && seeded) modelSelect.value = seeded.value;
      else if (matchedPrior) modelSelect.value = prior;
      else if (allOptions.length) modelSelect.value = allOptions[0].value;
      if (!allOptions.length) { const option = document.createElement('option'); option.value = ''; option.textContent = enabled.length ? 'No models found on configured servers' : 'Add or enable a model server'; modelSelect.appendChild(option); }
      populateBranchComparisonModelOptions(currentModelKey());
      modelLists.ollama = results.filter(result => result.config.type === 'ollama').flatMap(result => result.models);
      modelLists.lmstudio = results.filter(result => result.config.type === 'lmstudio').flatMap(result => result.models);
      providerAvailability = {
        ollama: results.some(result => result.config.type === 'ollama' && result.ok),
        lmstudio: results.some(result => result.config.type === 'lmstudio' && result.ok)
      };
      preferredModelKey = currentModelKey();
      savePreferences();
      void updateSelectedModelInfo();
      refreshButton.disabled = false;
      const okCount = results.filter(result => result.ok).length;
      if (okCount === results.length && okCount) setStatus(`${okCount} model server(s) connected`, 'good');
      else if (okCount) setStatus(`${okCount}/${results.length} model server(s) connected`, 'good');
      else setStatus('No configured model servers are available', 'bad');
      if (announce) showToast('Model server discovery completed.');
    }
    function modelSelectionFromOption(option) {
      if (!option || option.disabled || !option.dataset.model) return null;
      const connection = modelConnections.find(item => item.id === option.dataset.serverId) || null;
      return { provider: option.dataset.provider, model: option.dataset.model, connectionId: option.dataset.serverId || null, connection, serverName: connection?.name || selectedProviderLabel(option.dataset.provider) };
    }
    function selectedModel() {
      return modelSelectionFromOption(modelSelect.selectedOptions[0]);
    }
    function populateBranchComparisonModelOptions(defaultValue = currentModelKey()) {
      if (!conversationBranchCompareModel) return;
      const previous = conversationBranchCompareModel.value;
      conversationBranchCompareModel.replaceChildren();
      let optionCount = 0;
      for (const sourceGroup of modelSelect.children) {
        if (sourceGroup.tagName === 'OPTGROUP') {
          const group = document.createElement('optgroup');
          group.label = sourceGroup.label;
          for (const sourceOption of sourceGroup.querySelectorAll('option[data-model]')) {
            if (sourceOption.disabled) continue;
            group.appendChild(sourceOption.cloneNode(true));
            optionCount++;
          }
          if (group.children.length) conversationBranchCompareModel.appendChild(group);
        } else if (sourceGroup.matches?.('option[data-model]') && !sourceGroup.disabled) {
          conversationBranchCompareModel.appendChild(sourceGroup.cloneNode(true));
          optionCount++;
        }
      }
      if (!optionCount) {
        const empty = document.createElement('option');
        empty.value = ''; empty.disabled = true; empty.textContent = 'No available models';
        conversationBranchCompareModel.appendChild(empty);
      } else {
        const available = [...conversationBranchCompareModel.options].filter(option => !option.disabled && option.dataset.model);
        const preferred = available.find(option => option.value === defaultValue);
        const retained = available.find(option => option.value === previous);
        conversationBranchCompareModel.value = (retained || preferred || available[0]).value;
      }
      updateBranchComparisonAiAvailability();
    }
    function snapshotModelSelection(selection = selectedModel()) {
      if (!selection) return null;
      return Object.freeze({
        ...selection,
        connection: selection.connection ? Object.freeze({ ...selection.connection }) : null,
        lmStudioApiMode: settingLmStudioApiMode.value
      });
    }
    async function readResponseError(response) {
      const text = await readResponseText(response);
      if (!text) return `HTTP ${response.status} ${response.statusText}`;
      try { const obj = JSON.parse(text); return obj.error?.message || obj.error || obj.message || text.slice(0, 800); }
      catch (_) { return text.slice(0, 800); }
    }
    function createThinkTagRouter(onContent, onThinking) {
      let buffer = '';
      let inThinking = false;
      let answer = '';
      const openTag = '<think>';
      const closeTag = '</think>';
      const emit = (text) => {
        if (!text) return;
        if (inThinking) onThinking(text);
        else { answer += text; onContent(text); }
      };
      const partialSuffixLength = (text, tag) => {
        const lower = text.toLowerCase();
        for (let size = Math.min(tag.length - 1, lower.length); size > 0; size--) {
          if (lower.endsWith(tag.slice(0, size))) return size;
        }
        return 0;
      };
      const process = (final = false) => {
        while (buffer.length) {
          const lower = buffer.toLowerCase();
          const tag = inThinking ? closeTag : openTag;
          const index = lower.indexOf(tag);
          if (index >= 0) {
            const segment = buffer.slice(0, index);
            emit(inThinking ? segment : segment.replace(/[ \\t]+$/, ''));
            buffer = buffer.slice(index + tag.length);
            inThinking = !inThinking;
            continue;
          }
          if (final) {
            emit(buffer);
            buffer = '';
            break;
          }
          let hold = partialSuffixLength(buffer, tag);
          if (!inThinking && hold > 0) {
            const prefix = buffer.slice(0, buffer.length - hold);
            const trailingSpace = prefix.match(/[ \t]+$/);
            if (trailingSpace) hold += trailingSpace[0].length;
          }
          const safeLength = buffer.length - hold;
          if (safeLength > 0) {
            emit(buffer.slice(0, safeLength));
            buffer = buffer.slice(safeLength);
          }
          break;
        }
      };
      return {
        push(text) { buffer += String(text || ''); process(false); },
        finish() { process(true); },
        get answer() { return answer; }
      };
    }
    function buildOllamaGenerationOptions(settings = {}) {
      const options = {};
      if (settings.temperature !== null && settings.temperature !== undefined) options.temperature = settings.temperature;
      if (settings.top_p !== null && settings.top_p !== undefined) options.top_p = settings.top_p;
      if (settings.max_tokens !== null && settings.max_tokens !== undefined) options.num_predict = settings.max_tokens;
      if (settings.context_length !== null && settings.context_length !== undefined) options.num_ctx = settings.context_length;
      if (settings.seed !== null && settings.seed !== undefined) options.seed = settings.seed;
      return options;
    }
    function buildOpenAIGenerationParameters(settings = {}) {
      return {
        ...(settings.temperature !== null && settings.temperature !== undefined ? { temperature: settings.temperature } : {}),
        ...(settings.top_p !== null && settings.top_p !== undefined ? { top_p: settings.top_p } : {}),
        ...(settings.max_tokens !== null && settings.max_tokens !== undefined ? { max_tokens: settings.max_tokens } : {}),
        ...(settings.seed !== null && settings.seed !== undefined ? { seed: settings.seed } : {})
      };
    }
    async function streamOllama(model, conversationMessages, controller, onToken, onThinking, onMetrics, settings, thinkEnabled, connection = activeModelConnection) {
      const base = normalizeBase(connection?.baseUrl || BOOT.ollamaBaseUrl);
      const options = buildOllamaGenerationOptions(settings);
      const payload = { model, messages: conversationMessages, stream: true, think: !!thinkEnabled, keep_alive: Number(settings.keepAliveSeconds ?? BOOT.keepAliveSeconds ?? 300), ...(Object.keys(options).length ? { options } : {}) };
      const response = await fetch(`${base}/api/chat`, {
        method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/x-ndjson, application/json', ...modelAuthorizationHeaders(connection) },
        body: JSON.stringify(payload)
      });
      if (!response.ok) throw new Error(`Ollama /api/chat: ${await readResponseError(response)}`);
      if (!response.body) throw new Error('Ollama returned no response stream.');
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = '';
      const router = createThinkTagRouter(onToken, onThinking);
      let malformedRecords = 0; let validRecords = 0; let streamEnded = false;
      const consumeChunk = chunk => {
        if (chunk.error) throw new Error(typeof chunk.error === 'string' ? chunk.error : JSON.stringify(chunk.error));
        const thought = chunk.message?.thinking;
        if (typeof thought === 'string' && thought) onThinking(thought);
        const text = chunk.message?.content;
        if (typeof text === 'string' && text) router.push(text);
        if (chunk.done === true && Number.isFinite(Number(chunk.eval_count))) {
          const tokenCount = Number(chunk.eval_count);
          const evalDurationNs = Number(chunk.eval_duration);
          onMetrics({ tokenCount, tokensPerSecond: Number.isFinite(evalDurationNs) && evalDurationNs > 0 ? tokenCount / (evalDurationNs / 1e9) : null, approximateRate: false });
        }
        return chunk.done === true;
      };
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) { streamEnded = true; break; }
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/); buffer = lines.pop() || '';
          for (const line of lines) {
            if (!line.trim()) continue;
            let chunk;
            try { chunk = JSON.parse(line); }
            catch (_) {
              malformedRecords++;
              if (malformedRecords >= 3) throw new Error(`Ollama stream contained ${malformedRecords} malformed complete records. The server may be returning an incompatible or truncated NDJSON stream.`);
              continue;
            }
            validRecords++;
            if (consumeChunk(chunk)) {
              if (malformedRecords) onMetrics({ diagnostic: `Ignored ${malformedRecords} malformed Ollama stream record(s).` });
              router.finish(); return router.answer;
            }
          }
        }
        buffer += decoder.decode();
        if (buffer.trim()) {
          try { const chunk = JSON.parse(buffer); validRecords++; consumeChunk(chunk); }
          catch (error) { throw new Error(`Ollama stream ended with an invalid final record: ${error?.message || String(error)}`); }
        }
        if (!validRecords) throw new Error('Ollama closed the stream without sending any valid response records.');
        if (malformedRecords) onMetrics({ diagnostic: `Ignored ${malformedRecords} malformed Ollama stream record(s).` });
        router.finish();
        return router.answer;
      } finally {
        if (!streamEnded) { try { await reader.cancel(); } catch (_) { /* Abort or parser failure already closed the stream. */ } }
        try { reader.releaseLock(); } catch (_) { /* Stream already closed. */ }
      }
    }
    function extractOpenAIContent(delta) {
      if (typeof delta === 'string') return delta;
      if (Array.isArray(delta)) return delta.map(p => typeof p === 'string' ? p : (p?.text || '')).join('');
      return '';
    }
    async function streamLmStudio(model, conversationMessages, controller, onToken, onThinking, onMetrics, settings, thinkingEnabled, connection = activeModelConnection) {
      const base = normalizeBase(connection?.baseUrl || BOOT.lmStudioBaseUrl || 'http://localhost:1234/v1');
      // `think` is an Ollama-native field and is ignored by LM Studio's OpenAI-compatible API.
      // Use the OpenAI-compatible reasoning control, plus the common chat-template override
      // used by templates that expose an `enable_thinking` Jinja variable.
      const compatibilityKey = `${base}::${model}`;
      const unsupportedForModel = lmStudioUnsupportedParams.get(compatibilityKey) || new Set();
      const payload = {
        model,
        messages: conversationMessages,
        stream: true,
        stream_options: { include_usage: true },
        reasoning_effort: thinkingEnabled ? 'high' : 'none',
        chat_template_kwargs: {
          enable_thinking: thinkingEnabled,
          ...(isNemotron35BoltE4BModel(model) ? { conversational_mode: settings.conversational_mode === true } : {})
        },
        ...buildOpenAIGenerationParameters(settings)
      };
      for (const key of unsupportedForModel) delete payload[key];
      const makeRequest = () => fetch(`${base}/chat/completions`, {
        method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', 'Accept': 'text/event-stream, application/json', ...modelAuthorizationHeaders(connection) },
        body: JSON.stringify(payload)
      });
      let response = await makeRequest();
      const fallbackNotes = [];
      const unsupportedParameterPattern = name => new RegExp(`(?:unknown|unsupported|unrecognized|unexpected|not supported|does not support)[^\\n]{0,120}(?:${name})|(?:${name})[^\\n]{0,120}(?:unknown|unsupported|unrecognized|unexpected|not supported|does not support)`, 'i');
      const optionalFallbacks = [
        { key: 'stream_options', pattern: unsupportedParameterPattern('stream_options|include_usage') },
        { key: 'reasoning_effort', pattern: unsupportedParameterPattern('reasoning_effort') },
        { key: 'chat_template_kwargs', pattern: unsupportedParameterPattern('chat_template_kwargs|enable_thinking|conversational_mode') },
        { key: 'top_p', pattern: unsupportedParameterPattern('top_p') },
        { key: 'seed', pattern: unsupportedParameterPattern('seed') },
        { key: 'max_tokens', pattern: unsupportedParameterPattern('max_tokens') }
      ];
      // Retry only explicit request-validation failures naming an optional field.
      // Never retry a generic 5xx, model error, or connection failure.
      for (let attempt = 0; !response.ok && attempt < optionalFallbacks.length; attempt++) {
        if (![400, 422].includes(response.status)) break;
        const errorPreview = await response.clone().text().catch(() => '');
        const rejected = optionalFallbacks.find(item => Object.prototype.hasOwnProperty.call(payload, item.key) && !unsupportedForModel.has(item.key) && item.pattern.test(errorPreview));
        if (!rejected) break;
        fallbackNotes.push(`${rejected.key} was rejected by the server`);
        unsupportedForModel.add(rejected.key);
        lmStudioUnsupportedParams.set(compatibilityKey, unsupportedForModel);
        try { await response.body?.cancel(); } catch (_) { /* Validation response already consumed. */ }
        delete payload[rejected.key];
        response = await makeRequest();
      }
      if (!response.ok) {
        const detail = await readResponseError(response);
        throw new Error(`LM Studio /v1/chat/completions: ${detail}${fallbackNotes.length ? ` (Compatibility fallback attempted: ${fallbackNotes.join(', ')}.)` : ''}`);
      }
      if (fallbackNotes.length) {
        const templateRejected = fallbackNotes.some(note => note.startsWith('chat_template_kwargs'));
        onMetrics({ diagnostic: `LM Studio compatibility fallback: ${fallbackNotes.join(', ')}. ${templateRejected ? 'Chat-template controls were omitted, so Nemotron Conversational Mode and template-controlled thinking were not applied for this request.' : 'The rejected optional generation fields were omitted for this request.'}` });
      } else if (unsupportedForModel.size) {
        onMetrics({ diagnostic: `LM Studio compatibility mode is omitting previously rejected optional fields: ${[...unsupportedForModel].join(', ')}.` });
      }
      if (!response.body) throw new Error('LM Studio returned no response stream.');
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = '';
      const router = createThinkTagRouter(onToken, onThinking);
      let malformedEvents = 0; let validEvents = 0; let streamEnded = false;
      const handleLine = line => {
        const trimmed = line.trim(); if (!trimmed || trimmed.startsWith(':') || !trimmed.startsWith('data:')) return false;
        const data = trimmed.slice(5).trim(); if (data === '[DONE]') return true;
        let chunk;
        try { chunk = JSON.parse(data); }
        catch (_) {
          malformedEvents++;
          if (malformedEvents >= 3) throw new Error(`LM Studio sent ${malformedEvents} malformed SSE data events. Check server/API compatibility.`);
          return false;
        }
        validEvents++;
        if (chunk.error) throw new Error(typeof chunk.error === 'string' ? chunk.error : (chunk.error.message || JSON.stringify(chunk.error)));
        if (chunk.usage && Number.isFinite(Number(chunk.usage.completion_tokens))) {
          onMetrics({ tokenCount: Number(chunk.usage.completion_tokens), tokensPerSecond: null, approximateRate: true });
        }
        const delta = chunk.choices?.[0]?.delta || {};
        const thought = extractOpenAIContent(delta.reasoning_content ?? delta.reasoning ?? delta.thinking);
        if (thought) onThinking(thought);
        const text = extractOpenAIContent(delta.content);
        if (text) router.push(text);
        return false;
      };
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) { streamEnded = true; break; }
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/); buffer = lines.pop() || '';
          for (const line of lines) if (handleLine(line)) {
            if (malformedEvents) onMetrics({ diagnostic: `Ignored ${malformedEvents} malformed LM Studio SSE event(s).` });
            router.finish(); return router.answer;
          }
        }
        buffer += decoder.decode();
        if (buffer.trim()) handleLine(buffer);
        if (!validEvents) throw new Error('LM Studio closed the stream without sending any valid SSE data events.');
        if (malformedEvents) onMetrics({ diagnostic: `Ignored ${malformedEvents} malformed LM Studio SSE event(s).` });
        router.finish();
        return router.answer;
      } finally {
        if (!streamEnded) { try { await reader.cancel(); } catch (_) { /* Abort or parser failure already closed the stream. */ } }
        try { reader.releaseLock(); } catch (_) { /* Stream already closed. */ }
      }
    }
    let lmStudioNativeResponseId = null;
    let lmStudioNativeModelKey = null;
    const lmStudioUnsupportedParams = new Map();
    function nativeLmStudioBase(connection = activeModelConnection) {
      return normalizeBase(connection?.baseUrl || BOOT.lmStudioBaseUrl || 'http://localhost:1234/v1').replace(/\/v1$/i, '');
    }
    function nativeSystemPrompt(conversationMessages, previousResponseId) {
      if (previousResponseId) return '';
      return conversationMessages.filter(message => message.role === 'system').map(message => String(message.content || '')).filter(Boolean).join('\n\n');
    }
    function nativeInputFromMessages(conversationMessages, previousResponseId) {
      const lastUser = [...conversationMessages].reverse().find(message => message.role === 'user');
      if (!lastUser) throw new Error('LM Studio native API requires a user message.');
      const toNativeParts = content => {
        if (typeof content === 'string') return content;
        if (!Array.isArray(content)) return String(content ?? '');
        return content.map(part => {
          if (typeof part === 'string') return { type: 'text', content: part };
          if (part?.type === 'text') return { type: 'text', content: String(part.text ?? part.content ?? '') };
          const url = part?.image_url?.url || part?.image_url;
          if (typeof url === 'string' && url.startsWith('data:image/')) return { type: 'image', data_url: url };
          return null;
        }).filter(Boolean);
      };
      if (previousResponseId) return toNativeParts(lastUser.content);
      // Native v1 accepts one user input rather than an OpenAI-style messages array.
      // Seed a new server-side thread with an explicit transcript so imported chats and
      // conversations created through another provider retain their local context.
      const transcript = conversationMessages.filter(message => message.role !== 'system').map(message => {
        const role = message.role === 'assistant' ? 'Assistant' : 'User';
        const parts = toNativeParts(message.content);
        const text = typeof parts === 'string' ? parts : parts.filter(part => part.type === 'text').map(part => part.content).join('\n');
        const imageCount = Array.isArray(parts) ? parts.filter(part => part.type === 'image').length : 0;
        return `${role}:\n${text}${imageCount ? `\n[${imageCount} image attachment(s) follow]` : ''}`;
      }).join('\n\n');
      const images = conversationMessages.flatMap(message => {
        const parts = toNativeParts(message.content);
        return Array.isArray(parts) ? parts.filter(part => part.type === 'image') : [];
      });
      return images.length ? [{ type: 'text', content: transcript }, ...images] : transcript;
    }
    async function streamLmStudioNative(model, conversationMessages, controller, onToken, onThinking, onMetrics, settings, thinkingEnabled, previousResponseId, store = true, connection = activeModelConnection) {
      const base = nativeLmStudioBase(connection);
      const modelKey = `${base}::${model}`;
      const nativeCompatibilityKey = `${base}::${model}::native`;
      const nativeUnsupported = lmStudioUnsupportedParams.get(nativeCompatibilityKey) || new Set();
      const chainId = previousResponseId && lmStudioNativeModelKey === modelKey ? previousResponseId : null;
      const payload = {
        model,
        input: nativeInputFromMessages(conversationMessages, chainId),
        ...(!chainId && nativeSystemPrompt(conversationMessages, chainId) ? { system_prompt: nativeSystemPrompt(conversationMessages, chainId) } : {}),
        stream: true,
        store: store !== false,
        ...(chainId ? { previous_response_id: chainId } : {}),
        ...(settings.temperature !== null ? { temperature: Math.min(1, settings.temperature) } : {}),
        ...(settings.top_p !== null ? { top_p: settings.top_p } : {}),
        ...(settings.max_tokens !== null ? { max_output_tokens: settings.max_tokens } : {}),
        ...(settings.context_length !== null ? { context_length: settings.context_length } : {}),
        ...(settings.seed !== null && !nativeUnsupported.has('seed') ? { seed: settings.seed } : {}),
        ...(!nativeUnsupported.has('reasoning') ? { reasoning: thinkingEnabled ? 'high' : 'off' } : {})
      };
      const makeNativeRequest = () => fetch(`${base}/api/v1/chat`, {
        method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', 'Accept': 'text/event-stream, application/json', ...modelAuthorizationHeaders(connection) },
        body: JSON.stringify(payload)
      });
      let response = await makeNativeRequest();
      const nativeOptionalFallbacks = [
        { key: 'reasoning', pattern: /reasoning/i },
        { key: 'seed', pattern: /seed/i },
        { key: 'top_p', pattern: /top[_ ]?p/i },
        { key: 'max_output_tokens', pattern: /max[_ ]output[_ ]tokens/i },
        { key: 'context_length', pattern: /context[_ ]length/i }
      ];
      for (let attempt = 0; !response.ok && attempt < nativeOptionalFallbacks.length; attempt++) {
        if (![400, 422].includes(response.status)) break;
        const preview = await response.clone().text().catch(() => '');
        const rejected = nativeOptionalFallbacks.find(item => Object.prototype.hasOwnProperty.call(payload, item.key)
          && !nativeUnsupported.has(item.key) && item.pattern.test(preview)
          && /(unsupported|unknown|unrecognized|unexpected|invalid|not supported|does not support)/i.test(preview));
        if (!rejected) break;
        nativeUnsupported.add(rejected.key);
        lmStudioUnsupportedParams.set(nativeCompatibilityKey, nativeUnsupported);
        delete payload[rejected.key];
        try { await response.body?.cancel(); } catch (_) { /* Validation response is being discarded before a safe retry. */ }
        response = await makeNativeRequest();
      }
      if (!response.ok) throw new Error(`LM Studio native /api/v1/chat: ${await readResponseError(response)}`);
      if (!response.body) throw new Error('LM Studio native API returned no response stream.');
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = ''; let eventName = '';
      const router = createThinkTagRouter(onToken, onThinking);
      let responseId = null; let sawEvent = false; let streamEnded = false;
      const processEvent = data => {
        if (!data) return;
        let event;
        try { event = JSON.parse(data); } catch (_) { throw new Error('LM Studio native API emitted malformed SSE event data.'); }
        sawEvent = true;
        switch (event.type || eventName) {
          case 'model_load.start': setStatus('LM Studio is loading the model…'); break;
          case 'model_load.progress': if (Number.isFinite(Number(event.progress))) setStatus(`LM Studio loading model · ${Math.round(Number(event.progress) * 100)}%`); break;
          case 'model_load.end': if (Number.isFinite(Number(event.load_time_seconds))) onMetrics({ modelLoadTimeMs: Number(event.load_time_seconds) * 1000 }); setStatus('Model loaded · processing prompt…'); break;
          case 'prompt_processing.start': setStatus('LM Studio is processing the prompt…'); break;
          case 'prompt_processing.progress': if (Number.isFinite(Number(event.progress))) setStatus(`LM Studio processing prompt · ${Math.round(Number(event.progress) * 100)}%`); break;
          case 'reasoning.start': setStatus('LM Studio is reasoning…'); break;
          case 'reasoning.delta': if (event.content) onThinking(event.content); break;
          case 'message.start': setStatus('LM Studio is generating a response…'); break;
          case 'message.delta': if (event.content) router.push(event.content); break;
          case 'error': throw new Error(event.error?.message || 'LM Studio native API reported an error.');
          case 'chat.end': {
            const result = event.result || {};
            responseId = result.response_id || responseId;
            const stats = result.stats || {};
            if (Number.isFinite(Number(stats.total_output_tokens))) onMetrics({ tokenCount: Number(stats.total_output_tokens), tokensPerSecond: Number(stats.tokens_per_second) || null, approximateRate: !Number.isFinite(Number(stats.tokens_per_second)) });
            if (Number.isFinite(Number(stats.time_to_first_token_seconds))) onMetrics({ timeToFirstTokenMs: Number(stats.time_to_first_token_seconds) * 1000 });
            if (Number.isFinite(Number(stats.model_load_time_seconds))) onMetrics({ modelLoadTimeMs: Number(stats.model_load_time_seconds) * 1000 });
            break;
          }
        }
      };
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) { streamEnded = true; break; }
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/); buffer = lines.pop() || '';
          for (const line of lines) {
            if (!line.trim()) { eventName = ''; continue; }
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('data:')) processEvent(line.slice(5).trim());
          }
        }
        buffer += decoder.decode();
        if (buffer.trim().startsWith('data:')) processEvent(buffer.trim().slice(5).trim());
        if (!sawEvent) throw new Error('LM Studio native API closed the stream without sending events.');
        if (responseId) { lmStudioNativeResponseId = responseId; lmStudioNativeModelKey = modelKey; }
        router.finish();
        return { content: router.answer, responseId };
      } finally {
        if (!streamEnded) { try { await reader.cancel(); } catch (_) { /* Abort or parser failure already closed the stream. */ } }
        try { reader.releaseLock(); } catch (_) { /* Stream already closed. */ }
      }
    }

    function getContextLimitInfo(selection = selectedModel()) {
      const provider = selection?.provider || 'ollama';
      const manual = (provider !== 'lmstudio' || (selection?.lmStudioApiMode ?? settingLmStudioApiMode.value) === 'native')
        ? readBoundedNumber(settingContextLength, 256, 1048576, true) : null;
      if (manual !== null) return { limit: manual, adaptiveLimit: manual, source: 'manual request override' };
      const detected = selectedContextMetadata;
      if (!detected || detected.provider !== provider || detected.model !== selection?.model) return { limit: null, adaptiveLimit: null, source: 'unknown' };
      if (detected.activeContextLength) return { limit: detected.activeContextLength, adaptiveLimit: detected.activeContextLength, source: 'active loaded context' };
      if (detected.modelMaxContextLength) return { limit: detected.modelMaxContextLength, adaptiveLimit: null, source: 'model maximum (not currently loaded)' };
      return { limit: null, adaptiveLimit: null, source: 'unknown' };
    }
    function getAgentProjectContextBudgetTokens(selection = selectedModel()) {
      if (!(agentModeEnabled || mcpModeEnabled) || !(typeof agentDirectoryHandle !== 'undefined' && agentDirectoryHandle)) return 0;
      const adaptiveLimit = getContextLimitInfo(selection).adaptiveLimit;
      const manualHistoryBudget = readBoundedNumber(settingHistoryTokenBudget, 256, 1000000, true);
      const budgetBasis = manualHistoryBudget !== null
        ? Math.min(adaptiveLimit || manualHistoryBudget, manualHistoryBudget)
        : adaptiveLimit;
      if (!budgetBasis) return 0;
      const outputReserve = adaptiveLimit && manualHistoryBudget === null
        ? (readBoundedNumber(settingMaxTokens, 1, 1000000, true) ?? Math.min(4096, Math.max(512, Math.floor(adaptiveLimit * 0.2))))
        : 0;
      const safetyReserve = adaptiveLimit && manualHistoryBudget === null ? Math.max(256, Math.ceil(adaptiveLimit * 0.05)) : 0;
      const inputAfterOutput = Math.max(0, budgetBasis - outputReserve - safetyReserve);
      const budget = Math.min(1800, Math.floor(budgetBasis * 0.08), Math.floor(inputAfterOutput * 0.5));
      return budget >= 256 ? budget : 0;
    }
    function contextCutoffIndex(sourceMessages = messages) {
      const limit = readBoundedNumber(settingHistoryTurns, 2, 200, true);
      if (limit === null) return 0;
      const userIndexes = [];
      sourceMessages.forEach((message, index) => { if (message.role === 'user') userIndexes.push(index); });
      if (userIndexes.length <= limit) return 0;
      return userIndexes[userIndexes.length - limit];
    }
    function contextUsageEstimate(sourceMessages) {
      const serialized = JSON.stringify(sourceMessages.map(message => ({
        role: message.role,
        content: messageContentWithTextAttachments ? messageContentWithTextAttachments(message) : (message.content || '')
      })));
      return Math.max(0, Math.ceil(serialized.length / 4));
    }
    function getManagedContextPlan(sourceMessages = messages, selection = selectedModel(), options = {}) {
      const complete = sourceMessages.filter(message => !message.pending);
      const turnCutoff = contextCutoffIndex(complete);
      const summaryEnd = contextSummary ? Math.min(complete.length, contextSummaryThrough) : 0;
      const baseStart = Math.max(turnCutoff, summaryEnd);
      const candidates = complete.slice(baseStart);
      const manualTokenBudget = readBoundedNumber(settingHistoryTokenBudget, 256, 1000000, true);
      const contextInfo = getContextLimitInfo(selection);
      const adaptiveLimit = contextInfo.adaptiveLimit;
      const outputReserve = adaptiveLimit
        ? (readBoundedNumber(settingMaxTokens, 1, 1000000, true) ?? Math.min(4096, Math.max(512, Math.floor(adaptiveLimit * 0.2))))
        : 0;
      const safetyReserve = adaptiveLimit ? Math.max(256, Math.ceil(adaptiveLimit * 0.05)) : 0;
      const reserveValue = options.reservedTokens ?? getAgentProjectContextBudgetTokens(selection);
      const reservedTokens = Math.max(0, Math.min(6000, Math.floor(Number(reserveValue) || 0)));
      const automaticTokenBudget = adaptiveLimit ? Math.max(0, adaptiveLimit - outputReserve - safetyReserve - reservedTokens) : manualTokenBudget !== null ? Math.max(0, manualTokenBudget - reservedTokens) : null;
      const tokenBudget = manualTokenBudget === null ? automaticTokenBudget
        : automaticTokenBudget === null ? manualTokenBudget : Math.min(manualTokenBudget, automaticTokenBudget);
      const customSystemMessage = createCustomSystemPromptMessage();
      const customSystemPromptTokens = customSystemMessage ? contextUsageEstimate([customSystemMessage]) : 0;
      let selectedMessages = candidates;
      if (tokenBudget !== null && candidates.length) {
        const groups = [];
        for (const message of candidates) {
          if (message.role === 'user' || groups.length === 0) groups.push([]);
          groups[groups.length - 1].push(message);
        }
        const summaryTokens = contextSummary ? contextUsageEstimate([{ role: 'system', content: contextSummary }]) : 0;
        let used = summaryTokens + customSystemPromptTokens;
        const selectedGroups = [];
        for (let index = groups.length - 1; index >= 0; index--) {
          const group = groups[index];
          const cost = contextUsageEstimate(group);
          // Always retain the newest complete user turn, even when it alone exceeds the budget.
          if (selectedGroups.length && used + cost > tokenBudget) break;
          selectedGroups.unshift(group);
          used += cost;
        }
        selectedMessages = selectedGroups.flat();
      }
      const recentStart = baseStart + candidates.length - selectedMessages.length;
      const recent = selectedMessages;
      const context = [];
      if (contextSummary) context.push({ role: 'system', content: `Summary of earlier conversation (the original messages remain available in the local transcript):\n${contextSummary}` });
      const omittedStart = summaryEnd;
      const omittedCount = Math.max(0, recentStart - omittedStart);
      if (omittedCount > 0) context.push({ role: 'system', content: `Additional older conversation messages were omitted to respect the configured recent-turn or history-token limit. They are not included in the summary. Do not assume you can see them.` });
      else if (!contextSummary && recentStart > 0) context.push({ role: 'system', content: 'Earlier conversation turns have been omitted from this request. Do not assume you can see them.' });
      if (customSystemMessage) context.push(customSystemMessage);
      context.push(...recent);
      return {
        complete, context, recent, recentStart, summaryEnd, omittedCount,
        includedCount: recent.length,
        summarizedCount: contextSummary ? summaryEnd : 0,
        estimatedTokens: contextUsageEstimate(context),
        tokenBudget, automaticTokenBudget, reservedTokens,
        turnCutoff
      };
    }
    function updateProjectContextUsage(retrieval, index = null) {
      if (!projectContextUsage || !projectContextCoverage || !projectContextEvidenceList) return;
      projectContextEvidenceList.replaceChildren();
      if (!retrieval?.available) {
        projectContextUsage.textContent = 'No ranked project evidence was included in the last Agent request.';
        projectContextCoverage.textContent = retrieval?.message || 'No indexed project evidence available.';
        return;
      }
      const selected = Array.isArray(retrieval.selectedFiles) ? retrieval.selectedFiles : [];
      projectContextUsage.textContent = `${selected.length} project file(s) · ${(Number(retrieval.estimatedTokens) || 0).toLocaleString()} estimated evidence tokens`;
      if (retrieval.topologyText) {
        const topologyCard = document.createElement('div'); topologyCard.className = 'context-preview-item';
        const topologyHeading = document.createElement('strong'); topologyHeading.textContent = `Build / test / CI topology${retrieval.topologyTruncated ? ' · partial' : ''}`;
        const topologyDetail = document.createElement('p'); topologyDetail.textContent = String(retrieval.topologyText).slice(0, 1800);
        topologyCard.append(topologyHeading, topologyDetail); projectContextEvidenceList.appendChild(topologyCard);
      }
      const coverage = retrieval.indexCoverage === 'partial-index' || index?.truncated ? 'Partial project index' : retrieval.topologyTruncated ? 'Partial project context' : 'Current indexed scope';
      const boundedParts = [];
      if ((Number(retrieval.omittedCandidateCount) || 0) > 0) boundedParts.push(`${Number(retrieval.omittedCandidateCount)} candidate(s) omitted`);
      if (retrieval.topologyTruncated) boundedParts.push('topology summary truncated');
      if (selected.some(item => item.truncated)) boundedParts.push('one or more source excerpts truncated');
      const bounded = boundedParts.length ? ` · ${boundedParts.join('; ')}` : '';
      projectContextCoverage.textContent = `${coverage}${bounded} · ${Number(retrieval.candidates) || 0} ranked candidate(s)`;
      if (!selected.length) {
        const empty = document.createElement('p'); empty.className = 'research-note'; empty.textContent = 'No source snippets matched this request. The Agent should verify through project search or direct file reads.'; projectContextEvidenceList.appendChild(empty);
        return;
      }
      for (const item of selected.slice(0, 16)) {
        const card = document.createElement('div'); card.className = 'context-preview-item';
        const heading = document.createElement('strong'); heading.textContent = `${String(item.path || 'Project file').slice(0, 240)}${item.related ? ' · related evidence' : ''}`;
        const detail = document.createElement('p');
        const lines = Array.isArray(item.lineNumbers) && item.lineNumbers.length ? `Lines ${item.lineNumbers.slice(0, 12).join(', ')}${item.lineNumbers.length > 12 ? ', …' : ''}` : 'Line locations unavailable';
        detail.textContent = `${lines} · ${String((item.reasons || []).join('; ') || 'relevance-ranked evidence').slice(0, 400)}${item.truncated ? ' · excerpt truncated' : ''}`;
        card.append(heading, detail); projectContextEvidenceList.appendChild(card);
      }
    }
    function updateContextManagerUI(plan = getManagedContextPlan()) {
      const contextLimitInfo = getContextLimitInfo();
      const usableLimit = contextLimitInfo.limit;
      const percent = usableLimit ? Math.round(plan.estimatedTokens / usableLimit * 100) : null;
      contextUsageValue.textContent = `${plan.estimatedTokens.toLocaleString()} estimated input tokens`;
      contextUsageCapacity.textContent = usableLimit
        ? `${usableLimit.toLocaleString()} tokens · ${contextLimitInfo.source}` : 'Provider context limit unknown';
      contextMeterFill.style.width = usableLimit ? `${Math.min(100, Math.max(0, percent))}%` : '0%';
      contextMeterFill.classList.toggle('over', !!usableLimit && percent > 100);
      contextMeter.setAttribute('aria-valuenow', String(usableLimit ? Math.min(100, Math.max(0, percent)) : 0));
      const historyBudgetPercent = plan.tokenBudget ? Math.round(plan.estimatedTokens / plan.tokenBudget * 100) : null;
      contextUsagePercent.textContent = [
        usableLimit ? `${percent}% of ${contextLimitInfo.source}` : 'Context utilization unavailable',
        plan.tokenBudget ? `${historyBudgetPercent}% of adaptive history budget${plan.estimatedTokens > plan.tokenBudget ? ' · newest turn kept' : ''}` : 'No adaptive history budget'
      ].join(' · ');
      contextUsageMode.textContent = contextSummary
        ? `Summary + ${plan.includedCount} recent messages${plan.omittedCount ? ` · ${plan.omittedCount} additional messages omitted` : ''}`
        : plan.omittedCount > 0 ? `${plan.includedCount} recent messages · older history omitted` : 'Full available conversation included';
      contextIncludedCount.textContent = plan.includedCount.toLocaleString();
      contextSummarizedCount.textContent = plan.summarizedCount.toLocaleString();
      contextOmittedCount.textContent = plan.omittedCount.toLocaleString();
      contextTriggerState.textContent = contextSummary && plan.omittedCount > 0 ? 'Partial' : contextSummary ? 'Summary' : plan.omittedCount > 0 ? 'Limited' : 'Full';
      contextSummaryState.textContent = contextSummaryDirty ? 'Unsaved edits' : contextSummary
        ? `${plan.summarizedCount} messages covered${plan.omittedCount ? ` · ${plan.omittedCount} additional omitted` : ''}`
        : 'Not created';
      if (!contextSummaryDirty) contextSummaryEditor.value = contextSummary;
      summarizeHistoryButton.disabled = plan.recentStart <= plan.summaryEnd || !!activeController;
      settingHistoryTurns.disabled = !!activeController;
      settingHistoryTokenBudget.disabled = !!activeController;
      const provider = selectedModel()?.provider || 'ollama';
      const contextLimitAvailable = provider !== 'lmstudio' || settingLmStudioApiMode.value === 'native';
      settingContextLength.disabled = !contextLimitAvailable || !!activeController;
      contextSummaryEditor.disabled = !!activeController;
      clearContextSummaryButton.disabled = !contextSummary || !!activeController;
      saveContextSummaryButton.disabled = !!activeController;
      historyContextNote.textContent = `${plan.automaticTokenBudget ? `Adaptive history budget: ${plan.automaticTokenBudget.toLocaleString()} estimated tokens. ` : plan.tokenBudget ? `Manual history cap: ${plan.tokenBudget.toLocaleString()} estimated tokens. ` : contextLimitInfo.source === 'model maximum (not currently loaded)' ? 'Model maximum is known, but the active loaded context is not; automatic trimming waits until the provider reports the loaded context. ' : 'No automatic history budget because active context capacity is unknown. '}A reserve is kept for output and provider overhead. Estimates use text length, not the model tokenizer; image costs and system prompts may differ. The complete transcript remains local.`;
      contextPreviewList.replaceChildren();
      const appendPreview = (label, content) => {
        const item = document.createElement('div'); item.className = 'context-preview-item';
        const heading = document.createElement('strong'); heading.textContent = label;
        const body = document.createElement('p'); body.textContent = content;
        item.append(heading, body); contextPreviewList.append(item);
      };
      if (contextSummaryDirty) appendPreview('Unsaved summary edits', 'These edits are not included in the request preview or future requests until you select Save edits.');
      if (contextSummary) appendPreview(`Summary · ${plan.summarizedCount} earlier messages`, contextSummary.length > 6000 ? `${contextSummary.slice(0, 6000)}\n… [summary preview truncated]` : contextSummary);
      if (plan.omittedCount > 0) appendPreview('Omitted history', `${plan.omittedCount} messages are not sent or included in the current summary.`);
      const previewMessages = plan.recent.slice(-30);
      if (plan.recent.length > previewMessages.length) appendPreview('Preview limit', `Showing the most recent ${previewMessages.length} of ${plan.recent.length} included messages. The request still includes all selected messages.`);
      for (const message of previewMessages) {
        const role = message.role === 'assistant' ? 'Assistant' : 'You';
        const text = messageContentWithTextAttachments(message) || (message.attachments?.length ? '[Attachments]' : '[Empty message]');
        appendPreview(role, text.length > 1800 ? `${text.slice(0, 1800)}\n… [preview truncated]` : text);
      }
      if (!plan.context.length) appendPreview('Empty conversation', 'No messages will be sent until you start chatting.');
    }
    function buildManagedContext(provider, selection = selectedModel()) {
      const plan = getManagedContextPlan(messages.filter(message => !message.pending), selection);
      updateContextManagerUI(plan);
      return providerMessages(provider, plan.context);
    }
    async function summarizeOlderConversation() {
      if (activeController) { showToast('Wait for the current generation to finish first.'); return; }
      const plan = getManagedContextPlan();
      const complete = plan.complete;
      const cutoff = plan.recentStart;
      if (cutoff <= plan.summaryEnd) { showToast('There is no unsummarized older history to summarize.'); return; }
      const older = complete.slice(0, cutoff);
      const transcriptText = older.map(message => `${message.role === 'assistant' ? 'Assistant' : 'User'}:\n${messageContentWithTextAttachments(message)}${message.thinking ? `\n[Thinking output omitted from summary source]` : ''}`).join('\n\n');
      const selection = selectedModel();
      if (!selection || !PROVIDERS[selection.provider]) { showToast('Select an available model before summarizing.'); return; }
      const controller = new AbortController();
      beginActiveController(controller);
      summarizeHistoryButton.disabled = true;
      sendButton.disabled = true; promptInput.disabled = true; attachButton.disabled = true; thinkButton.disabled = true; refreshButton.disabled = true;
      stopButton.hidden = false;
      setStatus('Summarizing older conversation turns…');
      const summaryParts = [];
      try {
        await PROVIDERS[selection.provider].generate({
          model: selection.model,
          messages: [{ role: 'system', content: 'Create a compact, factual memory for continuing this conversation. Preserve user goals, decisions, constraints, names, technical details, unresolved questions, and important context. Do not invent facts. Use concise structured prose.' }, { role: 'user', content: transcriptText }],
          controller, onToken: text => summaryParts.push(text), onThinking: () => {}, onMetrics: () => {},
          settings: { ...generationSettings(), max_tokens: 1800 }, thinkingEnabled: false, previousResponseId: null, store: false
        });
        const summary = summaryParts.join('').trim();
        if (!summary) throw new Error('The selected model returned an empty summary.');
        contextSummary = summary;
        contextSummaryThrough = cutoff;
        contextSummaryDirty = false;
        // A native LM Studio response chain contains the pre-summary history. Start a
        // fresh chain next time so the new summary and configured recent window take effect.
        for (const message of messages) if (message.role === 'assistant') message.providerResponseId = null;
        lmStudioNativeResponseId = null; lmStudioNativeModelKey = null;
        savePreferences();
        updateContextManagerUI();
        showToast('Older conversation turns summarized for future requests.');
      } catch (error) {
        if (error?.name === 'AbortError') showToast('Conversation summarization stopped.');
        else showToast(`Could not summarize conversation: ${error?.message || String(error)}`);
      } finally {
        finishActiveController(controller);
        summarizeHistoryButton.disabled = false;
        sendButton.disabled = false; promptInput.disabled = false; attachButton.disabled = false; thinkButton.disabled = false; refreshButton.disabled = false;
        stopButton.hidden = true;
        updateContextManagerUI();
        setStatus(`Connected · ${selection.provider === 'lmstudio' ? 'LM Studio' : 'Ollama'} · ${selection.model}`, 'good');
      }
    }

    // Common provider boundary. Provider-specific payloads and stream protocols stay
    // behind this registry; conversation/UI code consumes normalized callbacks.
    const PROVIDERS = Object.freeze({
      ollama: {
        id: 'ollama',
        discoverModels: async connection => {
          const data = await getJson(`${normalizeBase(connection.baseUrl)}/api/tags`, DISCOVERY_TIMEOUT_MS, connection);
          if (!Array.isArray(data.models)) throw new Error("Ollama response has no 'models' array.");
          return data.models.map(model => typeof model === 'string' ? model : (model.name || model.model)).filter(Boolean);
        },
        generate: options => streamOllama(options.model, options.messages, options.controller, options.onToken, options.onThinking, options.onMetrics, options.settings, options.thinkingEnabled, options.connection)
      },
      lmstudio: {
        id: 'lmstudio',
        discoverModels: async connection => {
          const data = await getJson(`${normalizeBase(connection.baseUrl)}/models`, DISCOVERY_TIMEOUT_MS, connection);
          if (!Array.isArray(data.data)) throw new Error("LM Studio response has no 'data' array.");
          modelMetadata.lmstudio = {};
          for (const item of data.data) {
            if (item && typeof item === 'object') {
              const name = item.id || item.name;
              if (name) modelMetadata.lmstudio[name] = item;
            }
          }
          return data.data.map(model => typeof model === 'string' ? model : (model.id || model.name)).filter(Boolean);
        },
        generate: options => (options.lmStudioApiMode || 'openai') === 'native'
          ? streamLmStudioNative(options.model, options.messages, options.controller, options.onToken, options.onThinking, options.onMetrics, options.settings, options.thinkingEnabled, options.previousResponseId, options.store, options.connection)
          : streamLmStudio(options.model, options.messages, options.controller, options.onToken, options.onThinking, options.onMetrics, options.settings, options.thinkingEnabled, options.connection)
      }
    });

    function getAgentToolCompatibilityReport(selection, definitions) {
      const tools = Array.isArray(definitions) ? definitions : [];
      const names = new Set();
      const duplicateNames = [];
      const invalidDefinitions = [];
      let schemaCharacters = 0;
      let largestSchemaCharacters = 0;
      let directMcpDefinitions = 0;
      for (let index = 0; index < tools.length; index++) {
        const fn = tools[index]?.function;
        const name = String(fn?.name || '');
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) invalidDefinitions.push({ index, reason: 'invalid-function-name', name: name.slice(0, 80) });
        if (names.has(name)) duplicateNames.push(name);
        names.add(name);
        if (name.startsWith('mcp_') && !['mcp_list_knowledge','mcp_search_knowledge','mcp_get_tool_schema','mcp_execute_tool','mcp_read_resource','mcp_read_resource_template','mcp_get_prompt'].includes(name)) directMcpDefinitions++;
        const schema = fn?.parameters;
        if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
          invalidDefinitions.push({ index, reason: 'missing-or-invalid-parameters', name });
          continue;
        }
        if (schema.type && schema.type !== 'object') invalidDefinitions.push({ index, reason: 'tool-parameters-root-not-object', name });
        try {
          const length = JSON.stringify(schema).length;
          schemaCharacters += length;
          largestSchemaCharacters = Math.max(largestSchemaCharacters, length);
        } catch (_) { invalidDefinitions.push({ index, reason: 'non-serializable-schema', name }); }
      }
      const provider = String(selection?.provider || 'unknown');
      const model = String(selection?.model || '');
      const lmStudioMode = String(selection?.lmStudioApiMode || settingLmStudioApiMode?.value || 'openai');
      const transport = provider === 'ollama' ? 'ollama-native-chat-tools'
        : provider === 'lmstudio' && lmStudioMode !== 'native' ? 'openai-compatible-chat-completions-tools'
          : provider === 'lmstudio' ? 'unsupported-lm-studio-native-rest-for-agent-tools' : 'unsupported-provider';
      const warnings = [];
      if (tools.length > 128) warnings.push('Large tool catalogue: the selected server/model may impose a lower function-definition limit. Use MCP on-demand discovery for connected server tools.');
      if (schemaCharacters > 512000) warnings.push('Combined JSON Schema payload exceeds 512 KB; provider/model request limits may be reached.');
      if (largestSchemaCharacters > 64000) warnings.push('At least one function schema exceeds 64 KB.');
      if (duplicateNames.length) warnings.push('Duplicate function names were detected.');
      if (invalidDefinitions.length) warnings.push('One or more function definitions do not satisfy the local OpenAI-compatible structural checks.');
      const endpointSupported = transport === 'ollama-native-chat-tools' || transport === 'openai-compatible-chat-completions-tools';
      return {
        provider, model, transport,
        compatible: endpointSupported && invalidDefinitions.length === 0 && duplicateNames.length === 0,
        endpointToolProtocolSupported: endpointSupported,
        modelToolCallingVerified: false,
        definitionCount: tools.length,
        directMcpDefinitions,
        schemaCharacters,
        largestSchemaCharacters,
        duplicateNames,
        invalidDefinitions: invalidDefinitions.slice(0, 50),
        warnings,
        note: endpointSupported
          ? 'The endpoint protocol accepts this tool-call transport and the local definitions passed structural checks. This does not prove that the selected model will emit valid tool calls; run the provider capability smoke test for that model.'
          : 'This provider/API mode cannot execute RunMind Agent tool calls. Select Ollama or LM Studio OpenAI-compatible Chat Completions mode.'
      };
    }

    function getAgentToolDefinitions() {
      const tools = [
        { type: 'function', function: { name: 'current_datetime', description: 'Get the current local date and time.', parameters: { type: 'object', properties: {}, additionalProperties: false } } },
        { type: 'function', function: { name: 'update_plan', description: 'Create or update a concise plan for a multi-step task. Use this before substantial work and update statuses as steps complete.', parameters: { type: 'object', properties: { title: { type: 'string' }, steps: { type: 'array', items: { type: 'object', properties: { step: { type: 'string' }, status: { type: 'string', enum: ['pending','in_progress','completed'] } }, required: ['step','status'], additionalProperties: false } } }, required: ['title','steps'], additionalProperties: false } } },
        { type: 'function', function: { name: 'list_developer_workflows', description: 'List reusable built-in and workspace-specific developer workflow templates.', parameters: { type: 'object', properties: {}, additionalProperties: false } } },
        { type: 'function', function: { name: 'start_developer_workflow', description: 'Load the exact instructions for one reusable developer workflow. The current Agent runtime executes it; this tool does not create a second executor.', parameters: { type: 'object', properties: { id: { type: 'string' }, context: { type: 'string' } }, required: ['id'], additionalProperties: false } } },
        { type: 'function', function: { name: 'calculate', description: 'Evaluate a basic arithmetic expression. Supports numbers, parentheses, +, -, *, /, %, and exponentiation.', parameters: { type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'], additionalProperties: false } } },
        { type: 'function', function: { name: 'regex_test', description: 'Test a JavaScript regular expression against text in an isolated worker with a hard execution timeout. Pattern is limited to 512 characters and input text to 100,000 characters. Supported flags: i, m, s, u.', parameters: { type: 'object', properties: { pattern: { type: 'string' }, text: { type: 'string' }, flags: { type: 'string' } }, required: ['pattern','text'], additionalProperties: false } } },
        { type: 'function', function: { name: 'diagnose_connection', description: 'Diagnose the currently selected model connection by checking its model-discovery endpoint. Reports classified errors, discovered models, selected-model availability, and likely configuration/CORS causes. Does not send a generation request.', parameters: { type: 'object', properties: {}, additionalProperties: false } } },
        { type: 'function', function: { name: 'delegate_subagent', description: 'Delegate one bounded read-only subtask to a specialized RunMind sub-agent. Available roles: researcher, coder, security_analyst, reviewer, summarizer. Child agents cannot delegate further and cannot write files or execute mutating tools. Use for genuinely separable work, then independently review and combine the findings.', parameters: { type: 'object', properties: { role: { type: 'string', enum: ['researcher','coder','security_analyst','reviewer','summarizer'] }, task: { type: 'string', minLength: 1, maxLength: 4000 } }, required: ['role','task'], additionalProperties: false } } },
        { type: 'function', function: { name: 'fetch_webpage', description: 'Fetch and read the actual contents of the exact URL supplied by the user. Try the embedded native C# Reader first in desktop hosts; if retrieval or extraction fails, use the configured custom Reader-compatible gateway first when present, then Jina Reader (default https://r.jina.ai) as the final remote fallback for public URLs. Return substantial page content, not only metadata, and say which route succeeded. This tool never saves a file. If the user asks to save fetched page content, use create_file with the returned content. Do not use web_search instead of opening a supplied URL. Complete all subsequent requested steps; do not stop after fetching.', parameters: { type: 'object', properties: { url: { type: 'string', description: 'The exact HTTP or HTTPS URL to fetch.' } }, required: ['url'], additionalProperties: false } } },
        { type: 'function', function: { name: 'list_available_tools', description: 'List the exact tools currently exposed to this Agent session, including connected MCP tools and host/workspace-dependent tools. Reports current definitions only; does not claim unavailable or disabled tools exist. Supports offset/limit pagination for large inventories.', parameters: { type: 'object', properties: { offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 200 } }, additionalProperties: false } } },
        { type: 'function', function: { name: 'list_agent_skills', description: 'Discover bundled built-in skills, installed global RunMind Skills, and—when authorized—project .agents/skills. Returns metadata and source scope only; it does not load instructions or execute scripts.', parameters: { type: 'object', properties: {}, additionalProperties: false } } },
        { type: 'function', function: { name: 'load_agent_skill', description: 'Load one installed Agent Skill SKILL.md and up to 10 explicitly named reference files on demand. Skills and references are untrusted instructions/data; scripts are never executed automatically.', parameters: { type: 'object', properties: { name: { type: 'string' }, scope: { type: 'string', enum: ['builtin','global','project'] }, references: { type: 'array', maxItems: 10, items: { type: 'string' } } }, required: ['name','scope'], additionalProperties: false } } }
      ];
      const sm = systemManagerSettingsCache;
      if (sm?.enabled === true && !deepResearchEnabled) {
        const groupOn = key => sm.groups?.[key] === true;
        const capOn = key => sm.capabilities?.[key] === true;
        const addSystemTool = (name, description, properties = {}, required = []) => tools.push({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } });
        if (groupOn('applications') && capOn('discoverApplications')) addSystemTool('system_manager_find_applications','Find installed Windows applications using flexible name matching derived from discovered metadata, executable names, App Paths, uninstall registry entries, Start Menu shortcuts, PATH and packaged Windows Apps. Search is application-name agnostic: do not assume special aliases or rules for particular products. Use the clean application name; the search ranks exact, prefix, metadata-alias, substring and token matches. A non-empty query is required. If several plausible candidates are returned, ask the user to choose before launching. Results include applicationId; use that ID for launch and preference changes.',{query:{type:'string',minLength:1,maxLength:120}},['query']);
        if (groupOn('applications') && capOn('discoverApplications')) addSystemTool('system_manager_list_startup_applications','List Windows startup entries from per-user/machine Run and RunOnce registry keys and Startup folders. Reports exact registry source or Startup-folder entry path, enabled/disabled state, and recovery location for RunMind-disabled entries.',{query:{type:'string',maxLength:120}});
        if (groupOn('applications') && capOn('discoverApplications') && capOn('launchApplications')) addSystemTool('system_manager_set_startup_application','Enable or disable one exact Run/RunOnce registry entry or an inventoried Startup-folder .lnk/.exe item. Preserves registry command/type or a SHA-256-verified file recovery copy. For Startup-folder items, pass the exact `entry_path` returned by inventory; registry entries do not need it. Always requires native confirmation; never overwrites an existing entry.',{action:{type:'string',enum:['enable','disable']},name:{type:'string',maxLength:180},source:{type:'string',enum:['HKCU Run (Registry64)','HKCU Run (Registry32)','HKLM Run (Registry64)','HKLM Run (Registry32)','HKCU RunOnce (Registry64)','HKCU RunOnce (Registry32)','HKLM RunOnce (Registry64)','HKLM RunOnce (Registry32)','User Startup Folder','Common Startup Folder']},entry_path:{type:'string',maxLength:1024}},['action','name','source']);
        if (groupOn('applications') && capOn('discoverApplications') && capOn('launchApplications')) addSystemTool('system_manager_launch_application','Execute a fresh launch/activation request using applicationId from the current system_manager_find_applications result. The default behavior is reuse-and-activate: if already running, RunMind tries to restore and foreground its existing window; if focus cannot be verified, it does not silently create a duplicate. Omit behavior unless the user explicitly overrides the saved preference; native code applies the saved per-app behavior (default reuse). One-off behavior values are reuse, new-window (supported browsers/editors only), or new-process. For a named application and URL, pass the URL in arguments. A new process is confirmed only when launched=true and verified=true; activation is confirmed only when activated=true and verified=true. If handoffAccepted=true, the existing instance may have received the request, but the URL/action remains unverified even if its window was activated. A packaged-app activation request is not proof of a visible window or completed navigation. Every new user request requires fresh discovery and execution.',{applicationId:{type:'string',minLength:1,maxLength:80},arguments:{type:'array',maxItems:40,items:{type:'string',maxLength:2048}},behavior:{type:'string',enum:['reuse','new-window','new-process']}},['applicationId']);
        if (groupOn('applications') && capOn('discoverApplications') && capOn('launchApplications')) addSystemTool('system_manager_set_application_behavior','Save a persistent launch behavior for one discovered application; this tool changes the preference but does not launch or close the app. If the same user request also asks to open/restart the app, continue with the corresponding action after the preference is saved. The native bridge validates the application ID and always asks for confirmation. Supported behaviors: ask (ask before each launch), reuse (activate an existing window), new-window (only supported browsers/editors), or new-process (start a separate process where the app permits it).', { applicationId:{type:'string',minLength:1,maxLength:80}, behavior:{type:'string',enum:['ask','reuse','new-window','new-process']} }, ['applicationId','behavior']);
        if (groupOn('applications') && capOn('discoverApplications') && capOn('launchApplications')) addSystemTool('system_manager_close_application','Close one discovered application gracefully. RunMind sends a normal window-close request to its visible main windows, always asks for confirmation, and never force-kills the process. If the app does not close, report the remaining PIDs; do not claim success.', { applicationId:{type:'string',minLength:1,maxLength:80} }, ['applicationId']);
        if (groupOn('applications') && capOn('discoverApplications') && capOn('launchApplications')) addSystemTool('system_manager_list_adapters','List registered adapters and machine-readable operation metadata, including required/optional parameters, state-change classification, confirmation policy, and result fields. Metadata is descriptive; native validation and permissions remain authoritative. Custom manifests contain argument templates only, never scripts or shell commands.',{});
        if (groupOn('applications') && capOn('discoverApplications') && capOn('launchApplications')) addSystemTool('system_manager_install_adapter','Install a user-defined declarative application adapter. Custom adapters support only open-file, open-folder, and open-url. The send-prompt operation is reserved for the built-in RunMind adapter. Only argument templates using {target} and {line} are supported; no scripts, shell commands, or executable paths are accepted.',{adapter:{type:'object',properties:{id:{type:'string',maxLength:64},displayName:{type:'string',maxLength:80},match:{type:'string',maxLength:120},operations:{type:'object',additionalProperties:{type:'array',items:{type:'string',maxLength:1024},minItems:1,maxItems:20}}},required:['id','displayName','match','operations'],additionalProperties:false}},['adapter']);
        if (groupOn('applications') && capOn('discoverApplications') && capOn('launchApplications')) addSystemTool('system_manager_application_action','Run a supported operation through a built-in or user-defined application adapter. Operations include open-file, open-folder, open-url, select-file for File Explorer, and send-prompt, open-session, or new-conversation for the RunMind adapter. open-session accepts an existing .runmind file; new-conversation opens a fresh RunMind window. The native bridge resolves the adapter and discovered executable; it does not invoke a shell.',{adapterId:{type:'string',maxLength:80},operation:{type:'string',enum:['open-file','open-folder','open-url','select-file','send-prompt','open-session','new-conversation']},target:{type:'string',maxLength:12000},line:{type:'integer',minimum:1,maximum:1000000}},['adapterId','operation']);
        if (groupOn('applications') && capOn('launchApplications')) addSystemTool('system_manager_container_action','Manage containers through a detected Docker or Podman CLI. Supported actions: list, inspect, start, stop, restart, logs, stats, images, volumes, networks, health. Inventory/statistics actions are read-only; state changes always require native confirmation and are followed by an inspect-based state verification. Container names/IDs are validated and state-changing operations always require native confirmation. Never pass arbitrary command strings.',{runtime:{type:'string',enum:['auto','docker','podman']},action:{type:'string',enum:['list','inspect','start','stop','restart','logs','stats','images','volumes','networks','health']},container:{type:'string',maxLength:128}},['action']);
        if (groupOn('applications') && capOn('openTargets')) addSystemTool('system_manager_open_target','Ask the Windows default handler to open an existing fully-qualified file/folder path or HTTPS URL. This does NOT verify which application opened, whether a window appeared or received focus, or whether a URL navigated. Use only when the user requests the default handler or has not named an application. If the user names a browser/application, discover it and pass the URL as an argument to system_manager_launch_application instead. A fresh user request always requires a fresh action; never reuse a previous turn result. Requires approval unless explicitly allowed.',{target:{type:'string',maxLength:4096}},['target']);
        if (groupOn('processes') && capOn('listProcesses')) addSystemTool('system_manager_list_processes','List running Windows processes with parent PID, working/private memory, and—when inspection is enabled—CPU time, threads, handles, priority, responsiveness, executable path and start time.',{query:{type:'string',maxLength:120}});
        if ((groupOn('processes') && capOn('listProcesses')) || (groupOn('diagnostics') && capOn('networkInformation'))) addSystemTool('system_manager_find_port_owner','Find the process listening on or using one specific local TCP/UDP port. Use this targeted tool for port-conflict questions instead of system_manager_diagnostics or a full driver/system inventory. Returns local endpoint, state, PID and process name; executable path/start time where inspection is enabled. Read-only; never stops or changes the process.',{port:{type:'integer',minimum:1,maximum:65535},protocol:{type:'string',enum:['tcp','udp'] }},['port','protocol']);
        if (groupOn('processes') && capOn('terminateProcesses')) addSystemTool('system_manager_close_process','Request a graceful close of one process with an accessible main window. Verifies process identity against PID, name, executable path and start time; always asks for confirmation; never force-terminates. If it remains running, report that accurately.',{processId:{type:'integer',minimum:1},expectedName:{type:'string'},expectedPath:{type:'string'},expectedStartedAtUtc:{type:'string'}},['processId','expectedName','expectedStartedAtUtc']);
        if (groupOn('processes') && capOn('terminateProcesses')) addSystemTool('system_manager_terminate_process','Terminate one process by PID after showing its identity and receiving fresh mandatory user confirmation. Never use for multiple processes.',{processId:{type:'integer',minimum:1},expectedName:{type:'string'},expectedPath:{type:'string'},expectedStartedAtUtc:{type:'string'}},['processId','expectedName','expectedStartedAtUtc']);
        if (groupOn('diagnostics') && ['systemInformation','environmentInformation','serviceInformation','networkInformation'].some(capOn)) addSystemTool('system_manager_diagnostics','Read enabled broad Windows operating-system, runtime, service-status, environment, hardware/driver and network diagnostics. This returns an inventory, not a targeted port lookup. For a specific TCP/UDP port or port conflict, use system_manager_find_port_owner instead. Only individually enabled categories are returned.',{});
        if (groupOn('diagnostics') && capOn('eventLogInformation')) addSystemTool('system_manager_read_event_log','Investigate a bounded time window in the Application, System or Setup Windows Event Log. Supports an optional exact Event ID and text filter. Maximum 200 results; messages are truncated. Security and custom logs are not exposed.',{log_name:{type:'string',enum:['Application','System','Setup']},hours:{type:'integer',minimum:1,maximum:720},max_events:{type:'integer',minimum:1,maximum:200},event_id:{type:'integer',minimum:0,maximum:65535},query:{type:'string',maxLength:120}},['log_name']);
        if (groupOn('diagnostics') && capOn('crashInvestigation')) addSystemTool('system_manager_investigate_crashes','Correlate recent Application Error (1000), Windows Error Reporting (1001), .NET Runtime (1026) and Service Control Manager (7031/7034) events. Returns bounded evidence and recurring signatures; it cannot prove root cause.',{days:{type:'integer',minimum:1,maximum:30},max_events:{type:'integer',minimum:1,maximum:200}});
        if (groupOn('diagnostics') && capOn('resourceMonitoring')) addSystemTool('system_manager_resource_monitor','Sample machine CPU, physical memory, per-process CPU/working set/private memory, and supported physical-disk I/O for a finite period. Maximum duration 60 seconds; interval 1–10 seconds. Unsupported counters are reported unavailable. This is a one-shot read-only sample, not a persistent background monitor.',{duration_seconds:{type:'integer',minimum:1,maximum:60},interval_seconds:{type:'integer',minimum:1,maximum:10}});
        if (groupOn('diagnostics') && ['systemInformation','serviceInformation','networkInformation','eventLogInformation','crashInvestigation','resourceMonitoring','storageHealth'].some(capOn)) addSystemTool('system_manager_health_report','Generate an on-demand evidence-based Windows health report using only individually enabled System Manager categories. Correlates service failures, application crashes, Windows events, CPU/memory/disk pressure, process hotspots and active network connections. Compares the latest on-demand summary with the previous snapshot only when the separate local health-history opt-in is enabled. No continuous monitoring, root-cause assertion, external probe, port scan or automatic remediation.',{days:{type:'integer',minimum:1,maximum:30},duration_seconds:{type:'integer',minimum:1,maximum:15}});
        if (groupOn('diagnostics') && (capOn('scheduledTaskInformation') || capOn('scheduledTaskManagement'))) {
          const taskActions=[]; if(capOn('scheduledTaskInformation')) taskActions.push('list'); if(capOn('scheduledTaskManagement')) taskActions.push('enable','disable','start','stop');
          addSystemTool('system_manager_scheduled_tasks','List Scheduled Tasks or, when separately enabled, enable/disable/start/stop one exact task. State changes always require a fresh native confirmation and a verified post-action state. No task creation, deletion, trigger editing or command changes are supported. Use the exact taskName and taskPath returned by inventory.',{action:{type:'string',enum:taskActions},query:{type:'string',maxLength:120},max_results:{type:'integer',minimum:1,maximum:200},task_name:{type:'string',maxLength:260},task_path:{type:'string',maxLength:260}},['action']);
        }
        if (groupOn('diagnostics') && capOn('storageHealth')) addSystemTool('system_manager_storage_health','Inspect physical disk health, controller-reported reliability counters, temperatures/wear when supported, and volume capacity/health. Missing SMART data is reported as unavailable, never healthy. Read-only; no repair or surface scan.',{});
        if (groupOn('diagnostics') && capOn('securityPosture')) addSystemTool('system_manager_security_posture','Read a Windows security posture snapshot: Defender, Firewall profiles, BitLocker system volume, Secure Boot, TPM and UAC. Reports unavailable controls explicitly. This is not a compliance certification or malware scan.',{});
        if (groupOn('diagnostics') && capOn('targetedNetworkDiagnostics')) addSystemTool('system_manager_targeted_network_diagnostics','Resolve one hostname/IP, inspect Windows route selection when available, and optionally attempt a bounded TCP connection to one port. DNS/route checks are read-only; TCP probes require fresh native confirmation. Reports attempted resolved addresses; no scanning or port ranges.',{host:{type:'string',minLength:1,maxLength:253},port:{type:'integer',minimum:1,maximum:65535},timeout_seconds:{type:'integer',minimum:1,maximum:10}},['host']);
        if (groupOn('diagnostics') && capOn('serviceInformation')) addSystemTool('system_manager_service_action','List Windows services as structured, alphabetically ordered pages, or inspect startup mode, declared dependencies, dependent services, failure/recovery actions and trigger configuration. For action=list, use limit (1–100), offset, optional query (matches service name, display name, executable path or verified signer), and optional publisher=microsoft|non_microsoft|unknown. Follow nextOffset while hasMore=true before claiming the inventory is complete. non_microsoft includes only binaries with a valid third-party Authenticode signature; unsigned, invalid, inaccessible or unverifiable publisher evidence is unknown, not non-Microsoft. Use exact service names for inspect/config/dependents/dependencies and state changes. Start/stop/restart always require native confirmation and verified final-state checks.',{action:{type:'string',enum:['list','inspect','config','dependents','dependencies','start','stop','restart']},service:{type:'string',maxLength:128},query:{type:'string',maxLength:120},publisher:{type:'string',enum:['microsoft','non_microsoft','unknown']},limit:{type:'integer',minimum:1,maximum:100},offset:{type:'integer',minimum:0,maximum:100000}},['action']);
      }
      // Do not offer web_search when it cannot work: this prevents misleading SearXNG setup errors.
      if (getConfiguredSearchEndpoint()) tools.push(
        { type: 'function', function: { name: 'web_search', description: 'Search the web for a topic or question when the user has not supplied a specific URL. Use this for discovery, not for opening a known URL.', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false } } },
        { type: 'function', function: { name: 'research_topic', description: 'Run a bounded multi-query web investigation through the configured SearXNG instance. Provide up to 6 distinct subquestions/queries; results are deduplicated by URL. Search snippets are discovery leads and must be opened with fetch_webpage or page_to_markdown before citing.', parameters: { type: 'object', properties: { queries: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 6 }, max_results_per_query: { type: 'integer' } }, required: ['queries'], additionalProperties: false } } }
      );
      tools.push(
        { type: 'function', function: { name: 'extract_links', description: 'Extract HTTP/HTTPS links from a web page. This is not a recursive crawl.', parameters: { type: 'object', properties: { url: { type: 'string' }, max_links: { type: 'integer' } }, required: ['url'], additionalProperties: false } } },
        { type: 'function', function: { name: 'extract_metadata', description: 'Extract page title, description, canonical URL, Open Graph, and selected meta tags.', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'], additionalProperties: false } } },
        { type: 'function', function: { name: 'extract_tables', description: 'Extract bounded HTML tables from a web page as headers and row arrays.', parameters: { type: 'object', properties: { url: { type: 'string' }, max_tables: { type: 'integer' }, max_rows: { type: 'integer' } }, required: ['url'], additionalProperties: false } } },
        { type: 'function', function: { name: 'read_sitemap', description: 'Traverse a sitemap.xml or sitemap index recursively on the same hostname, deduplicate URLs, and optionally search URL/last-modified metadata. Bounded to 20 sitemap documents and 2,000 URLs.', parameters: { type: 'object', properties: { url: { type: 'string' }, query: { type: 'string' }, max_urls: { type: 'integer' }, max_sitemaps: { type: 'integer' } }, required: ['url'], additionalProperties: false } } },
        { type: 'function', function: { name: 'read_rss_feed', description: 'Read a public RSS or Atom feed and return recent items.', parameters: { type: 'object', properties: { url: { type: 'string' }, max_items: { type: 'integer' } }, required: ['url'], additionalProperties: false } } },
        { type: 'function', function: { name: 'page_to_markdown', description: 'Fetch a public webpage and return clean readable Markdown with title, publication metadata when available, and retrieval route. Uses browser fetch first, then the configured external Reader fallback for public pages when browser access is blocked. Does not save a file.', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'], additionalProperties: false } } },
        { type: 'function', function: { name: 'check_links', description: 'Read a webpage, extract a bounded set of links, and check their HTTP reachability. Cross-origin/CORS failures are reported as unverified, not broken. Maximum 30 links.', parameters: { type: 'object', properties: { url: { type: 'string' }, max_links: { type: 'integer' } }, required: ['url'], additionalProperties: false } } },
        { type: 'function', function: { name: 'compare_webpages', description: 'Fetch two webpages and compare their readable text. Returns metadata, overlapping text, and bounded lines unique to each page; this is a textual comparison, not a claim of semantic equivalence.', parameters: { type: 'object', properties: { url_a: { type: 'string' }, url_b: { type: 'string' }, max_lines: { type: 'integer' } }, required: ['url_a','url_b'], additionalProperties: false } } },
        { type: 'function', function: { name: 'crawl_website', description: 'Crawl a website breadth-first from one URL, same-origin only, with bounded depth and page count. Obeys Deep Research domain and page budgets when used there. Maximum 20 pages and depth 3.', parameters: { type: 'object', properties: { url: { type: 'string' }, max_pages: { type: 'integer' }, max_depth: { type: 'integer' } }, required: ['url'], additionalProperties: false } } }
      );
      // Everything added from this point belongs to the selected-workspace tool group.
      // The marker is non-enumerable so provider adapters never serialize it into API schemas.
      const workspaceToolStart = tools.length;
      // Ask for folder access through a themed in-app card; the actual folder picker remains OS-provided.
      if (!agentDirectoryHandle && !folderAccessDeclinedForRun) {
        tools.push({ type: 'function', function: { name: 'request_folder_access', description: 'Ask the user to choose a workspace folder before any local file operation. This opens a styled in-chat request; the user must click Choose folder. Call this when the user asks you to create, read, save, or download local files and no folder is selected.', parameters: { type: 'object', properties: {}, additionalProperties: false } } });
      } else {
        tools.push(
          { type: 'function', function: { name: 'list_files', description: 'List up to 300 files and folders inside the selected workspace folder. Paths are relative to the selected workspace; do not prefix the workspace folder name. Returns items, directoryEntriesScanned, and truncated; stops scanning after 10,000 directory entries.', parameters: { type: 'object', properties: { path: { type: 'string', description: 'Relative folder path; empty means the selected folder root.' } }, additionalProperties: false } } },
          { type: 'function', function: { name: 'read_file', description: 'Read a UTF-8 text file inside the user-selected task folder. Use paths returned by project_overview/list_files as-is; they are relative to the selected workspace. Do not prefix the workspace folder name or repository parent.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } } },
          { type: 'function', function: { name: 'create_file', description: 'Create a new UTF-8 text file inside the selected task folder. Never overwrite an existing file.', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'], additionalProperties: false } } },
          { type: 'function', function: { name: 'download_webpage', description: 'Download a specific HTTP or HTTPS webpage and save it as a file in the selected folder. It uses browser fetch first, then the configured external Reader fallback when browser access is blocked; the fallback saves a Markdown snapshot. Use this when the user says download, save, or export a page locally; do not merely call fetch_webpage. Never overwrite an existing file.', parameters: { type: 'object', properties: { url: { type: 'string', description: 'Exact URL to download.' }, filename: { type: 'string', description: 'Optional filename, without a directory path.' } }, required: ['url'], additionalProperties: false } } },
        );
      }
      if (agentDirectoryHandle) tools.push(
        { type: 'function', function: { name: 'search_files', description: 'Search file names and optionally UTF-8 file contents in the selected workspace. Bounded by depth, result count, 2,500 scanned files, 10,000 directory entries, 512 KB per content-search file, and 10 MB cumulative content reads. Skips common dependency, build, cache, and backup directories; reports when a scan is truncated.', parameters: { type: 'object', properties: { query: { type: 'string' }, search_content: { type: 'boolean' }, max_depth: { type: 'integer' }, max_results: { type: 'integer' } }, required: ['query'], additionalProperties: false } } },
        { type: 'function', function: { name: 'file_info', description: 'Get file size, MIME type, last modified time, and name for a workspace file.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } } },
        { type: 'function', function: { name: 'edit_file', description: 'Replace the full UTF-8 text contents of an existing workspace file. Requires explicit approval and automatically saves the previous contents in .runmind-backups so the change can be restored.', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path','content'], additionalProperties: false } } },
        { type: 'function', function: { name: 'edit_files', description: 'Apply a coordinated multi-file edit to 2–20 existing UTF-8 workspace files. Requires one explicit approval, verifies every original file has not changed, creates a recovery backup for every file before writing, and attempts rollback if a write fails. Writes are sequential rather than filesystem-atomic; inspect the returned changed paths, backups, and rollback status.', parameters: { type: 'object', properties: { files: { type: 'array', minItems: 2, maxItems: 20, items: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path','content'], additionalProperties: false } } }, required: ['files'], additionalProperties: false } } },
        { type: 'function', function: { name: 'restore_file_backup', description: 'Restore a file from a backup returned by edit_file or delete_file. Requires explicit approval; if the destination exists, its current contents are first saved as another recovery point.', parameters: { type: 'object', properties: { backup_path: { type: 'string' }, path: { type: 'string' } }, required: ['backup_path','path'], additionalProperties: false } } },
        { type: 'function', function: { name: 'delete_file', description: 'Delete one file inside the selected workspace after approval. An automatic backup is created first.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } } },
        { type: 'function', function: { name: 'create_folder', description: 'Create a new folder inside the selected workspace. Requires approval.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } } },
        { type: 'function', function: { name: 'copy_file', description: 'Copy a file within the selected workspace to a new path. Destination must not exist. Requires approval.', parameters: { type: 'object', properties: { source: { type: 'string' }, destination: { type: 'string' } }, required: ['source','destination'], additionalProperties: false } } },
        { type: 'function', function: { name: 'move_file', description: 'Move a file within the selected workspace. Destination must not exist. Requires approval.', parameters: { type: 'object', properties: { source: { type: 'string' }, destination: { type: 'string' } }, required: ['source','destination'], additionalProperties: false } } },
        { type: 'function', function: { name: 'rename_file', description: 'Rename a file within its current folder. New name must not exist. Requires approval.', parameters: { type: 'object', properties: { path: { type: 'string' }, new_name: { type: 'string' } }, required: ['path','new_name'], additionalProperties: false } } },
        { type: 'function', function: { name: 'checksum_file', description: 'Calculate the SHA-256 checksum of a workspace file.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } } },
        { type: 'function', function: { name: 'compare_files', description: 'Compare two UTF-8 text files and report whether they differ and the first differing line.', parameters: { type: 'object', properties: { path_a: { type: 'string' }, path_b: { type: 'string' } }, required: ['path_a','path_b'], additionalProperties: false } } },
        { type: 'function', function: { name: 'project_overview', description: 'Create a bounded overview of files and folders in the selected project workspace. Skips common dependency, build, cache, and backup directories; scans at most 2,500 files, 10,000 directory entries, and the configured result limit; reports truncation.', parameters: { type: 'object', properties: { max_depth: { type: 'integer' }, max_results: { type: 'integer' } }, additionalProperties: false } } },
        { type: 'function', function: { name: 'project_index', description: 'Build or incrementally refresh the persistent local project index. Reads bounded text source and manifest files only; excludes secrets, binaries, dependencies, generated output, and common caches. Stores the index locally in this workspace context; indexing is explicit and reports scan limits.', parameters: { type: 'object', properties: { force: { type: 'boolean' } }, additionalProperties: false } } },
        { type: 'function', function: { name: 'project_search', description: 'Search the persistent project index for paths, source text, imports, and supported language symbols. Build or refresh the index first when missing or stale.', parameters: { type: 'object', properties: { query: { type: 'string' }, kind: { type: 'string', enum: ['all','content','symbols'] }, limit: { type: 'integer' } }, required: ['query'], additionalProperties: false } } },
        { type: 'function', function: { name: 'project_index_overview', description: 'Summarize the persistent project index: files, languages, frameworks, dependency manifests, detected package managers/lockfiles, local import relationships, and statically discovered build/test/quality targets plus CI workflow topology. Commands and workflow links are inferred from declarations; none are executed.', parameters: { type: 'object', properties: {}, additionalProperties: false } } },
        { type: 'function', function: { name: 'project_understanding', description: 'Build an evidence-based architecture map from the persistent index: module boundaries, package/HTML entry-point candidates, import direction, high-coupling modules, cycles, unresolved imports, parser coverage, and build/test/CI topology from indexed project manifests and workflow files. Build/test commands are static suggestions, not execution results. Language-aware analysis is limited to JavaScript, TypeScript, JSX/TSX, HTML and CSS.', parameters: { type: 'object', properties: {}, additionalProperties: false } } },
        { type: 'function', function: { name: 'project_diagnostics', description: 'Run static Project Diagnostics for malformed manifests, package-manager/lockfile conflicts, declared scripts, tooling configuration, JavaScript/TypeScript test discovery, parser errors, unresolved imports, cycles and partial indexing. Does not probe installed tools or execute builds/tests/audits.', parameters: { type: 'object', properties: {}, additionalProperties: false } } },
        { type: 'function', function: { name: 'verify_project_findings', description: 'Deterministically re-check supported Project Diagnostics rule IDs against current indexed project facts, and validate submitted evidence paths, line ranges and exact quotes. Unknown rule IDs remain unverified. Evidence matching does not prove a natural-language claim, runtime behavior, causation or exploitability. Read-only; does not execute code.', parameters: { type: 'object', properties: { findings: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'object', properties: { rule_id: { type: 'string', maxLength: 100, description: 'Optional exact supported Project Diagnostics rule ID. Unknown IDs are not evaluated.' }, title: { type: 'string', maxLength: 240 }, claim: { type: 'string', minLength: 1, maxLength: 1200 }, evidence: { type: 'array', maxItems: 12, items: { type: 'object', properties: { path: { type: 'string', maxLength: 500 }, line_start: { type: 'integer', minimum: 1 }, line_end: { type: 'integer', minimum: 1 }, quote: { type: 'string', maxLength: 1000 } }, required: ['path'], additionalProperties: false } } }, required: ['claim'], additionalProperties: false } } }, required: ['findings'], additionalProperties: false } } },
        { type: 'function', function: { name: 'project_mission_control', description: 'Generate a structured Project Mission Control report with prioritized actions, index freshness/completeness, architecture coverage and hotspots, detailed static diagnostics, release criteria, explicit unverified gates and optional JS/TS test impact for supplied workspace-relative changed_paths. An index older than five minutes is incrementally refreshed when possible. Does not infer Git changes or execute commands.', parameters: { type: 'object', properties: { changed_paths: { type: 'array', items: { type: 'string' }, maxItems: 100 } }, additionalProperties: false } } },
        { type: 'function', function: { name: 'project_test_impact', description: 'Analyze which indexed JavaScript/TypeScript tests may be affected by one or more workspace-relative changed_paths using reverse import dependencies and explicitly labeled filename heuristics. Analysis only; never runs tests.', parameters: { type: 'object', properties: { changed_paths: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 100 } }, required: ['changed_paths'], additionalProperties: false } } },
        { type: 'function', function: { name: 'project_change_impact', description: 'Perform Change Impact Explorer v2. With no changed_paths, automatically inspects the selected Git working tree (staged, unstaged, renamed/deleted and untracked paths) after fresh Git-read approval. Optionally compare a local base_ref against HEAD plus current working-tree changes. With explicit changed_paths, analyzes only those workspace-relative paths. Uses AST declaration ranges and TypeScript checker references to infer changed symbols from unified diff hunks, reverse import dependencies, package/HTML entry points, HTML/CSS/SVG/JS asset references, deleted-module import candidates, dynamic dependency signals, test candidates and optional Istanbul/LCOV changed-line coverage. Reports blast radius, evidence-based risk exposure, confidence/completeness and limitations. Static analysis never claims to prove dynamic runtime dependencies; it does not modify files or execute tests.', parameters: { type: 'object', properties: { source: { type: 'string', enum: ['explicit','git-working-tree','git-branch'] }, changed_paths: { type: 'array', items: { type: 'string' }, maxItems: 1000 }, changed_symbols: { type: 'array', maxItems: 100, items: { type: 'object', properties: { path: { type: 'string' }, name: { type: 'string' } }, required: ['path','name'], additionalProperties: false } }, base_ref: { type: 'string', maxLength: 160, description: 'Optional existing local Git branch/tag/ref used for a three-dot comparison against HEAD. No fetch is performed.' }, max_results: { type: 'integer', minimum: 1, maximum: 500 } }, additionalProperties: false } } },
        { type: 'function', function: { name: 'project_release_readiness', description: 'Assess static release readiness from version metadata, changelog/README, CI configuration, test discovery, package-manager consistency, build/test scripts and diagnostics. Does not inspect Git status or run builds/tests/audits/publishing.', parameters: { type: 'object', properties: {}, additionalProperties: false } } },
        { type: 'function', function: { name: 'project_development_review', description: 'Create a Git-aware development review from the selected repository: staged and unstaged diffs, untracked paths, conflicts, whitespace findings, architecture/import impact, affected tests and asset consumers. Requires the current canonical workspace to be selected as the Git repository. Read-only; does not modify files or run tests.', parameters: { type: 'object', properties: { max_diff_chars: { type: 'integer', minimum: 1000, maximum: 100000 } }, additionalProperties: false } } },
        { type: 'function', function: { name: 'project_code_review_context', description: 'Prepare a bounded, evidence-backed local Code Review dossier from the current Git working tree. Reads staged/unstaged diffs, changed and untracked paths, conflicts, the current Project Intelligence index, related source context, change impact, and build/test recommendations. Diff preview is limited to 5,000–10,000 characters; inspect relevant changed files with read_file rather than requesting a larger payload. Captures bounded SHA-256 hashes of changed workspace files so interrupted reviews can resume only when the snapshot still matches. Requires fresh Git-read approval. It does not modify files or execute commands.', parameters: { type: 'object', properties: { max_diff_chars: { type: 'integer', minimum: 5000, maximum: 10000 }, resume_review_id: { type: 'string', minLength: 8, maxLength: 100 } }, additionalProperties: false } } },
        { type: 'function', function: { name: 'project_remote_code_review_context', description: 'Fetch a read-only GitHub.com pull request or GitLab.com merge request using a token saved in Windows Credential Manager. Returns remote metadata and bounded changed-file patches, and retrieves auxiliary project context from the selected local workspace. The local checkout may not match the remote head; the remote patch is authoritative. Can resume a saved review only if the remote head SHA and local index revision are unchanged. Always requests fresh Git-remote approval. Does not publish comments or modify Git.', parameters: { type: 'object', properties: { url: { type: 'string', minLength: 20, maxLength: 2048 }, resume_review_id: { type: 'string', minLength: 8, maxLength: 100 } }, required: ['url'], additionalProperties: false } } },
        { type: 'function', function: { name: 'update_project_code_review_progress', description: 'Persist a bounded stage/progress update for the exact active Code Review session. Use during long review workflows and mark interrupted work explicitly. Local metadata only; does not execute tools or publish anything.', parameters: { type: 'object', properties: { review_id: { type: 'string', minLength: 8, maxLength: 100 }, stage: { type: 'string', enum: ['context','analysis','verification','saving','interrupted','retrying'] }, progress: { type: 'integer', minimum: 0, maximum: 100 }, message: { type: 'string', maxLength: 500 } }, required: ['review_id','stage','progress'], additionalProperties: false } } },
        { type: 'function', function: { name: 'publish_project_code_review', description: 'Publish an existing saved Code Review as a GitHub pull-request issue comment or GitLab merge-request note. Requires an exact saved remote review and a fresh approval every time. The user must explicitly request publication; never publish automatically after a review.', parameters: { type: 'object', properties: { review_id: { type: 'string', minLength: 8, maxLength: 100 } }, required: ['review_id'], additionalProperties: false } } },
        { type: 'function', function: { name: 'submit_project_code_review', description: 'Save the completed AI Code Review against an exact review_id returned by project_code_review_context. Normalizes, deduplicates and severity-sorts up to 50 findings, checks their evidence references through the independent verifier, and stores a local review history record. Natural-language claims remain unverified unless an exact supported deterministic rule ID applies; evidence matches do not prove the claim. Does not modify project files or Git.', parameters: { type: 'object', properties: { review_id: { type: 'string', minLength: 8, maxLength: 100 }, summary: { type: 'string', maxLength: 3000 }, assessment: { type: 'string', enum: ['safe','concerns','blocked','incomplete'] }, findings: { type: 'array', maxItems: 50, items: { type: 'object', properties: { severity: { type: 'string', enum: ['critical','high','medium','low','info'] }, category: { type: 'string', maxLength: 80 }, title: { type: 'string', minLength: 1, maxLength: 240 }, claim: { type: 'string', minLength: 1, maxLength: 1200 }, impact: { type: 'string', maxLength: 1000 }, recommendation: { type: 'string', maxLength: 1200 }, path: { type: 'string', maxLength: 500 }, line_start: { type: 'integer', minimum: 1 }, line_end: { type: 'integer', minimum: 1 }, confidence: { type: 'string', enum: ['high','medium','low'] }, rule_id: { type: 'string', maxLength: 100 }, evidence: { type: 'array', maxItems: 12, items: { type: 'object', properties: { path: { type: 'string', maxLength: 500 }, line_start: { type: 'integer', minimum: 1 }, line_end: { type: 'integer', minimum: 1 }, quote: { type: 'string', maxLength: 1000 } }, required: ['path'], additionalProperties: false } } }, required: ['severity','title','claim'], additionalProperties: false } }, recommendations: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 500 } } }, required: ['review_id','summary','findings'], additionalProperties: false } } },
        { type: 'function', function: { name: 'project_build_test_intelligence', description: 'Analyze discovered build/test/quality targets, package scripts, CI workflow links, test files, toolchain signals and recorded run history. Optionally supply workspace-relative changed_paths to receive scoped test/quality/build recommendations with confidence, evidence and exact target IDs. Without changed_paths RunMind may request read-only Git approval to inspect the current working tree. This analysis never executes commands or invents remote CI status.', parameters: { type: 'object', properties: { changed_paths: { type: 'array', maxItems: 1000, items: { type: 'string', maxLength: 1000 } }, include_git_changes: { type: 'boolean', description: 'When changed_paths are omitted, allow RunMind to ask for read-only Git status approval and derive changes from the current working tree. Defaults to true.' }, ci_results: { type: 'array', maxItems: 100, items: { type: 'object', properties: { suite: { type: 'string', maxLength: 120 }, script: { type: 'string', maxLength: 120 }, status: { type: 'string', maxLength: 40 }, run_id: { type: 'string', maxLength: 120 }, completed_at: { type: 'string', maxLength: 40 } }, additionalProperties: false } } }, additionalProperties: false } } },
        { type: 'function', function: { name: 'project_run_build_test_target', description: 'Execute one exact build, test or quality target returned by project_build_test_intelligence. Accepts only its target_id, not a free-form command. Uses the declared package script or a fixed allowlisted native invocation, shows the exact command and working directory, and always requires fresh approval. Build/test systems may execute project code, download dependencies or access configured package sources. Records a redacted local result summary; never installs or updates tools/dependencies itself.', parameters: { type: 'object', properties: { target_id: { type: 'string', minLength: 1, maxLength: 1200 }, timeout_seconds: { type: 'integer', minimum: 1, maximum: 900 } }, required: ['target_id'], additionalProperties: false } } },
        { type: 'function', function: { name: 'project_dependency_health', description: 'Inspect JavaScript package manifests and lockfiles for dependency inconsistencies. The audit action checks known vulnerabilities and outdated packages against configured package-manager advisory and registry sources; it always requires fresh approval and does not install or update packages.', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['inspect','audit'] }, timeout_seconds: { type: 'integer', minimum: 15, maximum: 180 } }, additionalProperties: false } } },
        { type: 'function', function: { name: 'project_environment_check', description: 'Run an approved, fixed read-only Windows environment probe for Node.js, npm, pnpm, Yarn, Bun and Git versions, then compare observations with the project declarations. No installation, updates or repairs.', parameters: { type: 'object', properties: { timeout_seconds: { type: 'integer', minimum: 5, maximum: 60 } }, additionalProperties: false } } },
        { type: 'function', function: { name: 'project_run_script', description: 'Run one exact script declared in a selected package.json using its detected package manager. Shows the exact package/script/working directory/timeout and requires fresh approval. Records a redacted local result summary for repeat-failure and flakiness analysis; build/test scripts execute project code and may have side effects.', parameters: { type: 'object', properties: { package_path: { type: 'string', maxLength: 500, description: 'Workspace-relative directory containing package.json; empty selects the root.' }, script: { type: 'string', maxLength: 100 }, timeout_seconds: { type: 'integer', minimum: 1, maximum: 900 } }, required: ['script'], additionalProperties: false } } },
        { type: 'function', function: { name: 'project_session_memory', description: 'Read the local cross-session project memory or remember one explicit project decision. Memory is keyed by a SHA-256 fingerprint of the selected native workspace path. Recording a decision requires approval; no source code or full logs are stored.', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['read','remember_decision'] }, title: { type: 'string', maxLength: 160 }, detail: { type: 'string', maxLength: 900 } }, required: ['action'], additionalProperties: false } } },
        { type: 'function', function: { name: 'project_agent_change_audit', description: 'Compare current Git changes with paths RunMind explicitly recorded as Agent-owned, including pre-write baseline evidence and backup paths. Reports other changes separately and does not restore or modify files.', parameters: { type: 'object', properties: {}, additionalProperties: false } } },
        { type: 'function', function: { name: 'project_symbol_graph', description: 'Inspect JavaScript AST declarations, lexical references and calls; TypeScript compiler-API syntax and bounded project-wide checker references across JS/JSX/TS/TSX; resolved module bindings, package aliases, external dependencies and circular dependencies. Optionally filter by workspace-relative path or symbol name.', parameters: { type: 'object', properties: { path: { type: 'string' }, name: { type: 'string' }, limit: { type: 'integer' } }, additionalProperties: false } } },
        { type: 'function', function: { name: 'javascript_refactor', description: 'Prepare preview-first AST refactoring. Actions: rename-symbol, organize-imports, extract-function for .js/.mjs/.cjs, or rename-public-api for a statically resolved named export across JavaScript/JSX/TypeScript/TSX importers. Public API rename returns every changed file and preserves importer local names with aliases. apply=true uses the existing approved single/multi-file edit path with recovery backups and concurrent-change checks.', parameters: { type: 'object', properties: { path: { type: 'string' }, action: { type: 'string', enum: ['rename-symbol','organize-imports','extract-function','rename-public-api'] }, old_name: { type: 'string' }, new_name: { type: 'string' }, function_name: { type: 'string' }, declaration_start: { type: 'integer' }, selection_start: { type: 'integer' }, selection_end: { type: 'integer' }, apply: { type: 'boolean' } }, required: ['path','action'], additionalProperties: false } } },
        { type: 'function', function: { name: 'node_resolve_modules', description: 'Use the installed Node.js runtime to resolve one or more module specifiers from an existing workspace importer using both CommonJS createRequire().resolve() and ESM import.meta.resolve(). Requires the same project folder to be selected as the native workspace and fresh approval. Executes a fixed resolver script; it does not import or execute target modules.', parameters: { type: 'object', properties: { path: { type: 'string' }, specifiers: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 100 } }, required: ['path','specifiers'], additionalProperties: false } } },
        { type: 'function', function: { name: 'project_validate', description: 'Run bounded static project validation: parse JSON/XML manifests, inspect project structure, detect npm/pnpm/Yarn/Bun lockfiles, derive declared package scripts and suggested commands, summarize heuristic local import relationships, and discover JavaScript/TypeScript test files. Does not execute build, lint, or test commands.', parameters: { type: 'object', properties: { max_manifests: { type: 'integer' } }, additionalProperties: false } } },
        { type: 'function', function: { name: 'validate_json', description: 'Parse and validate a UTF-8 JSON file, reporting its top-level type and basic structure. path may be a workspace-relative path or the exact filename of a file attached to this conversation.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } } },
        { type: 'function', function: { name: 'validate_json_schema', description: 'Validate a JSON data file against a JSON Schema. data_path and schema_path may refer to workspace-relative paths or exact attached filenames. Provide either schema_path or schema (an inline schema object). Supports local $ref, types, properties, required, arrays, numeric/string constraints, formats, and logical combinators; reports exact JSON paths.', parameters: { type: 'object', properties: { data_path: { type: 'string' }, schema_path: { type: 'string' }, schema: { type: 'object', additionalProperties: true } }, required: ['data_path'], additionalProperties: false } } },
        { type: 'function', function: { name: 'read_pdf', description: 'Read a PDF in the workspace or attached to this conversation (up to 25 MB). Uses PDF.js for Unicode-aware text extraction and automatically OCRs pages with missing, suspicious, or unreadable text using the languages selected in PDF OCR settings. path may be the exact attached filename. Reports OCR pages and low-confidence pages; language detection is not automatic.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } } },
        { type: 'function', function: { name: 'inspect_archive', description: 'Inspect a ZIP archive in the workspace or attached to this conversation without extracting it. path may be the exact attached filename. Reports entries, sizes, compression, encryption, and safety-limit violations. Supports standard ZIP and deflate entries, not ZIP64 or multi-disk archives.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } } },
        { type: 'function', function: { name: 'extract_archive', description: 'Extract a ZIP archive from the workspace or conversation attachments into a NEW workspace folder after approval. path may be the exact attached filename; destination is a workspace-relative folder. Rejects path traversal, symlinks, encrypted entries, unsupported compression, duplicates, and oversized archives. Existing destination folders are never overwritten.', parameters: { type: 'object', properties: { path: { type: 'string' }, destination: { type: 'string' } }, required: ['path','destination'], additionalProperties: false } } },
        { type: 'function', function: { name: 'infer_dataset_schema', description: 'Infer CSV column types, nullability, uniqueness, and samples using up to 10,000 rows. The result is heuristic and should be reviewed.', parameters: { type: 'object', properties: { path: { type: 'string' }, delimiter: { type: 'string' } }, required: ['path'], additionalProperties: false } } },
        { type: 'function', function: { name: 'join_datasets', description: 'Join two CSV files by selected key columns using inner, left, or full join. Requires approval; aggregate inputs are limited to 20 MB, output to 50 MB / 100,000 rows, and join loops support cancellation.', parameters: { type: 'object', properties: { path_a: { type: 'string' }, path_b: { type: 'string' }, key_a: { type: 'string' }, key_b: { type: 'string' }, join_type: { type: 'string', enum: ['inner','left','full'] }, destination: { type: 'string' }, delimiter: { type: 'string' }, delimiter_a: { type: 'string' }, delimiter_b: { type: 'string' } }, required: ['path_a','path_b','key_a','key_b','destination'], additionalProperties: false } } },
        { type: 'function', function: { name: 'transform_json', description: 'Transform JSON without changing the source: pretty, minify, sort_keys, pick_fields, omit_fields, rename_keys, flatten, unflatten, filter_array, or map_values. Advanced modes use fields, mapping, separator, array_path, field, operator, value, values, or operation as appropriate. Optionally save to a new destination after approval.', parameters: { type: 'object', properties: { path: { type: 'string' }, mode: { type: 'string', enum: ['pretty','minify','sort_keys','pick_fields','omit_fields','rename_keys','flatten','unflatten','filter_array','map_values'] }, fields: { type: 'array', items: { type: 'string' } }, mapping: { type: 'object', additionalProperties: { type: 'string' } }, separator: { type: 'string' }, array_path: { type: 'string' }, field: { type: 'string' }, operator: { type: 'string', enum: ['equals','not_equals','contains','gt','gte','lt','lte','empty','not_empty','one_of'] }, value: {}, values: { type: 'array', items: {} }, operation: { type: 'string', enum: ['trim','lowercase','uppercase','to_number','to_string','null_to_empty'] }, destination: { type: 'string' } }, required: ['path','mode'], additionalProperties: false } } },
        { type: 'function', function: { name: 'analyze_csv', description: 'Analyze a CSV file: columns, row count, sample rows, and numeric summaries.', parameters: { type: 'object', properties: { path: { type: 'string' }, delimiter: { type: 'string' } }, required: ['path'], additionalProperties: false } } },
        { type: 'function', function: { name: 'filter_dataset', description: 'Filter CSV rows by a column value and save the result to a new file. Supported operators: equals, not_equals, contains, gt, gte, lt, lte, empty, not_empty.', parameters: { type: 'object', properties: { path: { type: 'string' }, destination: { type: 'string' }, column: { type: 'string' }, operator: { type: 'string', enum: ['equals','not_equals','contains','gt','gte','lt','lte','empty','not_empty'] }, value: { type: 'string' }, delimiter: { type: 'string' } }, required: ['path','destination','column','operator'], additionalProperties: false } } },
        { type: 'function', function: { name: 'deduplicate_dataset', description: 'Remove duplicate CSV rows (or rows matching selected columns) and save to a new file.', parameters: { type: 'object', properties: { path: { type: 'string' }, destination: { type: 'string' }, columns: { type: 'array', items: { type: 'string' } }, delimiter: { type: 'string' } }, required: ['path','destination'], additionalProperties: false } } },
        { type: 'function', function: { name: 'merge_csv', description: 'Append multiple CSV files with identical headers into a new CSV file. Inputs are limited to 50 MB aggregate, output to 50 MB, and data rows to 200,000.', parameters: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 20 }, destination: { type: 'string' }, delimiter: { type: 'string' } }, required: ['paths','destination'], additionalProperties: false } } },
        { type: 'function', function: { name: 'compare_datasets', description: 'Compare two CSV datasets by headers and row contents.', parameters: { type: 'object', properties: { path_a: { type: 'string' }, path_b: { type: 'string' }, delimiter: { type: 'string' } }, required: ['path_a','path_b'], additionalProperties: false } } },
        { type: 'function', function: { name: 'generate_statistics', description: 'Generate descriptive numeric statistics for columns in a CSV file.', parameters: { type: 'object', properties: { path: { type: 'string' }, delimiter: { type: 'string' } }, required: ['path'], additionalProperties: false } } },
        { type: 'function', function: { name: 'find_duplicates', description: 'Find files with identical SHA-256 content inside the selected workspace. Limited to 300 files, 10,000 directory entries, 100 MB per file, and 500 MB cumulative hashing; files are grouped by size before hashing.', parameters: { type: 'object', properties: { max_depth: { type: 'integer' }, max_files: { type: 'integer' } }, additionalProperties: false } } },
        { type: 'function', function: { name: 'compare_folders', description: 'Compare two folders by relative file paths and sizes. Scans at most 5,000 files and 10,000 directory entries per folder, skips common dependency/build/cache directories, and reports when either scan is truncated.', parameters: { type: 'object', properties: { folder_a: { type: 'string' }, folder_b: { type: 'string' }, max_depth: { type: 'integer' } }, required: ['folder_a','folder_b'], additionalProperties: false } } },
        { type: 'function', function: { name: 'create_markdown_report', description: 'Create a Markdown report file in the selected workspace after explicit approval. Existing files are not overwritten.', parameters: { type: 'object', properties: { path: { type: 'string' }, title: { type: 'string' }, summary: { type: 'string' }, include_toc: { type: 'boolean' }, content: { type: 'string' } }, required: ['path','content'], additionalProperties: false } } },
        { type: 'function', function: { name: 'create_html_report', description: 'Create a self-contained HTML report in the selected workspace after approval. Markdown content is rendered safely; a complete HTML document is retained as supplied. Optional summary and table of contents are supported.', parameters: { type: 'object', properties: { path: { type: 'string' }, title: { type: 'string' }, summary: { type: 'string' }, include_toc: { type: 'boolean' }, content: { type: 'string' } }, required: ['path','content'], additionalProperties: false } } },
        { type: 'function', function: { name: 'create_docx', description: 'Create a Microsoft Word DOCX document from bounded Markdown content. Supports headings, paragraphs, bold/italic/code, ordered and unordered lists, and simple pipe tables. Creates a new file after approval; never overwrites.', parameters: { type: 'object', properties: { path: { type: 'string' }, title: { type: 'string' }, author: { type: 'string' }, content: { type: 'string' } }, required: ['path','content'], additionalProperties: false } } },
        { type: 'function', function: { name: 'create_xlsx', description: 'Create an Excel XLSX workbook with up to 10 worksheets, header styling, frozen header rows, filters, and typed text/number/boolean cells. Provide sheets with name, headers, and rows (arrays of cell values). Strings are stored as text, never as formulas. New file only; approval required.', parameters: { type: 'object', properties: { path: { type: 'string' }, sheets: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'object', properties: { name: { type: 'string' }, headers: { type: 'array', items: { type: 'string' } }, rows: { type: 'array', items: { type: 'array', items: {} } } }, required: ['name','headers','rows'], additionalProperties: false } } }, required: ['path','sheets'], additionalProperties: false } } },
        { type: 'function', function: { name: 'create_pdf', description: 'Create a paginated text PDF from Markdown content. Supports headings, paragraphs, lists, tables rendered as text, links, and common Western European characters. Does not render embedded images or complex page layouts. New file only; approval required.', parameters: { type: 'object', properties: { path: { type: 'string' }, title: { type: 'string' }, author: { type: 'string' }, content: { type: 'string' } }, required: ['path','content'], additionalProperties: false } } },
        { type: 'function', function: { name: 'generate_qr_code', description: 'Generate an offline SVG QR code from text or a URL. Supports UTF-8 payloads up to 106 bytes (QR version 5, error correction L); use a short URL for larger content. New file only; approval required.', parameters: { type: 'object', properties: { path: { type: 'string' }, text: { type: 'string' }, foreground: { type: 'string' }, background: { type: 'string' } }, required: ['path','text'], additionalProperties: false } } },
        { type: 'function', function: { name: 'create_image_gallery', description: 'Create a standalone HTML image gallery from workspace images. The gallery references the original image files by relative path rather than embedding copies. Supports PNG, JPEG, WebP, and GIF; maximum 200 images. New file only; approval required.', parameters: { type: 'object', properties: { path: { type: 'string' }, title: { type: 'string' }, images: { type: 'array', minItems: 1, maxItems: 200, items: { type: 'object', properties: { path: { type: 'string' }, caption: { type: 'string' }, alt: { type: 'string' } }, required: ['path'], additionalProperties: false } } }, required: ['path','images'], additionalProperties: false } } },
        { type: 'function', function: { name: 'verify_artifact', description: 'Verify a workspace artifact structurally and calculate a SHA-256 digest over its exact bytes. Optionally compare against an independently supplied expected_sha256. Returns a bounded verification receipt with file size/time/type, structural checks, hash match and explicit assurance limitations. Hash identity does not prove provenance or semantic correctness.', parameters: { type: 'object', properties: { path: { type: 'string' }, format: { type: 'string', enum: ['auto','docx','xlsx','pdf','svg','html','json','csv','tsv','mermaid','markdown'] }, delimiter: { type: 'string' }, expected_sha256: { type: 'string', pattern: '^[a-fA-F0-9]{64}$' } }, required: ['path'], additionalProperties: false } } },
        { type: 'function', function: { name: 'validate_dataset', description: 'Validate a CSV or TSV dataset using required_columns, unique_columns, and per-column rules. Rules support not_empty, is_number, min, max, equals, not_equals, contains, one_of, is_email, and is_url. Returns bounded row-level issues without modifying the source.', parameters: { type: 'object', properties: { path: { type: 'string' }, delimiter: { type: 'string' }, required_columns: { type: 'array', items: { type: 'string' } }, unique_columns: { type: 'array', items: { type: 'string' } }, rules: { type: 'array', items: { type: 'object', properties: { column: { type: 'string' }, operator: { type: 'string', enum: ['not_empty','is_number','min','max','equals','not_equals','contains','one_of','is_email','is_url'] }, value: { type: 'string' }, values: { type: 'array', items: { type: 'string' } } }, required: ['column','operator'], additionalProperties: false } }, max_issues: { type: 'integer' } }, required: ['path'], additionalProperties: false } } },
        { type: 'function', function: { name: 'image_metadata', description: 'Read basic image metadata including dimensions, MIME type, and size for a workspace image.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } } },
        { type: 'function', function: { name: 'read_image', description: 'Attach a workspace image to the next model turn for visual analysis. Requires a vision-capable selected model; supported PNG, JPEG, WebP, and GIF files up to 8 MB.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } } },
        { type: 'function', function: { name: 'resize_image', description: 'Resize a workspace image to fit within maximum dimensions without enlarging it. Saves a new image after approval.', parameters: { type: 'object', properties: { path: { type: 'string' }, destination: { type: 'string' }, max_width: { type: 'integer' }, max_height: { type: 'integer' }, output_type: { type: 'string', enum: ['image/png','image/jpeg','image/webp'] }, quality: { type: 'number' } }, required: ['path','destination'], additionalProperties: false } } },
        { type: 'function', function: { name: 'convert_image', description: 'Convert a workspace image to PNG, JPEG, or WebP. Saves a new image after approval.', parameters: { type: 'object', properties: { path: { type: 'string' }, destination: { type: 'string' }, output_type: { type: 'string', enum: ['image/png','image/jpeg','image/webp'] }, quality: { type: 'number' } }, required: ['path','destination'], additionalProperties: false } } },
        { type: 'function', function: { name: 'crop_image', description: 'Crop a workspace image using pixel coordinates and save a new image after approval.', parameters: { type: 'object', properties: { path: { type: 'string' }, destination: { type: 'string' }, x: { type: 'integer' }, y: { type: 'integer' }, width: { type: 'integer' }, height: { type: 'integer' }, output_type: { type: 'string', enum: ['image/png','image/jpeg','image/webp'] }, quality: { type: 'number' } }, required: ['path','destination','x','y','width','height'], additionalProperties: false } } },
        { type: 'function', function: { name: 'generate_thumbnail', description: 'Create a WebP thumbnail within 256×256 pixels from a workspace image. Saves a new image after approval.', parameters: { type: 'object', properties: { path: { type: 'string' }, destination: { type: 'string' } }, required: ['path','destination'], additionalProperties: false } } },
        { type: 'function', function: { name: 'create_chart', description: 'Create a self-contained SVG bar, line, pie, or doughnut chart. Supports negative values for bar/line charts and multiple named series for grouped bars or multi-line charts. Provide labels plus values or series.', parameters: { type: 'object', properties: { path: { type: 'string' }, title: { type: 'string' }, type: { type: 'string', enum: ['bar','line','pie','doughnut'] }, labels: { type: 'array', minItems: 1, maxItems: 40, items: { type: 'string' } }, values: { type: 'array', items: { type: 'number' } }, series: { type: 'array', maxItems: 8, items: { type: 'object', properties: { name: { type: 'string' }, values: { type: 'array', items: { type: 'number' } } }, required: ['name','values'], additionalProperties: false } } }, required: ['path','labels'], additionalProperties: false } } },
        { type: 'function', function: { name: 'create_diagram', description: 'Create a flow diagram as SVG and editable Mermaid source by default. Edge from/to values are zero-based node indexes; direction may be TD, TB, LR, RL, or BT. Choose format svg, mermaid, or both.', parameters: { type: 'object', properties: { path: { type: 'string' }, title: { type: 'string' }, nodes: { type: 'array', maxItems: 16, items: { type: 'string' } }, edges: { type: 'array', maxItems: 40, items: { type: 'object', properties: { from: { type: 'integer' }, to: { type: 'integer' } }, required: ['from','to'], additionalProperties: false } }, direction: { type: 'string', enum: ['TD','TB','LR','RL','BT'] }, format: { type: 'string', enum: ['svg','mermaid','both'] } }, required: ['path','nodes','edges'], additionalProperties: false } } }
      );
      if (!deepResearchEnabled && window.chrome?.webview && typeof window.chrome.webview.postMessage === 'function') {
        tools.push(
          { type: 'function', function: { name: 'select_native_workspace', description: 'Ensure the single canonical workspace is active for this chat. In native hosts, Agent file access, Git, PowerShell, native executables, development servers, API tests, Node debugging and Playwright all use the same host-owned workspace root; if it is already selected, reuse it without another folder picker. The Agent receives only a workspace handle and relative paths, not the absolute root. Every process invocation still requires fresh approval and runs with the current Windows user permissions.', parameters: { type: 'object', properties: {}, additionalProperties: false } } },
          { type: 'function', function: { name: 'powershell_execute', description: 'Execute an explicitly approved PowerShell script in the selected native workspace. working_directory is an optional path relative to that workspace. Runs as the current Windows user, is not a sandbox, and can access anything that user can access. Every execution requires fresh approval. Captures bounded stdout/stderr, supports cancellation, and enforces a maximum 15-minute timeout.', parameters: { type: 'object', properties: { script: { type: 'string', minLength: 1, maxLength: 100000 }, working_directory: { type: 'string', maxLength: 1024 }, timeout_seconds: { type: 'integer', minimum: 1, maximum: 900 } }, required: ['script'], additionalProperties: false } } },
          { type: 'function', function: { name: 'run_native_command', description: 'Run one approved native .exe from PATH in the selected native workspace. Pass arguments as separate strings (never a shell command line); working_directory is relative to the selected workspace. Batch files, scripts, and shell syntax are not accepted here; use powershell_execute for those. Runs with current-user permissions, is not a sandbox, and always requires fresh approval. Output is bounded and execution is cancellable with a maximum 15-minute timeout.', parameters: { type: 'object', properties: { executable: { type: 'string', minLength: 1, maxLength: 260 }, arguments: { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 8192 } }, working_directory: { type: 'string', maxLength: 1024 }, timeout_seconds: { type: 'integer', minimum: 1, maximum: 900 } }, required: ['executable'], additionalProperties: false } } },
          { type: 'function', function: { name: 'node_debugger_launch', description: 'Launch a workspace-relative JavaScript entry file under the native Node Inspector debugger. Starts Node with --inspect-brk bound to 127.0.0.1 only; the target runs with the current Windows account permissions and is not sandboxed. Always requires fresh approval. A native workspace must be selected first.', parameters: { type: 'object', properties: { script_path: { type: 'string', minLength: 1, maxLength: 2048, description: 'JavaScript entry file relative to the selected native workspace. If the selected workspace is the fixture folder itself, pass server.cjs rather than the repository-relative folder prefix.' }, arguments: { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 4096 } }, working_directory: { type: 'string', maxLength: 1024, description: 'Optional path relative to the selected native workspace. Leave empty when the selected workspace is the entry file project root.' } }, required: ['script_path'], additionalProperties: false } } },
          { type: 'function', function: { name: 'node_debugger_attach', description: 'Attach to a Node Inspector endpoint on 127.0.0.1 using its TCP port. Requires fresh approval and a selected native workspace. RunMind rejects non-loopback endpoints.', parameters: { type: 'object', properties: { port: { type: 'integer', minimum: 1, maximum: 65535 } }, required: ['port'], additionalProperties: false } } },
          { type: 'function', function: { name: 'node_debugger_list_sessions', description: 'List active Node.js debugger sessions opened by this RunMind host.', parameters: { type: 'object', properties: {}, additionalProperties: false } } },
          { type: 'function', function: { name: 'node_debugger_events', description: 'Read bounded Node Inspector events and captured stdout/stderr for a session. Includes pause, resume, exceptions, console calls and script parsing notifications.', parameters: { type: 'object', properties: { session_id: { type: 'string' }, maximum: { type: 'integer', minimum: 1, maximum: 100 } }, required: ['session_id'], additionalProperties: false } } },
          { type: 'function', function: { name: 'node_debugger_command', description: 'Control a Node Inspector session: pause/resume, step over/into/out, set/remove workspace breakpoints, inspect paused call frames and scope objects, evaluate expressions, or list loaded scripts. Expression evaluation always requires separate approval and enables V8 throwOnSideEffect. Breakpoint paths are workspace-relative.', parameters: { type: 'object', properties: { session_id: { type: 'string' }, action: { type: 'string', enum: ['pause','resume','step_over','step_into','step_out','pause_on_exceptions','set_breakpoint','remove_breakpoint','stack','inspect_scope','evaluate','scripts'] }, path: { type: 'string' }, line: { type: 'integer', minimum: 1 }, column: { type: 'integer', minimum: 1 }, breakpoint_id: { type: 'string' }, object_id: { type: 'string' }, expression: { type: 'string', maxLength: 8192 }, call_frame_id: { type: 'string' }, exception_state: { type: 'string', enum: ['none','uncaught','all'] } }, required: ['session_id','action'], additionalProperties: false } } },
          { type: 'function', function: { name: 'node_debugger_stop', description: 'Detach a Node Inspector session. Optionally terminate a Node.js process only when RunMind originally launched it; termination requires fresh approval. Attached external processes cannot be terminated by this tool.', parameters: { type: 'object', properties: { session_id: { type: 'string' }, terminate_process: { type: 'boolean' } }, required: ['session_id'], additionalProperties: false } } },
          { type: 'function', function: { name: 'node_runtime_diagnostics', description: 'Read Node.js runtime health for an existing debugger session: V8 heap usage and debugger process state. Read-only; requires an active Node Inspector session.', parameters: { type: 'object', properties: { session_id: { type: 'string' } }, required: ['session_id'], additionalProperties: false } } },
          { type: 'function', function: { name: 'node_runtime_cpu_profile', description: 'Start or stop V8 CPU profiling for an existing Node debugger session. Start requires fresh approval because profiling adds runtime overhead. Stop saves a bounded .cpuprofile artifact and returns sampled hotspots.', parameters: { type: 'object', properties: { session_id: { type: 'string' }, action: { type: 'string', enum: ['start','stop'] } }, required: ['session_id','action'], additionalProperties: false } } },
          { type: 'function', function: { name: 'node_runtime_heap_snapshot', description: 'Capture a V8 heap snapshot from an existing Node debugger session. Always requires fresh approval; may pause the target and consume substantial memory. Saves a maximum 128 MB .heapsnapshot artifact under the RunMind local runtime-artifacts directory.', parameters: { type: 'object', properties: { session_id: { type: 'string' } }, required: ['session_id'], additionalProperties: false } } },
          { type: 'function', function: { name: 'node_runtime_memory_monitor', description: 'Start, stop, or read a bounded memory monitor for a Node debugger session. Sampling interval is 1–60 seconds, duration 5–600 seconds, and at most 120 samples are retained. Starting requires fresh approval.', parameters: { type: 'object', properties: { session_id: { type: 'string' }, action: { type: 'string', enum: ['start','stop','read'] }, interval_ms: { type: 'integer', minimum: 1000, maximum: 60000 }, duration_seconds: { type: 'integer', minimum: 5, maximum: 600 } }, required: ['session_id','action'], additionalProperties: false } } },
          { type: 'function', function: { name: 'playwright_run', description: 'Run an advanced bounded Playwright browser debugging/test workflow in the selected native project workspace. Uses the project-installed playwright package. Browser channel auto prefers installed Microsoft Edge, then Google Chrome, then the Playwright bundled browser; choose bundled, msedge, or chrome explicitly when needed. Does not install dependencies. Supports structured navigation, a fixed safe page inspection (semantic landmarks, interactive controls, accessible names, and a Playwright accessibility snapshot when available), locator actions, waits, assertions, text reads, counts, and screenshots. Collects console errors/warnings, page exceptions, failed requests, HTTP errors, and separately classified CORS/CSP/mixed-content policy blocks. Explicit expected_policy_blocks expectations keep confirmed expected browser-policy events visible without counting them as application console errors or ordinary failed requests. Every run requires fresh approval because websites execute code and may cause side effects. Browser contexts are fresh and ephemeral; no cookies or login state are persisted. Arbitrary JavaScript evaluation is not exposed.', parameters: { type: 'object', properties: { browser: { type: 'string', enum: ['chromium','firefox','webkit'] }, channel: { type: 'string', enum: ['auto','bundled','msedge','chrome'], description: 'For Chromium: auto prefers installed Edge, then Chrome, then bundled Chromium. Use msedge or chrome to avoid downloading Playwright browsers when a compatible browser is already installed.' }, working_directory: { type: 'string', maxLength: 1024, description: 'Optional path relative to the selected native workspace. Leave empty when the selected workspace is the app root.' }, timeout_seconds: { type: 'integer', minimum: 15, maximum: 300 }, actions: { type: 'array', minItems: 1, maxItems: 30, items: { type: 'object', properties: { action: { type: 'string', enum: ['goto','inspect_page','inspect_console','inspect_network','click','fill','press','check','uncheck','select_option','wait_for','expect_text','expect_url','expect_title','expect_visible','expect_hidden','read_text','count','screenshot','screenshot_full_page'] }, selector: { type: 'string', maxLength: 1000, description: 'ALWAYS include this string property. Use a non-empty Playwright selector for click, fill, press, check, uncheck, select_option, wait_for, expect_text, expect_visible, expect_hidden, read_text, and count. Use an empty string for goto, inspect_page, inspect_console, inspect_network, expect_url, expect_title, screenshot and screenshot_full_page.' }, value: { type: 'string', maxLength: 16000, description: 'ALWAYS include this string property. Supply the value for goto, fill, press, select_option, expect_text, expect_url, and expect_title. Use an empty string for actions that do not consume a value.' }, state: { type: 'string', enum: ['visible','hidden','attached','detached'] }, match: { type: 'string', enum: ['contains','exact'] }, name: { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,60}$' } }, required: ['action','selector','value'], additionalProperties: false } }, capture_trace: { type: 'boolean', description: 'Optional Playwright trace ZIP containing screenshots and DOM snapshots. Trace artifacts may contain page content; saved locally and requires explicit approval.' }, expected_policy_blocks: { type: 'array', maxItems: 12, items: { type: 'object', properties: { type: { type: 'string', enum: ['cors','csp','mixed-content'] }, url_contains: { type: 'string', maxLength: 500 }, message_contains: { type: 'string', maxLength: 500 } }, required: ['type'], additionalProperties: false }, description: 'Optional browser-policy expectations explicitly requested by the user or known from the test design. Use type cors for a deliberately blocked cross-origin request, csp for an expected Content Security Policy block, or mixed-content for an expected mixed-content block. Add url_contains and/or message_contains to identify the expected event. These events remain visible in diagnostics but are not counted as application console errors or failed requests when the policy event is confirmed.' } }, required: ['actions'], additionalProperties: false } } },
          { type: 'function', function: { name: 'development_server_manage', description: 'Discover and start Node.js development servers from project package.json scripts; list or reconcile persisted sessions across RunMind hosts; inspect logs, health-check, and stop verified RunMind-owned sessions. Supports up to eight concurrent servers. Start and stop require fresh approval. Reconciliation verifies recorded PID, executable identity and process start time; unknown or stale processes are reported, never killed.', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['discover','start','list','reconcile','logs','health','stop'] }, working_directory: { type: 'string', maxLength: 1024, description: 'Optional path relative to the selected native workspace. Leave empty when its root contains package.json. After discover, reuse working_directory_relative (not the absolute working_directory) for start.' }, script: { type: 'string', maxLength: 60 }, readiness_url: { type: 'string', maxLength: 2048 }, readiness_timeout_seconds: { type: 'integer', minimum: 2, maximum: 90 }, port: { type: 'integer', minimum: 1, maximum: 65535 }, server_id: { type: 'string', maxLength: 80 } }, required: ['action'], additionalProperties: false } } },
          { type: 'function', function: { name: 'api_test_run', description: 'Run a bounded sequence of HTTP API/backend tests against one approved base URL. Supports GET/POST/PUT/PATCH/DELETE/HEAD/OPTIONS, JSON or text request bodies, custom headers, environment-variable placeholders {{env:NAME}} for secrets, status/header/body/JSON-path assertions, response timing and bounded response previews. Requests and redirects stay on the base URL origin. Every run requires fresh approval because API calls may change application state.', parameters: { type: 'object', properties: { base_url: { type: 'string', maxLength: 2048 }, working_directory: { type: 'string', maxLength: 1024, description: 'Optional path relative to the selected native workspace. Leave empty when the selected workspace is the API project root.' }, timeout_seconds: { type: 'integer', minimum: 5, maximum: 120 }, requests: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'object', properties: { name: { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,60}$' }, method: { type: 'string', enum: ['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS'] }, path: { type: 'string', maxLength: 2000 }, headers: { type: 'object', additionalProperties: { type: 'string' } }, body_json: {}, body_text: { type: 'string', maxLength: 65536 }, expect: { type: 'object', properties: { status: { anyOf: [{ type: 'integer', minimum: 100, maximum: 599 }, { type: 'array', minItems: 1, maxItems: 10, items: { type: 'integer', minimum: 100, maximum: 599 } }] }, headers: { type: 'array', maxItems: 10, items: { type: 'object', properties: { name: { type: 'string' }, operator: { type: 'string', enum: ['exists','equals','contains'] }, value: { type: 'string' } }, required: ['name'], additionalProperties: false } }, json: { type: 'array', maxItems: 10, items: { type: 'object', properties: { path: { type: 'string' }, operator: { type: 'string', enum: ['exists','equals','contains','type','one_of','greater_than'] }, value: {}, values: { type: 'array', items: {} } }, required: ['path'], additionalProperties: false } }, body_contains: { type: 'string', maxLength: 4000 } }, additionalProperties: false } }, required: ['path'], additionalProperties: false } } }, required: ['base_url','requests'], additionalProperties: false } } },
          { type: 'function', function: { name: 'container_workbench', description: 'Work with a local Podman or Docker development environment from the selected native project workspace. Supports runtime info, container/image/volume/network inventory, exact container inspect/logs/stats/start/stop/restart and fixed Podman/Docker Compose operations. Uses direct CLI argument lists (no shell or arbitrary commands). Every operation requires fresh approval; build may execute Containerfile instructions, up/down changes services, and down never deletes volumes.', parameters: { type: 'object', properties: { runtime: { type: 'string', enum: ['auto','podman','docker'] }, action: { type: 'string', enum: ['runtime_info','ps','images','volumes','networks','container_inspect','container_logs','container_stats','container_start','container_stop','container_restart','compose_config','compose_ps','compose_up','compose_down','compose_build','compose_logs'] }, compose_file: { type: 'string', maxLength: 1024, description: 'Required for Compose actions; workspace-relative compose.yaml or compose.yml.' }, container_id: { type: 'string', maxLength: 128, description: 'Required exact container name or ID for container_* actions.' }, service: { type: 'string', maxLength: 128 }, tail_lines: { type: 'integer', minimum: 1, maximum: 500 }, timeout_seconds: { type: 'integer', minimum: 5, maximum: 180 }, working_directory: { type: 'string', maxLength: 1024 } }, required: ['action'], additionalProperties: false } } },
          { type: 'function', function: { name: 'sqlite_workbench', description: 'Inspect and query existing SQLite databases inside the selected project workspace using Node.js built-in node:sqlite. Supports database integrity inspection, table listing, schema/foreign-key inspection and parameterized SQL. Read actions open the database read-only; query accepts one read-only SELECT/WITH/EXPLAIN or allowlisted PRAGMA. execute runs one parameterized write statement in a transaction with fresh approval. No database is created, migrated or deleted.', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['inspect','tables','schema','query','execute'] }, database_path: { type: 'string', maxLength: 1024, description: 'Existing workspace-relative .db/.sqlite/.sqlite3 file path.' }, table: { type: 'string', maxLength: 128 }, sql: { type: 'string', maxLength: 32768 }, parameters: { type: 'array', maxItems: 100, items: { anyOf: [{ type: 'string', maxLength: 8000 }, { type: 'number' }, { type: 'boolean' }, { type: 'null' }] } }, working_directory: { type: 'string', maxLength: 1024 } }, required: ['action','database_path'], additionalProperties: false } } },
          { type: 'function', function: { name: 'openapi_contract_test', description: 'Generate bounded API contract checks from an OpenAPI 3.0/3.1 specification and run them against an explicitly supplied base URL. Supports JSON OpenAPI directly and YAML when yaml or js-yaml is already installed in the project. Resolves local JSON Pointer references, generates requests only from documented examples/defaults/enums, verifies declared 2xx statuses and a bounded JSON Schema subset, and reports operations skipped for missing samples. Mutating methods are excluded unless explicitly enabled. Every run requires fresh approval; requests stay on the selected base URL origin.', parameters: { type: 'object', properties: { spec_path: { type: 'string', maxLength: 1024, description: 'Workspace-relative OpenAPI JSON/YAML specification path.' }, base_url: { type: 'string', maxLength: 2048, description: 'Explicit target HTTP(S) base URL. The specification servers section is not used to select a host.' }, include_mutations: { type: 'boolean', description: 'Include POST/PUT/PATCH/DELETE; defaults false.' }, max_operations: { type: 'integer', minimum: 1, maximum: 20 }, timeout_seconds: { type: 'integer', minimum: 5, maximum: 120 }, headers: { type: 'object', additionalProperties: { type: 'string' } }, working_directory: { type: 'string', maxLength: 1024 } }, required: ['spec_path','base_url'], additionalProperties: false } } },
          { type: 'function', function: { name: 'runtime_log_correlation', description: 'Build an ephemeral multi-source timeline from exact RunMind-owned development-server and Node Inspector sessions, plus explicitly supplied bounded Playwright network or API test event slices. Extracts W3C traceparent, trace IDs, request IDs, correlation IDs and Journey IDs. Server logs are read; Inspector events are drained from the bounded event queue. It never scans all project logs, creates a log database or infers causality from matching IDs. Inspector event time is read time unless a source timestamp exists. Browser/API event slices must be explicitly supplied from a prior tool result.', parameters: { type: 'object', properties: { server_ids: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 80 } }, debugger_session_ids: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 80 } }, browser_events: { type: 'array', maxItems: 100, items: { type: 'object', properties: { timestamp: { type: 'string', maxLength: 40 }, startedAt: { type: 'string', maxLength: 40 }, method: { type: 'string', maxLength: 12 }, url: { type: 'string', maxLength: 2000 }, status: { type: 'integer', minimum: 100, maximum: 599 }, message: { type: 'string', maxLength: 1600 }, error: { type: 'string', maxLength: 1000 }, request_id: { type: 'string', maxLength: 128 }, trace_id: { type: 'string', maxLength: 128 }, correlation_id: { type: 'string', maxLength: 128 }, journey_id: { type: 'string', maxLength: 128 } }, additionalProperties: false } }, api_events: { type: 'array', maxItems: 100, items: { type: 'object', properties: { timestamp: { type: 'string', maxLength: 40 }, method: { type: 'string', maxLength: 12 }, path: { type: 'string', maxLength: 2000 }, status: { type: 'integer', minimum: 100, maximum: 599 }, message: { type: 'string', maxLength: 1600 }, error: { type: 'string', maxLength: 1000 }, request_id: { type: 'string', maxLength: 128 }, trace_id: { type: 'string', maxLength: 128 }, correlation_id: { type: 'string', maxLength: 128 }, journey_id: { type: 'string', maxLength: 128 } }, additionalProperties: false } } }, additionalProperties: false } } },
          { type: 'function', function: { name: 'development_session_timeline', description: 'Read the local RunMind Agent development-session timeline from persisted task checkpoints, tool operations, execution layers and sub-agent activity. Can filter by exact checkpoint ID; otherwise returns the latest bounded session history. Does not read project logs or execute actions.', parameters: { type: 'object', properties: { checkpoint_id: { type: 'string', maxLength: 80 }, limit: { type: 'integer', minimum: 1, maximum: 200 } }, additionalProperties: false } } },
        );
        const gitTool = (name, description, properties = {}, required = []) => tools.push({
          type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } }
        });
        gitTool('git_select_repository', 'Use the already selected canonical workspace as this chat window\'s Git repository. Does not open another folder picker. Only a normal repository with a local .git directory is supported.', {});
        gitTool('git_clone', 'Clone an HTTP/HTTPS Git repository into a new child folder of the selected canonical workspace. The new repository folder then becomes this conversation\'s canonical workspace. The destination must not already exist; Git credentials must be configured in the Windows Git credential manager.', { url: { type: 'string' }, directory: { type: 'string' } }, ['url']);
        gitTool('git_status', 'Read Git working-tree status and current branch. Requires a repository selected through git_select_repository.');
        gitTool('git_review_snapshot', 'Read a bounded structured review snapshot: branch, porcelain status, staged and unstaged diffs, untracked paths, conflict index entries and whitespace checks. Requires the selected Git repository; does not modify files.');
        gitTool('git_diff', 'Read the unstaged diff, optionally limited to one repository-relative path.', { path: { type: 'string' } });
        gitTool('git_log', 'Read the latest 30 Git commits in compact form.');
        gitTool('git_show', 'Read the latest commit summary, or the supplied hexadecimal commit ID.', { commit: { type: 'string' } });
        gitTool('git_branches', 'List local Git branches.');
        gitTool('git_remotes', 'List configured Git remotes and their URLs.');
        gitTool('git_stage', 'Stage one or more repository-relative paths.', { paths: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'string' } } }, ['paths']);
        gitTool('git_unstage', 'Unstage one or more repository-relative paths without changing working-tree contents.', { paths: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'string' } } }, ['paths']);
        gitTool('git_commit', 'Create a Git commit. Git commit hooks may execute as part of this operation.', { message: { type: 'string' } }, ['message']);
        gitTool('git_create_branch', 'Create a local Git branch without switching to it.', { branch: { type: 'string' } }, ['branch']);
        gitTool('git_switch_branch', 'Switch the working tree to an existing local branch.', { branch: { type: 'string' } }, ['branch']);
        gitTool('git_merge', 'Merge a local branch into the current branch. Conflicts are reported, not resolved automatically.', { branch: { type: 'string' } }, ['branch']);
        gitTool('git_revert', 'Create a new commit that reverts the specified commit.', { commit: { type: 'string' } }, ['commit']);
        gitTool('git_cherry_pick', 'Apply the specified commit to the current branch.', { commit: { type: 'string' } }, ['commit']);
        gitTool('git_stash', 'Stash tracked and staged working-tree changes with an optional message.', { message: { type: 'string' } });
        for (const name of ['git_fetch','git_pull','git_push']) gitTool(name, `${name.slice(4)} from/to an explicitly named remote and branch. Remote and branch are both required.`, { remote: { type: 'string' }, branch: { type: 'string' } }, ['remote','branch']);
        gitTool('git_reset_hard', 'Destructive: reset the current branch and working tree to an explicitly named ref. Always asks for fresh approval.', { target: { type: 'string' } }, ['target']);
        gitTool('git_clean', 'Destructive: permanently remove untracked files and directories inside the selected repository. Always asks for fresh approval.', {});
        gitTool('git_restore', 'Destructive: restore selected working-tree paths from HEAD, discarding local changes in those paths. Always asks for fresh approval.', { paths: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'string' } } }, ['paths']);
        gitTool('git_delete_branch', 'Destructive: delete a local branch using Git safe-delete semantics. Always asks for fresh approval.', { branch: { type: 'string' } }, ['branch']);
        gitTool('download_file', 'Download original HTTP/HTTPS response bytes. With an authorized browser workspace, RunMind first attempts a direct browser fetch capped at 10 MB; without a browser folder or when CORS/size restrictions prevent it, the native streaming downloader uses HTTP Range resume (when validators are available), ETag/Last-Modified validation, SHA-256, a .part file, progress, and atomic finalization. Native download uses a Save dialog. Never overwrites.', { url: { type: 'string' }, filename: { type: 'string' }, sha256: { type: 'string', description: 'Optional expected SHA-256 hex digest.' } }, ['url']);
      }
      for (const definition of tools.slice(workspaceToolStart)) {
        Object.defineProperty(definition, '__runMindToolsetGroup', { value: 'workspace', enumerable: false });
      }
      return tools;
    }

