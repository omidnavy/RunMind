(function (root) {
  'use strict';
  const SECRET_KEY = /(?:password|passwd|secret|token|authorization|api[_-]?key|credential|client[_-]?secret|access[_-]?key|private[_-]?key|cookie|set-cookie)/i;
  const SECRET_TEXT = [
    /(\bBearer\s+)[A-Za-z0-9._~+\/-]+=*/gi,
    /((?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|token)\s*[:=]\s*)(["']?)[^\s,;"']+\2/gi,
    /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,})\b/g,
    /([?&](?:token|key|secret|signature|password|credential)=)[^&#\s]+/gi
  ];
  const PAGINATION_KEYS = new Set(['count', 'totalCount', 'total_count', 'sourceCount', 'offset', 'limit', 'hasMore', 'nextOffset', 'nextCursor', 'next_cursor', 'continuationToken', 'truncated', 'sourceTruncated', 'itemsTruncated', 'contextTruncated', 'completeResultIncluded']);
  const TOOL_RESULT_LIMITS = Object.freeze({ maxCharacters: 24000, maxStringCharacters: 12000, maxArrayItems: 200, maxObjectProperties: 48, maxDepth: 6, maxNodes: 2400, maxStackCharacters: 4000 });

  function redactText(value, limit = 3000) {
    let text = String(value ?? '');
    for (const pattern of SECRET_TEXT) text = text.replace(pattern, (match, prefix) => `${prefix || ''}[REDACTED]`);
    const maximum = Math.max(0, Number(limit) || 0);
    if (text.length <= maximum) return text;
    const marker = `…[${text.length - maximum} characters omitted]`;
    return text.slice(0, Math.max(0, maximum - marker.length)) + marker;
  }

  function compactValue(value, depth = 0, budget = {}) {
    if (!budget || typeof budget !== 'object') budget = {};
    budget.count = (Number(budget.count) || 0) + 1;
    const limits = { ...TOOL_RESULT_LIMITS, ...budget.limits };
    if (budget.count > limits.maxNodes) return '[additional values omitted: node budget reached]';
    if (value == null || typeof value === 'boolean' || typeof value === 'number') return value;
    if (typeof value === 'string') return redactText(value, limits.maxStringCharacters);
    if (typeof value !== 'object') return redactText(String(value), 300);
    if (depth >= limits.maxDepth) return '[maximum summary depth reached]';
    if (Array.isArray(value)) {
      const selected = value.slice(0, limits.maxArrayItems).map(item => compactValue(item, depth + 1, budget));
      if (value.length > selected.length) selected.push(`[${value.length - selected.length} additional item(s) omitted; retrieve another page when available]`);
      return selected;
    }

    const result = {};
    const entries = Object.entries(value);
    const priority = entries.filter(([key]) => PAGINATION_KEYS.has(key));
    const regular = entries.filter(([key]) => !PAGINATION_KEYS.has(key));
    const selected = [...priority, ...regular].slice(0, limits.maxObjectProperties);
    for (const [key, entry] of selected) {
      if (SECRET_KEY.test(key)) { result[key] = '[REDACTED]'; continue; }
      if (/^(?:dataUrl|imageData|base64|binary|rawBody|requestBody|responseBody|html|documentHtml)$/i.test(key)) { result[key] = '[content omitted from tool summary]'; continue; }
      if (/^stack$/i.test(key)) { result[key] = redactText(entry, limits.maxStackCharacters); continue; }
      result[String(key).slice(0, 100)] = compactValue(entry, depth + 1, budget);
    }
    const omitted = entries.length - selected.length;
    if (omitted > 0) result._omittedProperties = omitted;
    return result;
  }

  function collectPaginationMetadata(value, path = '$', output = [], depth = 0) {
    if (!value || typeof value !== 'object' || depth > 8 || output.length >= 24) return output;
    if (!Array.isArray(value)) {
      const metadata = {};
      for (const key of PAGINATION_KEYS) {
        if (Object.prototype.hasOwnProperty.call(value, key)) metadata[key] = value[key];
      }
      if (Object.keys(metadata).some(key => ['hasMore', 'nextOffset', 'nextCursor', 'next_cursor', 'totalCount', 'total_count', 'sourceTruncated', 'contextTruncated'].includes(key))) {
        output.push({ path, ...metadata });
      }
      for (const [key, item] of Object.entries(value)) {
        if (item && typeof item === 'object') collectPaginationMetadata(item, `${path}.${String(key).slice(0, 80)}`, output, depth + 1);
      }
    } else {
      for (let index = 0; index < Math.min(value.length, 32); index++) {
        if (value[index] && typeof value[index] === 'object') collectPaginationMetadata(value[index], `${path}[${index}]`, output, depth + 1);
      }
    }
    return output;
  }

  function summarizeToolResultForContext(toolName, value, maxChars = TOOL_RESULT_LIMITS.maxCharacters) {
    const maximum = Math.max(512, Math.min(TOOL_RESULT_LIMITS.maxCharacters, Math.floor(Number(maxChars) || TOOL_RESULT_LIMITS.maxCharacters)));
    const safe = compactValue(value, 0, { count: 0 });
    const name = String(toolName || 'tool').slice(0, 100);
    let serialized;
    try { serialized = JSON.stringify({ tool: name, result: safe }); }
    catch (_) { serialized = JSON.stringify({ tool: name, result: '[unserializable result]' }); }
    if (serialized.length <= maximum) return serialized;

    const pagination = collectPaginationMetadata(value);
    const reserve = JSON.stringify({ tool: name, truncated: true, contextTruncated: true, completeResultIncluded: false, originalCharacters: serialized.length, omittedCharacters: 0, pagination, note: 'The full result did not fit in the model-context budget. This is a partial preview, not a complete result. Preserve the same filters and request the same page with a smaller limit; follow pagination until hasMore=false before claiming completeness.' }).length + 8;
    const previewLength = Math.max(128, maximum - reserve);
    const preview = redactText(serialized, previewLength);
    const envelope = {
      tool: name,
      resultPreview: preview,
      truncated: true,
      contextTruncated: true,
      completeResultIncluded: false,
      originalCharacters: serialized.length,
      omittedCharacters: Math.max(0, serialized.length - previewLength),
      pagination,
      note: 'The full result did not fit in the model-context budget. This is a partial preview, not a complete result. Preserve the same filters and request the same page with a smaller limit; follow pagination until hasMore=false before claiming completeness.'
    };
    let output = JSON.stringify(envelope);
    if (output.length > maximum) {
      envelope.resultPreview = redactText(preview, Math.max(64, previewLength - (output.length - maximum) - 16));
      output = JSON.stringify(envelope);
    }
    return output;
  }

  function planToolBatchExecution(calls, canRunParallel, concurrency = 3) {
    const rows = Array.isArray(calls) ? calls : [];
    const safe = Array.isArray(canRunParallel) ? canRunParallel : [];
    const limit = Math.max(1, Math.min(4, Math.floor(Number(concurrency) || 1)));
    const signatures = rows.map(call => `${call?.name || ''}:${(() => { try { return JSON.stringify(call?.arguments || {}); } catch (_) { return ''; } })()}`);
    const duplicate = new Set(signatures.filter((item, index) => signatures.indexOf(item) !== index));
    const groups = [];
    let cursor = 0;
    while (cursor < rows.length) {
      if (safe[cursor] && !duplicate.has(signatures[cursor]) && limit > 1) {
        const indexes = [];
        while (cursor < rows.length && safe[cursor] && !duplicate.has(signatures[cursor])) indexes.push(cursor++);
        groups.push({ id: `p${groups.length + 1}`, indexes, mode: indexes.length > 1 ? 'parallel' : 'serialized', concurrency: Math.min(limit, indexes.length), barrier: false });
      } else {
        groups.push({ id: `b${groups.length + 1}`, indexes: [cursor++], mode: 'serialized', concurrency: 1, barrier: true });
      }
    }
    return { groups, duplicates: [...duplicate].length, maxConcurrency: limit, layers: groups.length };
  }

  function normalizeExecutionSnapshot(value) {
    if (!value || typeof value !== 'object') return null;
    const clean = (item, limit = 160) => redactText(String(item ?? ''), limit);
    const safeEndpoint = value.endpoint || value.connection?.baseUrl || '';
    let endpoint = '';
    try {
      const url = new URL(String(safeEndpoint));
      if (['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) {
        url.username = '';
        url.password = '';
        url.search = '';
        url.hash = '';
        endpoint = url.origin;
      }
    } catch (_) { endpoint = ''; }
    const generationAllowed = new Set(['temperature','topP','topK','repeatPenalty','seed','numCtx','maxTokens','keepAliveSeconds','frequencyPenalty','presencePenalty','mirostat','mirostatEta','mirostatTau']);
    const generation = {};
    for (const [key, item] of Object.entries(value.generation || {})) {
      if (!generationAllowed.has(key) || !['string','number','boolean'].includes(typeof item)) continue;
      generation[key] = typeof item === 'string' ? clean(item, 80) : item;
    }
    const contextInput = value.context || {};
    const context = {
      limit: Number.isFinite(Number(contextInput.limit)) && Number(contextInput.limit) > 0 ? Math.min(1048576, Math.floor(Number(contextInput.limit))) : null,
      source: clean(contextInput.source || 'unknown', 80),
      estimatedHistoryTokens: Number.isFinite(Number(contextInput.estimatedHistoryTokens)) ? Math.max(0, Math.min(1000000, Math.floor(Number(contextInput.estimatedHistoryTokens))) ) : null,
      historyBudgetTokens: Number.isFinite(Number(contextInput.historyBudgetTokens)) ? Math.max(0, Math.min(1000000, Math.floor(Number(contextInput.historyBudgetTokens))) ) : null,
      projectContextBudgetTokens: Number.isFinite(Number(contextInput.projectContextBudgetTokens)) ? Math.max(0, Math.min(10000, Math.floor(Number(contextInput.projectContextBudgetTokens))) ) : null
    };
    const workspaceInput = value.workspace || {};
    const workspace = { id: clean(workspaceInput.id || '', 120), name: clean(workspaceInput.name || '', 120) };
    const projectInput = value.project || {};
    const retrievalInput = projectInput.retrieval || {};
    const project = {
      indexVersion: Number.isFinite(Number(projectInput.indexVersion)) ? Math.max(0, Math.min(100, Math.floor(Number(projectInput.indexVersion)))) : null,
      updatedAt: clean(projectInput.updatedAt || '', 40),
      fileCount: Number.isFinite(Number(projectInput.fileCount)) ? Math.max(0, Math.min(100000, Math.floor(Number(projectInput.fileCount)))) : null,
      scanned: Number.isFinite(Number(projectInput.scanned)) ? Math.max(0, Math.min(100000, Math.floor(Number(projectInput.scanned)))) : null,
      truncated: projectInput.truncated === true || projectInput.topologyTruncated === true || projectInput.indexCoverage === 'partial-index',
      indexCoverage: clean(projectInput.indexCoverage || (projectInput.truncated ? 'partial-index' : 'bounded-index-scope'), 40),
      evidenceFingerprint: /^[a-f0-9]{64}$/i.test(String(projectInput.evidenceFingerprint || '')) ? String(projectInput.evidenceFingerprint).toLowerCase() : '',
      snapshotDigest: /^[a-f0-9]{64}$/i.test(String(projectInput.snapshotDigest || '')) ? String(projectInput.snapshotDigest).toLowerCase() : '',
      snapshotHashStatus: ['complete','partial','unavailable'].includes(String(projectInput.snapshotHashStatus || '')) ? String(projectInput.snapshotHashStatus) : 'unavailable',
      retrieval: {
        strategy: clean(retrievalInput.strategy || '', 80),
        selectedPaths: Array.isArray(retrievalInput.selectedPaths) ? [...new Set(retrievalInput.selectedPaths.map(item => clean(item, 240)))].slice(0, 12) : [],
        evidenceFiles: Array.isArray(retrievalInput.evidenceFiles) ? retrievalInput.evidenceFiles.slice(0, 12).map(item => ({
          path: clean(item?.path, 240),
          size: Number.isFinite(Number(item?.size)) ? Math.max(0, Math.min(1073741824, Math.floor(Number(item.size)))) : 0,
          lastModified: Number.isFinite(Number(item?.lastModified)) ? Math.max(0, Math.min(9007199254740991, Math.floor(Number(item.lastModified)))) : 0,
          truncated: item?.truncated === true,
          contentSha256: /^[a-f0-9]{64}$/i.test(String(item?.contentSha256 || '')) ? String(item.contentSha256).toLowerCase() : '',
          excerptSha256: /^[a-f0-9]{64}$/i.test(String(item?.excerptSha256 || '')) ? String(item.excerptSha256).toLowerCase() : '',
          hashStatus: ['hashed','limit-exceeded','unavailable','changed-during-hash'].includes(String(item?.hashStatus || '')) ? String(item.hashStatus) : 'unavailable',
          firstLine: Number.isInteger(Number(item?.firstLine)) ? Math.max(0, Math.min(100000000, Number(item.firstLine))) : 0,
          lastLine: Number.isInteger(Number(item?.lastLine)) ? Math.max(0, Math.min(100000000, Number(item.lastLine))) : 0
        })) : [],
        evidenceComplete: retrievalInput.evidenceComplete === true,
        candidates: Number.isFinite(Number(retrievalInput.candidates)) ? Math.max(0, Math.min(100000, Math.floor(Number(retrievalInput.candidates)))) : 0,
        estimatedTokens: Number.isFinite(Number(retrievalInput.estimatedTokens)) ? Math.max(0, Math.min(10000, Math.floor(Number(retrievalInput.estimatedTokens)))) : 0,
        budgetTokens: Number.isFinite(Number(retrievalInput.budgetTokens)) ? Math.max(0, Math.min(10000, Math.floor(Number(retrievalInput.budgetTokens)))) : 0,
        truncated: retrievalInput.truncated === true
      }
    };
    return {
      schemaVersion: 1,
      provider: clean(value.provider || '', 80),
      model: clean(value.model || '', 160),
      connectionId: clean(value.connectionId || '', 120),
      endpoint,
      apiMode: clean(value.apiMode || '', 40),
      generation,
      context,
      workspace,
      project,
      capturedAt: clean(value.capturedAt || new Date().toISOString(), 40)
    };
  }

  function createExecutionSnapshot(input = {}) {
    const selection = input.selection || {};
    const connection = selection.connection || {};
    const snapshot = normalizeExecutionSnapshot({
      provider: selection.provider,
      model: selection.model,
      connectionId: connection.id || connection.connectionId || connection.name || connection.serverName || '',
      endpoint: connection.baseUrl || connection.url || '',
      apiMode: selection.lmStudioApiMode || input.apiMode || '',
      generation: input.generation,
      context: input.context,
      workspace: input.workspace,
      project: input.project,
      capturedAt: input.capturedAt
    });
    if (!snapshot) return null;
    Object.freeze(snapshot.generation);
    Object.freeze(snapshot.context);
    Object.freeze(snapshot.workspace);
    Object.freeze(snapshot.project.retrieval.selectedPaths);
    for (const item of snapshot.project.retrieval.evidenceFiles) Object.freeze(item);
    Object.freeze(snapshot.project.retrieval.evidenceFiles);
    Object.freeze(snapshot.project.retrieval);
    Object.freeze(snapshot.project);
    return Object.freeze(snapshot);
  }

  function compareExecutionSnapshots(previous, current) {
    const before = normalizeExecutionSnapshot(previous);
    const after = normalizeExecutionSnapshot(current);
    if (!before || !after) return { comparable: false, unchanged: false, changedPaths: [], addedPaths: [], removedPaths: [], unavailablePaths: [], reason: 'snapshot-missing' };
    const oldFiles = new Map((before.project?.retrieval?.evidenceFiles || []).map(item => [item.path.toLowerCase(), item]));
    const newFiles = new Map((after.project?.retrieval?.evidenceFiles || []).map(item => [item.path.toLowerCase(), item]));
    const changedPaths = [], addedPaths = [], removedPaths = [], unavailablePaths = [];
    for (const [key, item] of newFiles) {
      const old = oldFiles.get(key);
      if (!old) { addedPaths.push(item.path); continue; }
      if (!old.contentSha256 || !item.contentSha256 || old.hashStatus !== 'hashed' || item.hashStatus !== 'hashed') { unavailablePaths.push(item.path); continue; }
      if (old.contentSha256 !== item.contentSha256) changedPaths.push(item.path);
    }
    for (const [key, item] of oldFiles) if (!newFiles.has(key)) removedPaths.push(item.path);
    const providerChanged = before.provider !== after.provider || before.model !== after.model || before.connectionId !== after.connectionId || before.endpoint !== after.endpoint;
    const indexChanged = before.project?.indexVersion !== after.project?.indexVersion || before.project?.updatedAt !== after.project?.updatedAt;
    const comparable = unavailablePaths.length === 0 && before.project?.snapshotHashStatus === 'complete' && after.project?.snapshotHashStatus === 'complete';
    return {
      comparable,
      unchanged: comparable && changedPaths.length === 0 && addedPaths.length === 0 && removedPaths.length === 0 && !providerChanged && !indexChanged,
      changedPaths: changedPaths.slice(0, 30), addedPaths: addedPaths.slice(0, 30), removedPaths: removedPaths.slice(0, 30), unavailablePaths: unavailablePaths.slice(0, 30),
      providerChanged, indexChanged,
      reason: !comparable ? 'one-or-more-evidence-files-could-not-be-hashed' : providerChanged ? 'provider-or-model-changed' : indexChanged ? 'project-index-changed' : ''
    };
  }

  function normalizeCheckpoint(value) {
    if (!value || typeof value !== 'object') return null;
    const id = String(value.id || '');
    if (!/^[a-f0-9-]{36}$/i.test(id)) return null;
    const allowed = new Set(['running', 'interrupted', 'needs_recovery', 'completed', 'cancelled', 'discarded']);
    return {
      id,
      task: redactText(value.task, 1800),
      workspaceId: String(value.workspaceId || '').slice(0, 100),
      status: allowed.has(value.status) ? value.status : 'interrupted',
      stage: redactText(value.stage || 'created', 100),
      summary: redactText(value.summary || '', 1400),
      plan: Array.isArray(value.plan) ? value.plan.slice(0, 12).map(item => ({ step: redactText(item?.step, 180), status: ['pending', 'in_progress', 'completed'].includes(item?.status) ? item.status : 'pending' })) : [],
      operationIds: Array.isArray(value.operationIds) ? [...new Set(value.operationIds.filter(item => /^[a-f0-9-]{36}$/i.test(String(item))))].slice(0, 60) : [],
      recoveryOperations: Array.isArray(value.recoveryOperations) ? value.recoveryOperations.slice(-60).map(item => ({ id: String(item?.id || '').slice(0, 80), name: redactText(item?.name || '', 100), status: redactText(item?.status || 'unknown', 40), error: redactText(item?.error || '', 350), resultPreview: redactText(item?.resultPreview || '', 350), startedAt: String(item?.startedAt || '').slice(0, 40), finishedAt: String(item?.finishedAt || '').slice(0, 40) })) : [],
      resumedFrom: /^[a-f0-9-]{36}$/i.test(String(value.resumedFrom || '')) ? String(value.resumedFrom) : '',
      snapshotComparison: value.snapshotComparison && typeof value.snapshotComparison === 'object' ? {
        comparable: value.snapshotComparison.comparable === true, unchanged: value.snapshotComparison.unchanged === true,
        changedPaths: Array.isArray(value.snapshotComparison.changedPaths) ? value.snapshotComparison.changedPaths.slice(0, 30).map(item => redactText(item, 240)) : [],
        addedPaths: Array.isArray(value.snapshotComparison.addedPaths) ? value.snapshotComparison.addedPaths.slice(0, 30).map(item => redactText(item, 240)) : [],
        removedPaths: Array.isArray(value.snapshotComparison.removedPaths) ? value.snapshotComparison.removedPaths.slice(0, 30).map(item => redactText(item, 240)) : [],
        unavailablePaths: Array.isArray(value.snapshotComparison.unavailablePaths) ? value.snapshotComparison.unavailablePaths.slice(0, 30).map(item => redactText(item, 240)) : [],
        providerChanged: value.snapshotComparison.providerChanged === true, indexChanged: value.snapshotComparison.indexChanged === true,
        reason: redactText(value.snapshotComparison.reason || '', 120)
      } : null,
      executionSnapshot: normalizeExecutionSnapshot(value.executionSnapshot),
      createdAt: String(value.createdAt || '').slice(0, 40),
      updatedAt: String(value.updatedAt || '').slice(0, 40),
      completedAt: String(value.completedAt || '').slice(0, 40)
    };
  }

  root.RunMindP4 = Object.freeze({ redactText, compactValue, collectPaginationMetadata, summarizeToolResultForContext, planToolBatchExecution, normalizeExecutionSnapshot, createExecutionSnapshot, compareExecutionSnapshots, normalizeCheckpoint, toolResultLimits: TOOL_RESULT_LIMITS });
})(globalThis);
