    'use strict';

    function normalizeSystemManagerOperationResult(result, toolName, args = {}) {
      if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
      const target = String(args.processId ?? args.service ?? args.container ?? args.name ?? args.applicationId ?? args.target ?? args.adapterId ?? 'system').slice(0, 256);
      const action = String(args.action || toolName.replace(/^system_manager_/, '').replaceAll('_', '-') || 'inspect').slice(0, 80);
      const stateVerified = typeof result.actualState === 'string' && typeof result.requestedState === 'string' && result.actualState.toLowerCase() === result.requestedState.toLowerCase();
      const verified = typeof result.verified === 'boolean' ? result.verified
        : typeof result.closed === 'boolean' ? result.closed
          : typeof result.saved === 'boolean' ? result.saved
            : result.installed === true || result.reset === true || result.removed === true || stateVerified || result.exitCode === 0 || result.diagnostics !== undefined || Array.isArray(result.processes) || Array.isArray(result.startupApplications) || Array.isArray(result.applications) || Array.isArray(result.services) || Array.isArray(result.adapters) || Array.isArray(result.items) || Array.isArray(result.matches);
      const accepted = typeof result.accepted === 'boolean' ? result.accepted
        : typeof result.requestAccepted === 'boolean' ? result.requestAccepted
          : typeof result.activationRequested === 'boolean' ? result.activationRequested
            : typeof result.launched === 'boolean' ? result.launched
              : typeof result.activated === 'boolean' ? result.activated
                : typeof result.saved === 'boolean' ? result.saved
                  : Array.isArray(result.closeRequested) ? result.closeRequested.length > 0
                    : typeof result.closed === 'boolean' ? result.closed : verified;
      const completed = typeof result.completed === 'boolean' ? result.completed : (!result.cancelled && verified);
      const success = typeof result.success === 'boolean' ? result.success : (!result.cancelled && verified);
      const hasPaginationMetadata = ['hasMore', 'truncated', 'sourceTruncated', 'itemsTruncated', 'contextTruncated', 'complete'].some(key => Object.prototype.hasOwnProperty.call(result, key));
      const resultSetComplete = hasPaginationMetadata
        ? result.hasMore !== true && result.truncated !== true && result.sourceTruncated !== true && result.itemsTruncated !== true && result.contextTruncated !== true && result.complete !== false
        : undefined;
      const completenessMessage = result.hasMore === true
        ? `This page completed successfully; additional results remain${Number.isFinite(Number(result.nextOffset)) ? ` (next offset ${Number(result.nextOffset)}).` : '.'}`
        : result.truncated === true || result.sourceTruncated === true || result.itemsTruncated === true || result.contextTruncated === true || result.complete === false
          ? 'The operation returned a partial result. Inspect truncation metadata and retrieve missing pages or retry with a smaller bound before claiming completeness.'
          : null;
      return { ...result, success, accepted, completed, verified, ...(resultSetComplete === undefined ? {} : { resultSetComplete }), action: result.action || action, target: result.target || result.application || result.id || target,
        message: completenessMessage || result.message || result.note || (verified ? 'The operation completed and its returned result was verified.' : accepted ? 'The operation was accepted, but its final outcome could not be verified.' : 'The operation did not complete successfully.') };
    }
    async function executeAgentTool(name, args, signal, assistantMessage, taskContext = {}) {
      const previousTool = activeAgentApprovalTool;
      activeAgentApprovalTool = name;
      try {
        if (typeof isAgentToolEnabled === 'function' && !isAgentToolEnabled(name)) {
          throw new Error(`The '${name}' tool is disabled by the active Agent Toolset profile or individual tool preference.`);
        }
        if (Array.isArray(taskContext?.tools) && !taskContext.tools.some(item => item?.function?.name === name)) {
          throw new Error(`The '${name}' tool was not exposed to this Agent task and cannot be executed.`);
        }
        const result = await executeAgentToolInternal(name, args, signal, assistantMessage, taskContext);
        return name.startsWith('system_manager_') ? normalizeSystemManagerOperationResult(result, name, args) : result;
      }
      finally { activeAgentApprovalTool = previousTool; }
    }
    async function searchWebQuery(query, signal, maximum = 8) {
      const base = getConfiguredSearchEndpoint();
      if (!base) throw new Error('Web search is unavailable because no valid SearXNG instance URL is configured.');
      const url = new URL(`${base}/search`); url.searchParams.set('q', String(query || '').slice(0, 500)); url.searchParams.set('format', 'json');
      const response = await fetch(url, { signal, headers: { Accept: 'application/json' } });
      const body = await readBoundedResponseText(response, 4 * 1024 * 1024);
      if (!response.ok) throw new Error(`SearXNG returned HTTP ${response.status}${body ? `: ${body.slice(0, 400)}` : ''}.`);
      let data; try { data = JSON.parse(body); } catch (_) { throw new Error('SearXNG returned invalid JSON.'); }
      return (Array.isArray(data.results) ? data.results : []).slice(0, maximum).map(item => ({ title: item.title || '', url: item.url || '', content: String(item.content || '').slice(0, 1200), published: item.publishedDate || item.published || '' })).filter(item => /^https?:\/\//i.test(item.url));
    }
    function researchDomainRules(value) {
      return (Array.isArray(value) ? value : String(value || '').split(/[\s,;]+/)).map(item => String(item || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^\*\./, '.').replace(/\/$/, '')).filter(Boolean).slice(0, 100);
    }
    function researchDomainMatches(host, rule) {
      const normalized = String(rule || '').replace(/^\./, '').toLowerCase();
      return !!normalized && (host === normalized || host.endsWith(`.${normalized}`));
    }
    function isResearchTaskActive(task = deepResearchTask) { return !!(task && ['running','pausing','resuming'].includes(task.status)); }
    let researchLiveUiLastAt = 0;
    function setResearchLiveOperation(message, toolName = '', argumentPreview = '') {
      if (!isResearchTaskActive()) return;
      deepResearchTask.liveStatus = String(message || '').slice(0, 240);
      deepResearchTask.liveToolCalls = toolName ? [{ name: String(toolName).slice(0, 80), argumentsPreview: String(argumentPreview || '').slice(0, 180) }] : [];
      const now = Date.now();
      if (now - researchLiveUiLastAt >= 140 || !researchLiveOperation.textContent) {
        researchLiveUiLastAt = now;
        renderResearchTask();
      }
    }
    function isResearchDomainAllowed(value, task = isResearchTaskActive() ? deepResearchTask : null) {
      let host; try { host = new URL(value).hostname.toLowerCase(); } catch (_) { return false; }
      if (!task) return true;
      const blocked = researchDomainRules(task?.blockedDomains);
      if (blocked.some(rule => researchDomainMatches(host, rule))) return false;
      const allowed = researchDomainRules(task?.allowedDomains);
      return !allowed.length || allowed.some(rule => researchDomainMatches(host, rule));
    }
    function consumeResearchPages(count = 1) {
      if (!isResearchTaskActive()) return;
      const amount = Math.max(0, Math.min(100, Math.floor(Number(count) || 0)));
      if (deepResearchTask.pagesFetched + amount > deepResearchTask.pageBudget) {
        deepResearchTask.pageBudgetReached = true;
        throw new Error(`Research page budget reached (${deepResearchTask.pageBudget}). Continue with already collected evidence.`);
      }
      deepResearchTask.pagesFetched += amount;
      persistResearchTask();
    }
    async function executeAgentToolInternal(name, args, signal, assistantMessage, taskContext = {}) {
      if (signal.aborted) throw new DOMException('Task cancelled.', 'AbortError');
      const readOnlyTools = new Set(['current_datetime', 'calculate', 'regex_test', 'diagnose_connection', 'validate_json_schema', 'read_pdf', 'inspect_archive', 'infer_dataset_schema', 'fetch_webpage', 'web_search', 'list_files', 'read_file', 'search_files', 'file_info', 'checksum_file', 'compare_files', 'project_overview', 'project_index', 'project_search', 'project_index_overview', 'project_symbol_graph', 'javascript_refactor', 'project_validate', 'project_understanding', 'project_diagnostics', 'verify_project_findings', 'project_mission_control', 'project_test_impact', 'project_change_impact', 'project_release_readiness', 'node_debugger_list_sessions', 'node_debugger_events', 'list_developer_workflows', 'start_developer_workflow', 'validate_json', 'transform_json', 'validate_dataset', 'verify_artifact', 'analyze_csv', 'compare_datasets', 'generate_statistics', 'compare_folders', 'find_duplicates', 'image_metadata', 'read_image', 'extract_links', 'extract_metadata', 'extract_tables', 'read_sitemap', 'read_rss_feed', 'page_to_markdown', 'check_links', 'compare_webpages', 'crawl_website', 'research_topic', 'system_manager_find_applications', 'system_manager_list_startup_applications', 'system_manager_list_adapters', 'system_manager_list_processes', 'system_manager_find_port_owner', 'system_manager_diagnostics', 'system_manager_read_event_log', 'system_manager_investigate_crashes', 'system_manager_resource_monitor', 'system_manager_storage_health', 'system_manager_security_posture', 'system_manager_targeted_network_diagnostics', 'system_manager_health_report', 'runtime_log_correlation', 'development_session_timeline']);
      if (name.startsWith('system_manager_')) {
        if (!systemManagerSettingsCache?.enabled) throw new Error('Windows System Manager is disabled. Enable it in the System Manager menu first.');
        if (deepResearchEnabled || taskContext?.deepResearch || taskContext?.subAgentDepth) throw new Error('System Manager operations are unavailable in Deep Research and delegated sub-agent tasks.');
        if (name === 'system_manager_find_applications') { const query = String(args.query || '').trim(); if (!query) throw new Error('A non-empty application name is required.'); return await callAgentHost('systemManager.apps.list',{query},signal); }
        if (name === 'system_manager_list_startup_applications') return await callAgentHost('systemManager.startup.list',{query:String(args.query||'')},signal);
        if (name === 'system_manager_set_startup_application') return await callAgentHost('systemManager.startup.set',{action:String(args.action||''),name:String(args.name||''),source:String(args.source||''),entryPath:String(args.entry_path||'')},signal);
        if (name === 'system_manager_list_adapters') return await callAgentHost('systemManager.adapters.list',{},signal);
        if (name === 'system_manager_container_action') {
          const action = String(args.action || '').toLowerCase();
          if (!['start','stop','restart'].includes(action) && !loadAgentSettings().autoApproveReads && !taskApprovedReadTools.has(name)) {
            const approved = await requireAgentApproval({ title: 'Allow read-only container inspection?', subtitle: `System Manager · ${action || 'container query'}`, detail: JSON.stringify({ runtime: args.runtime || 'auto', action, container: args.container || '' }), allowForTask: true, toolName: name }, signal);
            if (!approved) return { cancelled: true, message: 'User declined the container inspection.' };
          }
          return await callAgentHost('systemManager.containers.action',{runtime:String(args.runtime||'auto'),action,container:String(args.container||'')},signal);
        }
        if (name === 'system_manager_install_adapter') return await callAgentHost('systemManager.adapters.save',{adapter:args.adapter||{}},signal);
        if (name === 'system_manager_list_processes') return await callAgentHost('systemManager.process.list',{query:String(args.query||'')},signal);
        if (name === 'system_manager_find_port_owner') {
          const port = Number(args.port);
          const protocol = String(args.protocol || 'tcp').toLowerCase();
          if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Provide a TCP/UDP port between 1 and 65535.');
          if (!['tcp','udp'].includes(protocol)) throw new Error('Protocol must be tcp or udp.');
          if (!loadAgentSettings().autoApproveReads && !taskApprovedReadTools.has(name)) {
            const approved = await requireAgentApproval({ title: 'Inspect this local port owner?', subtitle: `System Manager · ${protocol.toUpperCase()} port ${port}`, detail: 'Targeted read-only listener lookup. RunMind will not stop or modify the process using this port.', allowForTask: true, toolName: name }, signal);
            if (!approved) return { cancelled: true, message: 'Port-owner inspection was declined.' };
          }
          return await callAgentHost('systemManager.port.owner', { port, protocol }, signal);
        }
        
        if (name === 'system_manager_diagnostics') return await callAgentHost('systemManager.diagnostics',{},signal);
        if (name === 'system_manager_read_event_log') return await callAgentHost('systemManager.eventLog',{log_name:String(args.log_name||'Application'),hours:args.hours,max_events:args.max_events,event_id:args.event_id,query:String(args.query||'')},signal);
        if (name === 'system_manager_investigate_crashes') return await callAgentHost('systemManager.crashes',{days:args.days,max_events:args.max_events},signal);
        if (name === 'system_manager_resource_monitor') return await callAgentHost('systemManager.resources',{duration_seconds:args.duration_seconds,interval_seconds:args.interval_seconds},signal);
        if (name === 'system_manager_health_report') return await callAgentHost('systemManager.healthReport',{days:args.days,duration_seconds:args.duration_seconds},signal);
        if (name === 'system_manager_scheduled_tasks') {
          const action=String(args.action||'list').toLowerCase();
          if (action==='list' && !loadAgentSettings().autoApproveReads && !taskApprovedReadTools.has(name)) {
            const approved=await requireAgentApproval({title:'Allow read-only Scheduled Task inventory?',subtitle:'System Manager · Scheduled Tasks',detail:JSON.stringify({query:args.query||'',max_results:args.max_results||100}),allowForTask:true,toolName:name},signal);
            if(!approved) return {cancelled:true,message:'Scheduled Task inventory was declined.'};
          }
          return await callAgentHost('systemManager.scheduledTasks',{action,query:String(args.query||''),max_results:args.max_results,task_name:String(args.task_name||''),task_path:String(args.task_path||'')},signal);
        }
        if (name === 'system_manager_storage_health') return await callAgentHost('systemManager.storage',{},signal);
        if (name === 'system_manager_security_posture') return await callAgentHost('systemManager.security',{},signal);
        if (name === 'system_manager_targeted_network_diagnostics') {
          const host=String(args.host||'').trim();
          if(!host) throw new Error('A hostname or IP address is required.');
          return await callAgentHost('systemManager.networkProbe',{host,port:args.port,timeout_seconds:args.timeout_seconds},signal);
        }
        if (name === 'system_manager_service_action') {
          const action = String(args.action || '').toLowerCase();
          if (['list','inspect','config','dependents','dependencies'].includes(action) && !loadAgentSettings().autoApproveReads && !taskApprovedReadTools.has(name)) {
            const approved = await requireAgentApproval({ title: 'Allow read-only Windows service inspection?', subtitle: `System Manager · ${action}`, detail: JSON.stringify({ action, service: args.service || '' }), allowForTask: true, toolName: name }, signal);
            if (!approved) return { cancelled: true, message: 'User declined the service inspection.' };
          }
          return await callAgentHost('systemManager.services.action', {
            action,
            service: String(args.service || ''),
            query: String(args.query || ''),
            publisher: String(args.publisher || ''),
            limit: args.limit,
            offset: args.offset
          }, signal);
        }
        if (name === 'system_manager_launch_application') {
          return await callAgentHost('systemManager.apps.launch',{applicationId:String(args.applicationId||''),arguments:Array.isArray(args.arguments)?args.arguments:[],behavior:String(args.behavior||'')},signal);
        }
        if (name === 'system_manager_set_application_behavior') {
          return await callAgentHost('systemManager.apps.behavior.save',{applicationId:String(args.applicationId||''),behavior:String(args.behavior||'')},signal);
        }
        if (name === 'system_manager_close_application') {
          return await callAgentHost('systemManager.apps.close',{applicationId:String(args.applicationId||'')},signal);
        }
        if (name === 'system_manager_application_action') {
          return await callAgentHost('systemManager.adapters.launch',{adapterId:String(args.adapterId||''),operation:String(args.operation||''),target:String(args.target||''),line:args.line},signal);
        }
        if (name === 'system_manager_open_target') {
          return await callAgentHost('systemManager.open.target',{target:String(args.target||'')},signal);
        }
        if (name === 'system_manager_close_process') {
          return await callAgentHost('systemManager.process.close',{processId:args.processId,expectedName:String(args.expectedName||''),expectedPath:String(args.expectedPath||''),expectedStartedAtUtc:String(args.expectedStartedAtUtc||'')},signal);
        }
        if (name === 'system_manager_terminate_process') {
          return await callAgentHost('systemManager.process.terminate',{processId:args.processId,expectedName:String(args.expectedName||''),expectedPath:String(args.expectedPath||''),expectedStartedAtUtc:String(args.expectedStartedAtUtc||'')},signal);
        }
      }
      if (name === 'runtime_log_correlation') {
        if (deepResearchEnabled || taskContext?.deepResearch || taskContext?.subAgentDepth) throw new Error('Runtime log correlation is disabled in Deep Research and delegated sub-agent tasks.');
        const serverIds = Array.isArray(args.server_ids) ? args.server_ids.slice(0, 8).map(value => String(value || '').trim()).filter(Boolean) : [];
        const debuggerIds = Array.isArray(args.debugger_session_ids) ? args.debugger_session_ids.slice(0, 8).map(value => String(value || '').trim()).filter(Boolean) : [];
        const browserEvents = Array.isArray(args.browser_events) ? args.browser_events.slice(0, 100) : [];
        const apiEvents = Array.isArray(args.api_events) ? args.api_events.slice(0, 100) : [];
        if (!serverIds.length && !debuggerIds.length && !browserEvents.length && !apiEvents.length) throw new Error('Provide exact RunMind server/debugger IDs or bounded browser/API event slices. Correlation never sweeps every workspace or process.');
        for (const [label, rows] of [['browser_events', browserEvents], ['api_events', apiEvents]]) for (const row of rows) if (!row || typeof row !== 'object' || Array.isArray(row) || JSON.stringify(row).length > 8000) throw new Error(`${label} entries must be structured objects no larger than 8 KB each.`);
        for (const id of [...serverIds, ...debuggerIds]) if (id.length > 80 || /[\r\n\0]/.test(id)) throw new Error('Session identifiers must be bounded exact IDs without control characters.');
        if (!loadAgentSettings().autoApproveReads && !taskApprovedReadTools.has(name)) {
          const approved = await requireAgentApproval({ title: 'Read selected runtime logs and debugger events?', subtitle: `${serverIds.length} development server(s) · ${debuggerIds.length} debugger session(s)`, detail: `Server IDs: ${serverIds.join(', ') || '(none)'}\nDebugger session IDs: ${debuggerIds.join(', ') || '(none)'}\n\nThis reads only the exact RunMind-owned server sessions and debugger sessions you named. Debugger events are drained from their bounded in-memory queue. The resulting timeline and correlation identifiers exist only for this response; no log database or persistent join table is created.`, allowForTask: true, toolName: name }, signal);
          if (!approved) return { cancelled: true, message: 'Runtime log correlation was declined.' };
        }
        const timeline = [];
        const tokenMap = new Map();
        const addTokens = (source, text, ref) => {
          const regex = /\b(?:traceparent|trace[_-]?id|request[_-]?id|correlation[_-]?id|journey[_-]?id|x-request-id|x-correlation-id)\b[\s"'=:\[]+([A-Fa-f0-9._:-]{4,128})/ig;
          for (const match of String(text || '').matchAll(regex)) {
            const token = match[1];
            if (!token) continue;
            if (!tokenMap.has(token)) tokenMap.set(token, []);
            tokenMap.get(token).push({ source, reference: ref });
          }
        };
        for (const id of serverIds) {
          const result = await callAgentHost('developmentServer.manage', { action: 'logs', server_id: id }, signal, 20000);
          for (const line of (Array.isArray(result?.logs) ? result.logs : [])) {
            const text = String(line || '').slice(0, 4000);
            const match = text.match(/^(\d{4}-\d\d-\d\dT[^ ]+)\s+\[(stdout|stderr)\]\s+(.*)$/i);
            const timestamp = match?.[1] || null;
            const safeText = (match?.[3] || text).replace(/(Bearer\s+)[^\s]+/gi, '$1[REDACTED]').replace(/((?:token|secret|password|passwd|api[_-]?key|authorization|client[_-]?secret)\s*[:=]\s*)[^\s,;&}]+/gi, '$1[REDACTED]').replace(/([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\/@\s:]+:[^\/@\s]+@/g, '$1[REDACTED]@');
            timeline.push({ timestamp, timestampQuality: timestamp ? 'captured-at-source' : 'unknown', source: 'development-server', sessionId: id, stream: match?.[2] || 'unknown', message: safeText.slice(0, 4000) });
            addTokens('development-server', text, id);
          }
        }
        const safeRuntimeUrl = value => {
          try {
            const raw = String(value || '');
            const url = new URL(raw, 'http://runmind-relative.invalid');
            url.username = ''; url.password = '';
            for (const key of [...url.searchParams.keys()]) if (/(?:token|secret|password|api[_-]?key|authorization|credential|session|^code$)/i.test(key)) url.searchParams.set(key, '[REDACTED]');
            if (url.hash) url.hash = '#[REDACTED]';
            return (url.origin === 'http://runmind-relative.invalid' ? `${url.pathname}${url.search}` : url.href).slice(0, 2000);
          } catch { return String(value || '').slice(0, 1000).replace(/((?:token|secret|password|passwd|api[_-]?key|authorization)\s*=)[^&\s]+/gi, '$1[REDACTED]'); }
        };
        const addExternalEvents = (source, rows) => {
          for (const row of rows) {
            const timestampValue = row.timestamp || row.startedAt || '';
            const timestamp = /^\d{4}-\d\d-\d\dT/.test(String(timestampValue)) ? String(timestampValue).slice(0, 40) : null;
            const message = String(row.message || row.error || '').slice(0, 1600).replace(/(Bearer\s+)[^\s]+/gi, '$1[REDACTED]').replace(/((?:token|secret|password|api[_-]?key|authorization)\s*[:=]\s*)[^\s,;&}]+/gi, '$1[REDACTED]');
            const url = safeRuntimeUrl(row.url || row.path || '');
            const line = `${String(row.method || '').slice(0, 12)} ${url} ${Number.isInteger(row.status) ? row.status : ''} ${message}`.trim();
            timeline.push({ timestamp, timestampQuality: timestamp ? 'supplied-source-time' : 'unknown', source, message: line.slice(0, 2200) });
            addTokens(source, `${line} ${JSON.stringify({ request_id: row.request_id, trace_id: row.trace_id, correlation_id: row.correlation_id, journey_id: row.journey_id })}`, 'supplied-event');
          }
        };
        addExternalEvents('browser', browserEvents);
        addExternalEvents('api', apiEvents);
        const debuggerReadAt = new Date().toISOString();
        for (const id of debuggerIds) {
          const result = await callAgentHost('debugger.sessions.events', { session_id: id, maximum: 100 }, signal, 20000);
          const events = Array.isArray(result?.events) ? result.events : [];
          for (const event of events) {
            const method = String(event?.method || 'inspector-event').slice(0, 100);
            const params = event?.params || {};
            const exception = params?.exceptionDetails?.exception?.description || params?.exceptionDetails?.text || params?.reason || '';
            const safeException = String(exception).slice(0, 1200).replace(/(Bearer\s+)[^\s]+/gi, '$1[REDACTED]').replace(/((?:token|secret|password|passwd|api[_-]?key|authorization)\s*[:=]\s*)[^\s,;&}]+/gi, '$1[REDACTED]');
            const text = `${method} ${safeException}`;
            timeline.push({ timestamp: debuggerReadAt, timestampQuality: 'captured-at-read-not-source', source: 'node-inspector', sessionId: id, event: method, message: text.slice(0, 1400) });
            addTokens('node-inspector', JSON.stringify(event).slice(0, 8000), id);
          }
          for (const stream of ['stdout','stderr']) {
            const output = String(result?.[stream] || '').slice(-12000);
            const safeOutput = output
              .replace(/(Bearer\s+)[^\s]+/gi, '$1[REDACTED]')
              .replace(/((?:token|secret|password|passwd|api[_-]?key|authorization|client[_-]?secret)\s*[:=]\s*)[^\s,;&}]+/gi, '$1[REDACTED]')
              .replace(/([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\/@\s:]+:[^\/@\s]+@/g, '$1[REDACTED]@')
              .replace(/([?&](?:token|secret|password|api[_-]?key|authorization|credential|session|code)=)[^&#\s]+/gi, '$1[REDACTED]');
            if (safeOutput) { timeline.push({ timestamp: debuggerReadAt, timestampQuality: 'captured-at-read-not-source', source: `node-${stream}`, sessionId: id, message: safeOutput }); addTokens(`node-${stream}`, safeOutput, id); }
          }
        }
        timeline.sort((a,b) => String(a.timestamp || '').localeCompare(String(b.timestamp || '')));
        const correlations = [...tokenMap.entries()].filter(([, rows]) => new Set(rows.map(row => row.source)).size > 1).map(([id, sources]) => ({ id, sources }));
        return { success: true, timeline: timeline.slice(-500), timelineCount: timeline.length, correlations, sources: { developmentServers: serverIds.length, debuggerSessions: debuggerIds.length, browserEvents: browserEvents.length, apiEvents: apiEvents.length }, note: 'Correlation identifiers are extracted heuristically from selected server logs, Inspector events and explicitly supplied browser/API event slices. Inspector events are timestamped at read time unless a source timestamp exists. Matching identifiers show shared context, not causality. No persistent join table is created.' };
      }
      if (name.startsWith('mcp_')) return await executeMcpTool(name, args, signal);
      const gitRoutes = {
        git_status: ['status','gitRead'], git_review_snapshot: ['review_snapshot','gitRead'], git_diff: ['diff','gitRead'], git_log: ['log','gitRead'], git_show: ['show','gitRead'], git_branches: ['branches','gitRead'], git_remotes: ['remotes','gitRead'],
        git_stage: ['stage','gitWrite'], git_unstage: ['unstage','gitWrite'], git_commit: ['commit','gitWrite'], git_create_branch: ['create_branch','gitWrite'], git_switch_branch: ['switch_branch','gitWrite'], git_merge: ['merge','gitWrite'], git_revert: ['revert','gitWrite'], git_cherry_pick: ['cherry_pick','gitWrite'], git_stash: ['stash','gitWrite'],
        git_fetch: ['fetch','gitRemote'], git_pull: ['pull','gitRemote'], git_push: ['push','gitRemote'], git_reset_hard: ['reset_hard','gitDestructive'], git_clean: ['clean','gitDestructive'], git_restore: ['restore','gitDestructive'], git_delete_branch: ['delete_branch','gitDestructive']
      };
      const debuggerTools = new Set(['node_debugger_launch','node_debugger_attach','node_debugger_list_sessions','node_debugger_command','node_debugger_events','node_debugger_stop']);
      const runtimeTools = new Set(['node_runtime_diagnostics','node_runtime_cpu_profile','node_runtime_heap_snapshot','node_runtime_memory_monitor']);
      if (name === 'development_server_manage') {
        if (deepResearchEnabled || taskContext?.deepResearch || taskContext?.subAgentDepth) throw new Error('Development server management is disabled in Deep Research and delegated sub-agent tasks. Use the primary Agent session.');
        const action = String(args.action || '').toLowerCase();
        if (!['discover','start','list','reconcile','logs','health','stop'].includes(action)) throw new Error('Choose discover, start, list, reconcile, logs, health, or stop.');
        const contextId = workspaceContext.id;
        const needsWorkspace = action === 'discover' || action === 'start';
        const workspaceStatus = needsWorkspace ? await callAgentHost('process.workspace.status', { contextId }, signal, 10000) : { selected: true };
        if (needsWorkspace && !workspaceStatus?.selected) {
          const selected = await requireAgentApproval({ title: 'Select a native development-server workspace?', subtitle: 'Native process access · current Windows user permissions', detail: 'Choose the local project folder that contains package.json. RunMind will discover and launch project-defined package scripts from this folder. Starting a server runs project code with your Windows account permissions.', risky: true, alwaysAsk: true }, signal);
          if (!selected) return { cancelled: true, message: 'Native workspace selection was declined.' };
          const selection = await callAgentHost('process.selectWorkspace', { contextId }, signal, 120000);
          if (!selection?.selected) return { cancelled: true, message: 'Workspace selection was cancelled.' };
          await syncNativeWorkspaceAccess(signal);
        }
        const payload = { action, working_directory: String(args.working_directory || ''), contextId };
        if (action === 'start') {
          const script = String(args.script || '');
          if (!script) throw new Error('Run discover first, then provide the selected package script name.');
          const discovery = await callAgentHost('developmentServer.manage', { action: 'discover', working_directory: String(args.working_directory || ''), contextId }, signal, 15000);
          const discoveredRelativeDirectory = String(discovery?.working_directory_relative ?? args.working_directory ?? '');
          const selectedScript = (discovery?.scripts || []).find(item => item.name === script);
          if (!selectedScript) throw new Error(`The project does not define package script '${script}'. Run discover to inspect available scripts.`);
          const lifecycleHooks = (discovery?.scripts || []).filter(item => item.name === `pre${script}` || item.name === `post${script}`);
          payload.working_directory = discoveredRelativeDirectory;
          payload.script = script;
          payload.expected_command = String(selectedScript.command || '');
          payload.expected_pre_command = String(lifecycleHooks.find(item => item.name === `pre${script}`)?.command || '');
          payload.expected_post_command = String(lifecycleHooks.find(item => item.name === `post${script}`)?.command || '');
          payload.readiness_url = String(args.readiness_url || '');
          payload.port = args.port;
          payload.readiness_timeout_seconds = args.readiness_timeout_seconds;
          const approved = await requireAgentApproval({ title: 'Start this development server?', subtitle: `${script} · project package script`, detail: `Working directory: ${discoveredRelativeDirectory || '(workspace root)'}\nPackage script: ${script}\nActual command: ${String(selectedScript.command || '(not available)')}\nLifecycle hooks: ${lifecycleHooks.length ? lifecycleHooks.map(item => `${item.name}: ${item.command}`).join(' | ') : '(none detected)'}\nReadiness URL: ${payload.readiness_url || '(not configured)'}\nPort preflight: ${args.port || '(not supplied)'}\n
RunMind will execute this project-defined package.json script using Node.js/npm. Project scripts can execute arbitrary code and inherit your Windows user permissions. The server will remain running after this request. RunMind records the exact process it starts and will not stop external processes.`, risky: true, alwaysAsk: true }, signal);
          if (!approved) return { cancelled: true, message: 'Development server startup was declined.' };
        } else if (action === 'stop') {
          payload.server_id = String(args.server_id || '');
          const approved = await requireAgentApproval({ title: 'Stop this RunMind development server?', subtitle: 'Process-tree termination · RunMind-owned process only', detail: `Server session: ${payload.server_id}\n
RunMind will terminate the process tree only if this host originally launched and still owns the recorded server session. Processes started outside RunMind cannot be stopped here.`, risky: true, alwaysAsk: true }, signal);
          if (!approved) return { cancelled: true, message: 'Development server termination was declined.' };
        } else {
          payload.server_id = String(args.server_id || '');
        }
        return await callAgentHost('developmentServer.manage', payload, signal, action === 'start' ? 110000 : 20000);
      }
      if (name === 'container_workbench') {
        if (deepResearchEnabled || taskContext?.deepResearch || taskContext?.subAgentDepth) throw new Error('Container development operations are disabled in Deep Research and delegated sub-agent tasks.');
        const action = String(args.action || '').toLowerCase();
        const allowed = ['runtime_info','ps','images','volumes','networks','container_inspect','container_logs','container_stats','container_start','container_stop','container_restart','compose_config','compose_ps','compose_up','compose_down','compose_build','compose_logs'];
        if (!allowed.includes(action)) throw new Error('Unsupported container workbench action.');
        const runtime = ['auto','podman','docker'].includes(String(args.runtime || 'auto').toLowerCase()) ? String(args.runtime || 'auto').toLowerCase() : 'auto';
        const compose = action.startsWith('compose_');
        if (compose && !String(args.compose_file || '').trim()) throw new Error('Provide the workspace-relative compose_file returned by your project inspection.');
        const mutating = ['compose_up','compose_down','compose_build','container_start','container_stop','container_restart'].includes(action);
        const containerAction = action.startsWith('container_');
        if (containerAction && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(String(args.container_id || ''))) throw new Error('Provide one exact container_id or container name.');
        const approved = await requireAgentApproval({ title: mutating ? 'Change this Podman/Docker container state?' : 'Inspect this Podman/Docker development environment?', subtitle: `${runtime} · ${action}`, detail: `Selected workspace: ${workspaceContext.folderName || '(native workspace selected separately)'}\nCompose file: ${args.compose_file || '(not applicable)'}\nService: ${args.service || '(all services)'}\nContainer ID: ${args.container_id || '(not applicable)'}\nTail lines: ${Math.max(1, Math.min(500, Number(args.tail_lines) || 100))}\n\nRunMind invokes a fixed Docker/Podman CLI argument list, never a shell command. Build operations can execute Containerfile/Dockerfile instructions. Compose up/down can create or stop services. Compose down never removes named or anonymous volumes. Container logs/config can contain application data; common credential assignments are redacted, but review output before sharing.`, risky: true, alwaysAsk: true }, signal);
        if (!approved) return { cancelled: true, message: 'Container workbench operation was declined.' };
        return await callAgentHost('containers.workbench', { ...args, runtime, action, contextId: workspaceContext.id, working_directory: String(args.working_directory || '') }, signal, Math.max(30000, Math.min(210000, (Number(args.timeout_seconds) || 60) * 1000 + 15000)));
      }
      if (name === 'sqlite_workbench') {
        if (deepResearchEnabled || taskContext?.deepResearch || taskContext?.subAgentDepth) throw new Error('SQLite workbench operations are disabled in Deep Research and delegated sub-agent tasks.');
        const action = String(args.action || '').toLowerCase();
        if (!['inspect','tables','schema','query','execute'].includes(action)) throw new Error('SQLite action must be inspect, tables, schema, query or execute.');
        if (!String(args.database_path || '').trim()) throw new Error('Provide an existing workspace-relative SQLite database path.');
        if (action === 'execute' || !loadAgentSettings().autoApproveReads && !taskApprovedReadTools.has(name)) {
          const approved = await requireAgentApproval({ title: action === 'execute' ? 'Execute this SQLite statement?' : 'Inspect this SQLite database?', subtitle: `${action} · ${String(args.database_path).slice(0, 160)}`, detail: `Database: ${String(args.database_path).slice(0, 500)}\nSQL: ${String(args.sql || '(generated read-only metadata query)').slice(0, 4000)}\nParameters: ${Array.isArray(args.parameters) ? args.parameters.length : 0}\n\nDatabase paths are restricted to the selected workspace. Query mode opens the database read-only and accepts one SELECT/WITH/EXPLAIN or allowlisted read-only PRAGMA statement. Execute mode runs exactly one parameterized statement in an immediate transaction and requires fresh approval. No migrations, schema creation or automatic file creation are performed.`, risky: action === 'execute', alwaysAsk: action === 'execute', allowForTask: action !== 'execute', toolName: name }, signal);
          if (!approved) return { cancelled: true, message: 'SQLite operation was declined.' };
        }
        return await callAgentHost('sqlite.run', { ...args, contextId: workspaceContext.id, working_directory: String(args.working_directory || '') }, signal, action === 'execute' ? 60000 : 45000);
      }
      if (name === 'openapi_contract_test') {
        if (deepResearchEnabled || taskContext?.deepResearch || taskContext?.subAgentDepth) throw new Error('OpenAPI contract testing is disabled in Deep Research and delegated sub-agent tasks.');
        if (!String(args.spec_path || '').trim() || !String(args.base_url || '').trim()) throw new Error('Provide both a workspace-relative OpenAPI specification path and an explicit HTTP(S) base_url.');
        const base = new URL(String(args.base_url));
        if (!['http:','https:'].includes(base.protocol) || base.username || base.password || base.hash || base.search) throw new Error('base_url must be HTTP/HTTPS without credentials, query or fragment.');
        const includeMutations = args.include_mutations === true;
        const approved = await requireAgentApproval({ title: 'Run OpenAPI contract tests against this API?', subtitle: `${base.origin}${base.pathname} · ${String(args.spec_path).slice(0, 160)}`, detail: `OpenAPI document: ${String(args.spec_path).slice(0, 500)}\nTarget base URL: ${base.href}\nMutating methods included: ${includeMutations ? 'YES (POST/PUT/PATCH/DELETE)' : 'NO (GET/HEAD/OPTIONS only)'}\nMaximum generated operations: ${Math.max(1, Math.min(20, Number(args.max_operations) || 20))}\n\nRunMind uses the explicit base_url, not the server URL embedded in the specification. Only local JSON Pointer references are supported. OpenAPI 3.0/3.1 JSON is built in; YAML requires an already-installed yaml or js-yaml package. Request operations are generated only when required parameters and request bodies have explicit examples/defaults/enums. Every HTTP operation is live; even GET may have application side effects. Responses remain on the approved base URL origin.`, risky: true, alwaysAsk: true }, signal);
        if (!approved) return { cancelled: true, message: 'OpenAPI contract test was declined.' };
        return await callAgentHost('openapi.test.run', { ...args, contextId: workspaceContext.id, base_url: base.href, working_directory: String(args.working_directory || '') }, signal, 210000);
      }
      if (name === 'playwright_run') {
        if (deepResearchEnabled || taskContext?.deepResearch || taskContext?.subAgentDepth) throw new Error('Playwright browser automation is disabled in Deep Research and delegated sub-agent tasks. Run it from the primary Agent session with explicit approval.');
        const actions = Array.isArray(args.actions) ? args.actions.slice(0, 30) : [];
        if (!actions.length || actions.length > 30) throw new Error('Provide between 1 and 30 structured Playwright actions.');
        const selectorActions = new Set(['click','fill','press','check','uncheck','select_option','wait_for','expect_text','expect_visible','expect_hidden','read_text','count']);
        const valueActions = new Set(['goto','fill','press','select_option','expect_text','expect_url','expect_title']);
        for (let index = 0; index < actions.length; index++) {
          const item = actions[index];
          const action = String(item?.action || '').toLowerCase();
          if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`Playwright action ${index + 1} must be an object.`);
          if (typeof item.selector !== 'string') throw new Error(`Playwright action ${index + 1} ('${action || 'unknown'}') is missing the required string property 'selector'. Use inspect_page.interactiveElements[].selectorHint for real page selectors; use an empty string only when the action does not target an element.`);
          if (typeof item.value !== 'string') throw new Error(`Playwright action ${index + 1} ('${action || 'unknown'}') is missing the required string property 'value'. Supply the action's value, or an empty string when no value is used.`);
          if (selectorActions.has(action) && !item.selector.trim()) throw new Error(`Playwright action ${index + 1} ('${action}') requires a non-empty selector. Inspect the page and use a real selectorHint; do not guess or use the ARIA role name as a CSS selector.`);
          if (valueActions.has(action) && !item.value) throw new Error(`Playwright action ${index + 1} ('${action}') requires a non-empty value.`);
        }
        const expectedPolicyBlocks = Array.isArray(args.expected_policy_blocks) ? args.expected_policy_blocks.slice(0, 12) : [];
        for (let index = 0; index < expectedPolicyBlocks.length; index++) {
          const item = expectedPolicyBlocks[index];
          if (!item || !['cors','csp','mixed-content'].includes(String(item.type || '').toLowerCase())) throw new Error(`Expected policy block ${index + 1} must specify cors, csp, or mixed-content.`);
          if (!String(item.url_contains || '').trim() && !String(item.message_contains || '').trim()) throw new Error(`Expected policy block ${index + 1} must include url_contains or message_contains so it cannot hide unrelated browser events.`);
        }
        const browser = ['chromium','firefox','webkit'].includes(String(args.browser || 'chromium').toLowerCase()) ? String(args.browser || 'chromium').toLowerCase() : 'chromium';
        const channel = ['auto','bundled','msedge','chrome'].includes(String(args.channel || 'auto').toLowerCase()) ? String(args.channel || 'auto').toLowerCase() : 'auto';
        const preview = actions.map((item, index) => `${index + 1}. ${String(item.action || 'unknown')}${item.selector ? ` · ${String(item.selector).slice(0, 160)}` : ''}${item.value ? ` · ${String(item.value).slice(0, 240)}` : ''}`).join('\n');
        const approved = await requireAgentApproval({ title: 'Run this Playwright browser test?', subtitle: `${browser} · ${channel} browser channel · isolated temporary context`, detail: `Project workspace: ${workspaceContext.folderName || '(native workspace selected separately)'}\nWorking directory: ${String(args.working_directory || '(workspace root)')}\nTimeout: ${Math.max(15, Math.min(300, Number(args.timeout_seconds) || 120))} seconds\n\nActions:\n${preview}\nExpected browser policy blocks: ${expectedPolicyBlocks.length ? JSON.stringify(expectedPolicyBlocks) : '(none)'}\n\nWeb pages execute their own code and may perform network or application-side effects. RunMind uses a fresh ephemeral context, does not persist cookies or login state, and exposes no arbitrary JavaScript evaluation. Screenshots are saved locally. ${args.capture_trace === true ? 'A Playwright trace with DOM snapshots and screenshots will also be saved locally; it may contain page content and should be treated as sensitive.' : 'Trace capture is disabled.'} Every run is separately approved.`, risky: true, alwaysAsk: true }, signal);
        if (!approved) return { cancelled: true, message: 'Playwright browser run was declined.' };
        return await callAgentHost('playwright.run', { browser, channel, actions, expected_policy_blocks: expectedPolicyBlocks, capture_trace: args.capture_trace === true, working_directory: String(args.working_directory || ''), timeout_seconds: args.timeout_seconds, contextId: workspaceContext.id }, signal, Math.max(30000, Math.min(315000, (Number(args.timeout_seconds) || 120) * 1000 + 15000)));
      }
      if (name === 'api_test_run') {
        if (deepResearchEnabled || taskContext?.deepResearch || taskContext?.subAgentDepth) throw new Error('API/backend testing is disabled in Deep Research and delegated sub-agent tasks. Run it from the primary Agent session with explicit approval.');
        const requests = Array.isArray(args.requests) ? args.requests.slice(0, 20) : [];
        if (!requests.length || requests.length > 20) throw new Error('Provide between 1 and 20 API requests.');
        let base;
        try { base = new URL(String(args.base_url || '')); } catch { throw new Error('Provide an absolute HTTP or HTTPS base_url.'); }
        if (!['http:','https:'].includes(base.protocol) || base.username || base.password || base.hash || base.search) throw new Error('API base_url must use HTTP/HTTPS without credentials, a query, or a fragment.');
        const timeoutSeconds = Math.max(5, Math.min(120, Number(args.timeout_seconds) || 60));
        const preview = requests.map((item, index) => {
          const method = String(item.method || 'GET').toUpperCase();
          const rawTarget = String(item.path || '/');
          const targetPath = rawTarget.split('?')[0].slice(0, 160);
          const queryNames = rawTarget.includes('?') ? [...new URLSearchParams(rawTarget.split('?').slice(1).join('?')).keys()].slice(0, 12) : [];
          const target = `${targetPath}${queryNames.length ? `?${queryNames.map(key => `${key}=[value]`).join('&')}` : ''}`;
          const headerNames = item.headers && typeof item.headers === 'object' ? Object.keys(item.headers).slice(0, 20).join(', ') : '';
          const body = item.body_json !== undefined ? ' · JSON body supplied' : item.body_text !== undefined ? ' · text body supplied' : '';
          return `${index + 1}. ${method} ${target}${body}${headerNames ? ` · headers: ${headerNames}` : ''}`;
        }).join('\n');
        const approved = await requireAgentApproval({ title: 'Run these API/backend tests?', subtitle: `${base.origin}${base.pathname} · ${requests.length} HTTP requests`, detail: `Selected project workspace: ${workspaceContext.folderName || '(native workspace selected separately)'}\nBase URL: ${base.origin}${base.pathname}\nPer-request timeout: ${timeoutSeconds} seconds\n\nRequests:\n${preview}\n\nThis executes real HTTP requests as your Windows user. POST/PUT/PATCH/DELETE and even GET endpoints may change application state. All requests and redirects are restricted to the base URL origin. Secrets may be supplied with {{env:VARIABLE_NAME}} placeholders; their values are not shown in this approval. Responses are bounded and common credential fields are redacted.`, risky: true, alwaysAsk: true }, signal);
        if (!approved) return { cancelled: true, message: 'API/backend test run was declined.' };
        return await callAgentHost('api.test.run', { base_url: base.href, requests, timeout_seconds: timeoutSeconds, working_directory: String(args.working_directory || ''), contextId: workspaceContext.id }, signal, Math.min(300000, Math.max(30000, requests.length * timeoutSeconds * 1000 + 15000)));
      }
      if ((debuggerTools.has(name) || runtimeTools.has(name)) && (deepResearchEnabled || taskContext?.deepResearch || taskContext?.subAgentDepth))
        throw new Error('Node.js debugger and runtime profiling access is disabled in Deep Research and delegated sub-agent tasks. Use the primary Agent session with explicit approval.');
      if (name === 'node_runtime_diagnostics')
        return await callAgentHost('debugger.runtime.diagnostics', { session_id: String(args.session_id || '') }, signal, 20000);
      if (name === 'node_runtime_cpu_profile') {
        const action = String(args.action || '').toLowerCase();
        if (!['start','stop'].includes(action)) throw new Error('CPU profile action must be start or stop.');
        if (action === 'start') {
          const approved = await requireAgentApproval({ title: 'Start Node.js CPU profiling?', subtitle: 'V8 Profiler · adds runtime overhead', detail: `Session: ${String(args.session_id || '')}\nSampling interval: 1,000 microseconds\n\nProfiling continues until explicitly stopped or the debugger session closes.`, risky: true, alwaysAsk: true }, signal);
          if (!approved) return { cancelled: true, message: 'CPU profiling was declined.' };
        }
        return await callAgentHost('debugger.runtime.cpuProfile', { session_id: String(args.session_id || ''), action }, signal, 45000);
      }
      if (name === 'node_runtime_heap_snapshot') {
        const approved = await requireAgentApproval({ title: 'Capture a Node.js heap snapshot?', subtitle: 'V8 HeapProfiler · may pause the target and consume substantial memory', detail: `Session: ${String(args.session_id || '')}\nMaximum artifact size: 128 MB\n\nThe snapshot is stored locally under %LOCALAPPDATA%\\RunMind\\RuntimeArtifacts.`, risky: true, alwaysAsk: true }, signal);
        if (!approved) return { cancelled: true, message: 'Heap snapshot capture was declined.' };
        return await callAgentHost('debugger.runtime.heapSnapshot', { session_id: String(args.session_id || '') }, signal, 180000);
      }
      if (name === 'node_runtime_memory_monitor') {
        const action = String(args.action || '').toLowerCase();
        if (!['start','stop','read'].includes(action)) throw new Error('Memory monitor action must be start, stop, or read.');
        if (action === 'start') {
          const approved = await requireAgentApproval({ title: 'Start Node.js memory monitoring?', subtitle: 'Runtime sampling · bounded background collection', detail: `Session: ${String(args.session_id || '')}\nInterval: ${Math.max(1000, Math.min(60000, Number(args.interval_ms) || 2000))} ms\nDuration: ${Math.max(5, Math.min(600, Number(args.duration_seconds) || 60))} seconds\nRetained samples: maximum 120`, risky: true, alwaysAsk: true }, signal);
          if (!approved) return { cancelled: true, message: 'Memory monitoring was declined.' };
        }
        return await callAgentHost('debugger.runtime.memoryMonitor', { session_id: String(args.session_id || ''), action, interval_ms: args.interval_ms, duration_seconds: args.duration_seconds }, signal, 20000);
      }
      if (name === 'node_debugger_launch') {
        const scriptPath = String(args.script_path || '').trim();
        if (!scriptPath || scriptPath.startsWith('/') || /^[A-Za-z]:[\\/]/.test(scriptPath)) throw new Error('Provide a workspace-relative script_path.');
        const commandArguments = Array.isArray(args.arguments) ? args.arguments.map(value => String(value)) : [];
        const workingDirectory = String(args.working_directory || '').trim();
        const approved = await requireAgentApproval({ title: 'Launch this Node.js script under the debugger?', subtitle: 'Node Inspector · current Windows user permissions', detail: `Script: ${scriptPath}\nArguments: ${JSON.stringify(commandArguments)}\nWorking directory: ${workingDirectory || '(workspace root)'}\n\nRunMind starts Node.js with --inspect-brk bound only to 127.0.0.1. The debugger can inspect application state and evaluate expressions; evaluation requires a separate approval. The script runs with your Windows account permissions and is not sandboxed.`, risky: true, alwaysAsk: true }, signal);
        if (!approved) return { cancelled: true, message: 'Node.js debug launch was declined.' };
        return await callAgentHost('debugger.launch', { script_path: scriptPath, arguments: commandArguments, working_directory: workingDirectory, contextId: workspaceContext.id }, signal, 45000);
      }
      if (name === 'node_debugger_attach') {
        const port = Number(args.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Provide a valid local Node Inspector port.');
        const approved = await requireAgentApproval({ title: 'Attach to this local Node.js debugger?', subtitle: 'Node Inspector · loopback only', detail: `Inspector port: 127.0.0.1:${port}\n\nAttaching grants RunMind access to pause execution, inspect application state, and evaluate expressions. Evaluation requires a separate approval. RunMind refuses non-loopback Inspector endpoints.`, risky: true, alwaysAsk: true }, signal);
        if (!approved) return { cancelled: true, message: 'Node.js debugger attachment was declined.' };
        return await callAgentHost('debugger.attach', { port, working_directory: '', contextId: workspaceContext.id }, signal, 20000);
      }
      if (name === 'node_debugger_list_sessions') return await callAgentHost('debugger.sessions.list', {}, signal);
      if (name === 'node_debugger_events') return await callAgentHost('debugger.sessions.events', { session_id: String(args.session_id || ''), maximum: args.maximum }, signal);
      if (name === 'node_debugger_command') {
        const action = String(args.action || '').toLowerCase();
        const allowed = ['pause','resume','step_over','step_into','step_out','pause_on_exceptions','set_breakpoint','remove_breakpoint','stack','inspect_scope','evaluate','scripts'];
        if (!allowed.includes(action)) throw new Error(`Unsupported debugger action. Allowed: ${allowed.join(', ')}.`);
        if (action === 'evaluate') {
          const expression = String(args.expression || '').trim();
          if (!expression || expression.length > 8192) throw new Error('Provide a non-empty expression no longer than 8 KB.');
          const approved = await requireAgentApproval({ title: 'Evaluate an expression in the paused Node.js process?', subtitle: 'Node Inspector · executes in the target process', detail: `Expression:\n${expression}\n\nV8 side-effect checks are enabled, but debugger evaluation is powerful and may access application state.`, risky: true, alwaysAsk: true }, signal);
          if (!approved) return { cancelled: true, message: 'Debugger expression evaluation was declined.' };
        }
        return await callAgentHost('debugger.sessions.command', { session_id: String(args.session_id || ''), action, path: String(args.path || ''), line: args.line, column: args.column, breakpoint_id: String(args.breakpoint_id || ''), object_id: String(args.object_id || ''), expression: String(args.expression || ''), call_frame_id: String(args.call_frame_id || ''), exception_state: String(args.exception_state || ''), contextId: workspaceContext.id }, signal, 20000);
      }
      if (name === 'node_debugger_stop') {
        const terminate = args.terminate_process === true;
        if (terminate) {
          const approved = await requireAgentApproval({ title: 'Terminate the Node.js debug process?', subtitle: 'Process termination · process started by RunMind only', detail: `Session: ${String(args.session_id || '')}\n\nRunMind will terminate the process tree only if it originally launched that process. Attached external processes can only be detached.`, risky: true, alwaysAsk: true }, signal);
          if (!approved) return { cancelled: true, message: 'Node.js process termination was declined.' };
        }
        return await callAgentHost('debugger.sessions.stop', { session_id: String(args.session_id || ''), terminate_process: terminate }, signal, 10000);
      }
      if (['select_native_workspace','powershell_execute','run_native_command'].includes(name) && (deepResearchEnabled || taskContext?.deepResearch))
        throw new Error('Native process execution is disabled in Deep Research and delegated sub-agent tasks. Use Agent Mode for explicitly approved local execution.');
      if (name === 'select_native_workspace') {
        const contextId = workspaceContext.id;
        const existing = await callAgentHost('process.workspace.status', { contextId }, signal, 10000);
        if (existing?.selected) {
          await activateNativeWorkspace(existing);
          return { ...existing, alreadySelected: true, unified: true, message: `Workspace '${existing.folder || 'selected folder'}' is already selected for this chat. Agent file access, Git and native developer tools share it; no second folder picker was opened.` };
        }
        const approved = await requireAgentApproval({ title: 'Select a native execution workspace?', subtitle: 'Native process access · this chat window only', detail: 'Choose the one canonical project workspace. RunMind will use it for Agent file operations, Git, PowerShell, native executables, servers, debugging, API tests and Playwright. This does not sandbox native processes.', risky: true, alwaysAsk: true }, signal);
        if (!approved) return { cancelled: true };
        const result = await callAgentHost('process.selectWorkspace', { contextId }, signal);
        if (result?.selected) {
          await activateNativeWorkspace(result);
          return { ...result, unified: true, message: `Workspace selected: ${result.folder}. All Agent and native developer tools now share this root; every process invocation still requires fresh approval.` };
        }
        return result;
      }
      if (name === 'powershell_execute') {
        const script = String(args.script || '');
        if (!script.trim()) throw new Error('Provide a non-empty PowerShell script.');
        const workingDirectory = String(args.working_directory || '').trim();
        const approved = await requireAgentApproval({ title: 'Run this PowerShell script?', subtitle: 'Native process · current Windows user permissions', detail: `Working directory: ${workingDirectory || '(workspace root)'}
Timeout: ${Math.max(1, Math.min(900, Number(args.timeout_seconds) || 300))} seconds

Script:
${script}

PowerShell is not sandboxed and may access files and resources available to your Windows account.`, risky: true, alwaysAsk: true }, signal);
        if (!approved) return { cancelled: true, message: 'PowerShell execution was declined.' };
        return await callAgentHost('process.powershell', { script, working_directory: workingDirectory, timeout_seconds: args.timeout_seconds, contextId: workspaceContext.id }, signal, Math.max(60000, Math.min(930000, (Number(args.timeout_seconds) || 300) * 1000 + 15000)));
      }
      if (name === 'run_native_command') {
        const executable = String(args.executable || '').trim();
        const commandArguments = Array.isArray(args.arguments) ? args.arguments.map(value => String(value)) : [];
        if (!executable) throw new Error('Provide an executable name ending in .exe.');
        const workingDirectory = String(args.working_directory || '').trim();
        const approved = await requireAgentApproval({ title: `Run ${executable}?`, subtitle: 'Native executable · current Windows user permissions', detail: `Executable: ${executable}
Arguments:
${commandArguments.map((value, index) => `${index + 1}. ${value}`).join('\n') || '(none)'}
Working directory: ${workingDirectory || '(workspace root)'}
Timeout: ${Math.max(1, Math.min(900, Number(args.timeout_seconds) || 300))} seconds

The process is not sandboxed and runs with your Windows account permissions.`, risky: true, alwaysAsk: true }, signal);
        if (!approved) return { cancelled: true, message: 'Native command execution was declined.' };
        return await callAgentHost('process.run', { executable, arguments: commandArguments, working_directory: workingDirectory, timeout_seconds: args.timeout_seconds, contextId: workspaceContext.id }, signal, Math.max(60000, Math.min(930000, (Number(args.timeout_seconds) || 300) * 1000 + 15000)));
      }
      if (name === 'git_select_repository') {
        const approved = await requireAgentApproval({ title: 'Use the selected workspace as a Git repository?', subtitle: 'Shared workspace · Git actions still require their own approval', detail: 'RunMind reuses the already selected workspace; it will not ask you to choose the same folder again. The folder must contain a local .git directory.', risky: true, alwaysAsk: true, permissionCategory: 'gitWrite' }, signal);
        if (!approved) return { cancelled: true };
        const result = await callAgentHost('git.select', { contextId: workspaceContext.id }, signal);
        if (result?.selected) await syncNativeWorkspaceAccess(signal);
        return result;
      }
      if (name === 'git_clone') {
        const rawUrl = String(args.url || '').trim();
        let cloneUrl; try { cloneUrl = new URL(rawUrl); } catch (_) { throw new Error('Provide a valid absolute HTTP or HTTPS Git URL.'); }
        if (!['http:','https:'].includes(cloneUrl.protocol) || cloneUrl.username || cloneUrl.password || cloneUrl.hash) throw new Error('Git clone requires an HTTP or HTTPS URL without embedded credentials or fragments.');
        for (const key of cloneUrl.searchParams.keys()) if (/(?:token|secret|password|api.?key|credential|authorization|signature)/i.test(key)) throw new Error('Credential-like URL query parameters are not allowed. Configure credentials with Windows Git Credential Manager.');
        const url = cloneUrl.href;
        const approved = await requireAgentApproval({ title: 'Clone this Git repository?', subtitle: 'Remote operation · writes into a new local directory', detail: `Repository: ${url}
Destination folder: ${String(args.directory || '(derived from repository URL)')}
Git credentials, if required, must already be configured in Windows.`, risky: true, permissionCategory: 'gitRemote' }, signal);
        if (!approved) return { cancelled: true };
        const result = await callAgentHost('git.clone', { url, directory: args.directory || '', contextId: workspaceContext.id }, signal, 20 * 60 * 1000, progress => { const message = String(progress.message || '').trim().slice(-240); if (message) agentSkillsStatus.textContent = `Git clone: ${message}`; });
        if (result?.cloned) {
          const access = await syncNativeWorkspaceAccess(signal);
          result.unifiedWorkspace = !!access?.selected;
          result.workspaceMessage = access?.selected
            ? 'The cloned repository is now the single workspace for Agent file access, Git and native developer tools.'
            : 'The repository cloned successfully, but its workspace adapter could not be activated. Reconnect the workspace.';
        }
        return result;
      }
      if (gitRoutes[name]) {
        const [action, category] = gitRoutes[name];
        const detail = ['fetch','pull','push'].includes(action)
          ? `Action: ${action}
Remote: ${String(args.remote || '')}
Branch: ${String(args.branch || '')}`
          : action === 'commit' ? `Commit message:
${String(args.message || '')}
Git hooks may execute during commit.`
            : action === 'reset_hard' ? `Reset target: ${String(args.target || '')}
This discards local working-tree and index changes.`
              : action === 'clean' ? 'git clean -fd will permanently remove untracked files and directories in the selected repository.'
                : action === 'restore' ? `Discard working-tree changes in:
${(args.paths || []).join('\n')}`
                  : JSON.stringify(args, null, 2);
        const approved = await requireAgentApproval({ title: `Allow Git ${action.replace('_',' ')}?`, subtitle: `Git · ${category === 'gitDestructive' ? 'destructive' : category === 'gitRemote' ? 'remote' : category === 'gitWrite' ? 'repository write' : 'read-only'}`, detail: `${detail}
Repository: selected native Git folder${category !== 'gitRead' ? '\nGit hooks or configured helpers may execute as part of this operation.' : ''}`, risky: category !== 'gitRead', alwaysAsk: category === 'gitDestructive' || action === 'commit', permissionCategory: category }, signal);
        if (!approved) return { cancelled: true, message: 'Git operation was not run because approval was declined.' };
        return await callAgentHost('git.run', { action, ...args, contextId: workspaceContext.id }, signal);
      }
      if (name === 'download_file') {
        const rawUrl = String(args.url || '').trim();
        let target; try { target = new URL(rawUrl); } catch (_) { throw new Error('Provide a valid absolute HTTP or HTTPS URL.'); }
        if (!['http:','https:'].includes(target.protocol) || target.username || target.password) throw new Error('Downloads require a credential-free HTTP or HTTPS URL.');
        const approved = await requireAgentApproval({ title: 'Download this file?', subtitle: 'Network access · writes a new local file', detail: `URL: ${target.href}
Filename: ${String(args.filename || '(from URL)')}
Expected SHA-256: ${String(args.sha256 || '(not supplied)')}`, risky: true, permissionCategory: 'downloads' }, signal);
        if (!approved) return { cancelled: true };
        if (agentDirectoryHandle) {
          let download;
          try {
            download = await makeWebpageDownload(target, signal, args.filename, false);
          } catch (browserError) {
            if (signal?.aborted || browserError?.name === 'AbortError') throw browserError;
            const reason = String(browserError?.message || browserError);
            const fallbackEligible = /failed to fetch|networkerror|network request failed|cors|10 mb size limit|load failed|failed to load/i.test(reason);
            if (!fallbackEligible || !window.chrome?.webview) throw browserError;
            const native = await callAgentHost('download.file', { url: target.href, filename: args.filename || '', sha256: args.sha256 || '' }, signal, 2 * 60 * 60 * 1000, progress => { agentSkillsStatus.textContent = `Native download: ${formatBytes(progress.bytes)}${progress.total ? ` / ${formatBytes(progress.total)} (${Math.min(100, Math.round(progress.bytes / progress.total * 100))}%)` : ''}`; });
            return { ...native, transport: 'native-resumable', browserFallbackReason: reason.slice(0, 400) };
          }
          const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await download.blob.arrayBuffer()));
          const hash = [...digest].map(value => value.toString(16).padStart(2, '0')).join('');
          if (args.sha256 && hash.toLowerCase() !== String(args.sha256).trim().toLowerCase()) throw new Error(`SHA-256 checksum mismatch: expected ${args.sha256}, received ${hash}.`);
          const written = await writeWorkspaceFile(download.filename, download.blob, false);
          return { saved: true, path: written.path, folder: agentDirectoryHandle.name || 'selected folder', bytes: written.bytes, source: target.href, sha256: hash, transport: 'browser' };
        }
        if (!window.chrome?.webview) throw new Error('Choose a workspace folder to save through the browser, or run RunMind in a desktop host for the resumable native downloader.');
        return await callAgentHost('download.file', { url: target.href, filename: args.filename || '', sha256: args.sha256 || '' }, signal, 2 * 60 * 60 * 1000, progress => { agentSkillsStatus.textContent = `Native download: ${formatBytes(progress.bytes)}${progress.total ? ` / ${formatBytes(progress.total)} (${Math.min(100, Math.round(progress.bytes / progress.total * 100))}%)` : ''}`; });
      }
      if (name === 'list_available_tools') {
        const definitions = Array.isArray(taskContext?.tools) ? taskContext.tools : (Array.isArray(activeToolDefinitions) ? activeToolDefinitions : []);
        const allTools = definitions.map(item => {
          const definition = item?.function || {};
          const name = String(definition.name || '');
          const category = name.startsWith('mcp_') ? 'MCP'
            : name.startsWith('system_manager_') ? 'System Manager'
              : name.startsWith('git_') ? 'Git'
                : name.startsWith('project_') ? 'Project'
                  : ['list_agent_skills','load_agent_skill'].includes(name) ? 'Skills'
                    : ['powershell_execute','run_native_command','select_native_workspace','download_file'].includes(name) ? 'Native'
                      : ['web_search','fetch_webpage','research_topic','extract_links','extract_metadata','extract_tables','read_sitemap','read_rss_feed','page_to_markdown','check_links','compare_webpages','crawl_website'].includes(name) ? 'Web'
                        : ['list_files','read_file','create_file','edit_file','delete_file','copy_file','move_file','rename_file','search_files','file_info','checksum_file','compare_files'].includes(name) ? 'Workspace'
                          : name.startsWith('image_') || name.startsWith('create_chart') || name.startsWith('create_diagram') ? 'Artifacts' : 'Agent';
          const group = typeof agentToolsetGroupForName === 'function' ? agentToolsetGroupForName(name) : 'core';
          const execution = typeof getAgentToolExecutionSummary === 'function' ? getAgentToolExecutionSummary(name, taskContext?.toolExecutionLedger) : { executed: false, executionCount: 0, lastResult: 'not-executed', lastResultMessage: '' };
          return { name, category, group, availability: 'exposed-now', ...execution, description: String(definition.description || '').slice(0, 1200), required: Array.isArray(definition.parameters?.required) ? definition.parameters.required : [], parameters: Object.keys(definition.parameters?.properties || {}) };
        }).filter(item => item.name).sort((a,b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
        const requestedOffset = Number(args.offset) || 0;
        const offset = Math.max(0, Math.min(allTools.length, Number.isFinite(requestedOffset) ? Math.floor(requestedOffset) : 0));
        const limit = Math.max(1, Math.min(200, Math.floor(Number(args.limit) || 100)));
        const tools = allTools.slice(offset, offset + limit);
        const nextOffset = offset + tools.length;
        const report = typeof getAgentToolsetReport === 'function' ? getAgentToolsetReport(getAgentToolsetCatalog(), definitions, taskContext?.toolExecutionLedger) : null;
        return { scope: 'current-agent-session', host: window.chrome?.webview ? 'native-desktop-host' : 'browser-preview', total: allTools.length, offset, limit, count: tools.length, hasMore: nextOffset < allTools.length, nextOffset: nextOffset < allTools.length ? nextOffset : null, tools, mcpExposure: typeof getMcpToolExposureReport === 'function' ? getMcpToolExposureReport() : undefined, providerCompatibility: taskContext?.providerCompatibility || (typeof getAgentToolCompatibilityReport === 'function' ? getAgentToolCompatibilityReport(taskContext?.selection, definitions) : undefined), toolsets: report ? { profile: report.profileName, groups: report.groups, discoverable: report.total, exposed: report.exposed, disabledByPreference: report.disabled, executed: report.executed, failed: report.failed, unverified: report.unverified, cancelled: report.cancelled, excluded: report.tools.filter(item => !item.exposedNow).slice(0, 200) } : undefined, note: 'The tools array is the exact definition set exposed to this Agent task. mcpExposure separately reports how many advertised MCP tools are directly exposed as individual schemas versus available through on-demand schema retrieval and generic execution; no dynamic MCP tool is removed from the catalogue. providerCompatibility checks endpoint transport and local schema structure, not model-level tool-call behavior; use the provider smoke-test script for a real model probe. executed/lastResult summarize recorded operations in this task ledger; unverified is distinct from failure. Toolset metadata summarizes current preferences and runtime availability; native permissions and host-side checks remain authoritative. Use offset=nextOffset to retrieve another page when hasMore is true.' };
      }
      if (name === 'list_agent_skills') {
        const skills = await discoverAgentSkills(signal);
        return { skills: skills.map(skill => ({ ...skill, loaded: (workspaceContext.enabledSkills || []).includes(skill.name) })), count: skills.length, sources: [{ scope: 'builtin', supported: !!window.chrome?.webview, authorized: !!window.chrome?.webview, location: 'application-bundled Skills' }, { scope: 'global', supported: !!window.chrome?.webview, authorized: !!window.chrome?.webview, location: '%LOCALAPPDATA%\\RunMind\\Skills' }, { scope: 'project', supported: true, authorized: !!agentDirectoryHandle, location: '.agents/skills' }], note: 'Lists bundled built-in skills, installed global skills, and authorized project skills. Metadata discovery does not load instructions. Load only relevant skills explicitly; scripts are never executed automatically.' };
      }
      if (name === 'load_agent_skill') return await loadAgentSkill(String(args.name || ''), String(args.scope || ''), Array.isArray(args.references) ? args.references : [], signal);
      if (readOnlyTools.has(name) && !(name === 'javascript_refactor' && args.apply === true) && !loadAgentSettings().autoApproveReads && !taskApprovedReadTools.has(name)) {
        const detail = name === 'web_search' ? String(args.query || '') : name === 'fetch_webpage' ? String(args.url || '') : name === 'read_file' || name === 'list_files' ? String(args.path || '(selected folder root)') : JSON.stringify(args);
        const approved = await requireAgentApproval({ title: 'Allow read-only access?', subtitle: `Agent tool · ${name}`, detail, allowForTask: true, toolName: name }, signal);
        if (!approved) return { cancelled: true, message: 'User declined this tool call.' };
      }
      switch (name) {
        case 'request_folder_access': {
          const access = await requestFolderAccess(signal);
          if (access.granted) return { granted: true, folder: access.folder, message: 'Folder access granted for this WebView chat session. File tools are now available.' };
          folderAccessDeclinedForRun = true;
          rebuildActiveToolDefinitions(deepResearchEnabled);
          if (typeof renderAgentToolsets === 'function') renderAgentToolsets();
          return { granted: false, cancelled: !!access.cancelled, message: access.message || access.error || 'Folder access was not granted. Do not ask for it again in this response.' };
        }
        case 'update_plan': {
          const title = String(args.title || 'Task plan').slice(0, 160);
          const steps = (Array.isArray(args.steps) ? args.steps : []).slice(0, 12).map(item => ({ step: String(item?.step || '').slice(0, 240), status: ['pending','in_progress','completed'].includes(item?.status) ? item.status : 'pending' })).filter(item => item.step);
          if (!steps.length) throw new Error('A plan must contain at least one step.');
          recordAgentCheckpointPlan(title, steps);
          const marker = '\n\n### Task plan\n';
          const existingAt = assistantMessage?.content?.indexOf(marker) ?? -1;
          const base = existingAt >= 0 ? assistantMessage.content.slice(0, existingAt) : (assistantMessage?.content || '');
          const rendered = `${marker}**${title}**\n\n${steps.map(item => `${item.status === 'completed' ? '[x]' : item.status === 'in_progress' ? '[-]' : '[ ]'} ${item.step}`).join('\n')}`;
          if (assistantMessage) { assistantMessage.content = base + rendered; scheduleActiveMessageRender(); }
          return { updated: true, title, steps };
        }
        case 'current_datetime': return { local: new Date().toLocaleString(), iso: new Date().toISOString(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone };
        case 'delegate_subagent': return await executeSubAgent(args, signal, assistantMessage, taskContext);
        case 'calculate': {
          const expression = String(args.expression || '').trim();
          if (!expression || expression.length > 160 || !/^[\d\s()+\-*/%.^]+$/.test(expression)) throw new Error('Only basic arithmetic characters are supported.');
          const normalized = expression.replace(/\^/g, '**');
          const value = evaluateSafeArithmetic(normalized);
          return { expression, result: value };
        }
        case 'regex_test': return await regexTestInWorker(args, signal);
        case 'diagnose_connection': return await diagnoseModelConnection(signal);
        case 'research_topic': {
          const queries = [...new Set((Array.isArray(args.queries) ? args.queries : []).map(value => String(value || '').trim()).filter(Boolean))].slice(0, 6);
          if (!queries.length) throw new Error('Provide at least one research query.');
          const maxResults = Math.max(1, Math.min(8, Number(args.max_results_per_query) || 5));
          const seen = new Set(); const results = [];
          let searchesExecuted = 0;
          for (const query of queries) {
            if (signal?.aborted) throw new DOMException('Research search cancelled.', 'AbortError');
            if (researchDeadlineReached()) break;
            setResearchLiveOperation(`Searching query ${searchesExecuted + 1}/${queries.length}…`, 'research_topic', query);
            if (isResearchTaskActive() && searchesExecuted > 0) {
              if (deepResearchTask.toolCalls >= deepResearchTask.callBudget) break;
              deepResearchTask.toolCalls += 1;
              await persistResearchTask();
            }
            const items = await searchWebQuery(query, signal, maxResults);
            searchesExecuted += 1;
            for (const item of items) {
              if (!isResearchDomainAllowed(item.url)) continue;
              const normalized = normalizeResearchUrl(item.url);
              if (seen.has(normalized)) continue;
              seen.add(normalized); results.push({ ...item, url: normalized, query });
            }
          }
          const preferred = isResearchTaskActive() ? researchDomainRules(deepResearchTask?.preferredDomains) : [];
          results.sort((a,b) => {
            const score = item => { let host = ''; try { host = new URL(item.url).hostname.toLowerCase(); } catch (_) {} return preferred.some(rule => researchDomainMatches(host, rule)) ? 1 : 0; };
            return score(b) - score(a);
          });
          return { queryCount: searchesExecuted, requestedQueryCount: queries.length, resultCount: results.length, queries: queries.slice(0, searchesExecuted), results: results.slice(0, 48), preferredDomainsApplied: preferred, note: 'Search snippets are discovery leads. Fetch each source before using it as evidence.' };
        }
        case 'page_to_markdown': {
          if (!isResearchDomainAllowed(args.url)) throw new Error('This URL is blocked by the current Deep Research domain policy.');
          setResearchLiveOperation('Fetching and converting webpage to Markdown…', 'page_to_markdown', args.url);
          const page = await fetchReadableWebPage(args.url, signal);
          return { url: page.url, title: page.title, author: page.author || '', contentType: page.contentType, retrieval: page.retrieval, ...(page.directFetchFailure ? { direct_fetch_failure: page.directFetchFailure } : {}), publishedAt: page.publishedAt || '', modifiedAt: page.modifiedAt || '', retrievedAt: new Date().toISOString(), markdown: String(page.content || '').slice(0, 90000), contentCharacters: String(page.content || '').length };
        }
        case 'check_links': {
          setResearchLiveOperation('Reading page and discovering links…', 'check_links', args.url);
          if (isResearchTaskActive()) consumeResearchPages(1);
          const page = await fetchWebDocument(args.url, signal);
          const remainingResearchPages = isResearchTaskActive() ? Math.max(0, deepResearchTask.pageBudget - deepResearchTask.pagesFetched) : 30;
          const requestedMaximum = Math.max(1, Math.min(30, Number(args.max_links) || 20));
          const candidates = [...new Set([...page.document.querySelectorAll('a[href]')].map(anchor => { try { const url = new URL(anchor.getAttribute('href'), page.url); return ['http:','https:'].includes(url.protocol) && !isPrivateOrLocalHost(url.hostname) && isResearchDomainAllowed(url.href) ? url.href : null; } catch (_) { return null; } }).filter(Boolean))].slice(0, requestedMaximum);
          const maximum = Math.min(candidates.length, remainingResearchPages);
          const links = candidates.slice(0, maximum);
          const notCheckedPageBudget = Math.max(0, candidates.length - links.length);
          const results = new Array(links.length); let cursor = 0;
          const worker = async () => { while (cursor < links.length) { const index = cursor++; const url = links[index];
            if (signal?.aborted) throw new DOMException('Link check cancelled.', 'AbortError');
            setResearchLiveOperation(`Checking link ${index + 1}/${links.length}…`, 'check_links', url);
            if (isResearchTaskActive() && researchDeadlineReached()) { results[index] = { url, state: 'not-checked-time-budget' }; continue; }
            if (isResearchTaskActive()) { try { consumeResearchPages(1); } catch (error) { results[index] = { url, state: 'not-checked-page-budget', reason: error?.message || 'Page budget reached' }; continue; } }
            const controller = new AbortController(); const abort = () => controller.abort(); signal?.addEventListener('abort', abort, { once: true }); const timer = setTimeout(() => controller.abort(), 6500);
            try { const response = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: controller.signal }); results[index] = { url, status: response.status, finalUrl: response.url || url, state: response.ok ? 'ok' : 'http-error' }; }
            catch (error) { if (signal?.aborted) throw new DOMException('Link check cancelled.', 'AbortError'); results[index] = { url, state: 'unverified', reason: error?.message || 'CORS, network, or HEAD request unsupported' }; }
            finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
          } };
          await Promise.all(Array.from({ length: Math.min(4, links.length) }, () => worker()));
          return { url: page.url, ...(page.directFetchFailure ? { direct_fetch_failure: page.directFetchFailure } : {}), discovered: candidates.length, checked: results.filter(Boolean).length, ok: results.filter(item => item?.state === 'ok').length, httpErrors: results.filter(item => item?.state === 'http-error').length, unverified: results.filter(item => item?.state === 'unverified').length, notChecked: results.filter(item => item?.state?.startsWith('not-checked')).length + notCheckedPageBudget, notCheckedPageBudget, results, note: 'Private/local destinations are skipped. Links beyond the remaining research page budget are reported as not checked. A CORS or HEAD restriction is unverified, not proof that a link is broken.' };
        }
        case 'compare_webpages': {
          setResearchLiveOperation('Fetching both pages for comparison…', 'compare_webpages', `${args.url_a} ↔ ${args.url_b}`);
          const firstUrl = new URL(args.url_a); const secondUrl = new URL(args.url_b);
          if (!['http:','https:'].includes(firstUrl.protocol) || !['http:','https:'].includes(secondUrl.protocol)) throw new Error('Only HTTP and HTTPS URLs are supported.');
          if (!isResearchDomainAllowed(firstUrl.href) || !isResearchDomainAllowed(secondUrl.href)) throw new Error('One or both URLs are blocked by the current Deep Research domain policy.');
          if (isResearchTaskActive()) consumeResearchPages(2);
          const [a,b] = await Promise.all([fetchReadableWebPage(firstUrl.href, signal), fetchReadableWebPage(secondUrl.href, signal)]);
          const linesA = [...new Set(String(a.content || '').split(/\r?\n/).map(line => line.trim()).filter(line => line.length > 25))];
          const linesB = [...new Set(String(b.content || '').split(/\r?\n/).map(line => line.trim()).filter(line => line.length > 25))];
          const setA = new Set(linesA); const setB = new Set(linesB); const max = Math.max(1, Math.min(40, Number(args.max_lines) || 12));
          return { a: { url: a.url, title: a.title, author: a.author || '', retrieval: a.retrieval, ...(a.directFetchFailure ? { direct_fetch_failure: a.directFetchFailure } : {}), publishedAt: a.publishedAt || '', modifiedAt: a.modifiedAt || '', retrievedAt: new Date().toISOString(), contentText: String(a.content || '').slice(0,30000) }, b: { url: b.url, title: b.title, author: b.author || '', retrieval: b.retrieval, ...(b.directFetchFailure ? { direct_fetch_failure: b.directFetchFailure } : {}), publishedAt: b.publishedAt || '', modifiedAt: b.modifiedAt || '', retrievedAt: new Date().toISOString(), contentText: String(b.content || '').slice(0,30000) }, commonLines: linesA.filter(line => setB.has(line)).slice(0,max), onlyInA: linesA.filter(line => !setA.has(line)).slice(0,max), onlyInB: linesB.filter(line => !setA.has(line)).slice(0,max), note: 'Exact normalized line comparison; paraphrases and semantic equivalence are not detected.' };
        }
        case 'crawl_website': {
          setResearchLiveOperation('Preparing bounded same-origin crawl…', 'crawl_website', args.url);
          const start = new URL(args.url); if (!['http:','https:'].includes(start.protocol) || isPrivateOrLocalHost(start.hostname)) throw new Error('Only public HTTP or HTTPS websites can be crawled.'); if (start.protocol === 'http:') start.protocol = 'https:';
          if (!isResearchDomainAllowed(start.href)) throw new Error('The starting URL is blocked by the current Deep Research domain policy.');
          const maxPages = Math.max(1, Math.min(20, Number(args.max_pages) || 8)); const requestedDepth = Number(args.max_depth); const maxDepth = Math.max(0, Math.min(3, Number.isFinite(requestedDepth) ? requestedDepth : 1));
          const queue = [{ url: start.href, depth: 0 }]; const visited = new Set(); const pages = []; const failures = [];
          while (queue.length && pages.length < maxPages) {
            if (signal?.aborted) throw new DOMException('Website crawl cancelled.', 'AbortError');
            const item = queue.shift(); const canonical = normalizeResearchUrl(item.url); if (visited.has(canonical)) continue; visited.add(canonical);
            if (isResearchTaskActive()) { if (researchDeadlineReached()) break; try { consumeResearchPages(1); } catch (_) { break; } }
            setResearchLiveOperation(`Crawling page ${pages.length + 1}/${maxPages} · depth ${item.depth}…`, 'crawl_website', item.url);
            try {
              const page = await fetchWebDocument(item.url, signal); const title = page.title || page.document.title || new URL(page.url).hostname; const body = (page.document.body?.innerText || page.text || '').replace(/\s+/g,' ').trim();
              const meta = (...names) => { for (const name of names) { const node = page.document.querySelector(`meta[property=\"${name}\" i]`) || page.document.querySelector(`meta[name=\"${name}\" i]`); if (node?.content) return node.content.trim(); } return ''; };
              pages.push({ url: page.url, title, author: page.author || meta('author','article:author'), depth: item.depth, retrieval: page.retrieval || 'direct fetch', ...(page.directFetchFailure ? { direct_fetch_failure: page.directFetchFailure } : {}), publishedAt: page.publishedAt || meta('article:published_time','datePublished','date'), modifiedAt: page.modifiedAt || meta('article:modified_time','dateModified','last-modified'), retrievedAt: new Date().toISOString(), excerpt: body.slice(0,1600), characters: body.length });
              if (item.depth < maxDepth) {
                const anchors = [...page.document.querySelectorAll('a[href]')];
                for (const anchor of anchors) { if (queue.length + visited.size >= maxPages * 8) break; try { const next = new URL(anchor.getAttribute('href'), page.url); if (next.origin !== start.origin || !isResearchDomainAllowed(next.href) || !['http:','https:'].includes(next.protocol)) continue; const normalized = normalizeResearchUrl(next.href); if (!visited.has(normalized)) queue.push({ url: normalized, depth: item.depth + 1 }); } catch (_) {} }
              }
            } catch (error) { if (error?.name === 'AbortError') throw error; failures.push({ url: item.url, error: String(error?.message || error).slice(0,300) }); }
          }
          return { startUrl: start.href, pagesAttempted: pages.length + failures.length, pagesVisited: pages.length, failedPages: failures.length, maxDepth, pages, failures, truncated: queue.length > 0 };
        }
        case 'extract_links': {
          const page = await fetchWebDocument(args.url, signal);
          const maximum = Math.max(1, Math.min(200, Number(args.max_links) || 50));
          const links = [...page.document.querySelectorAll('a[href]')].map(anchor => {
            try { const target = new URL(anchor.getAttribute('href'), page.url); if (!['http:','https:'].includes(target.protocol)) return null; return { title: (anchor.innerText || anchor.getAttribute('aria-label') || '').trim().slice(0,240), url: target.href, rel: anchor.rel || '' }; } catch (_) { return null; }
          }).filter(Boolean);
          return { url: page.url, ...(page.directFetchFailure ? { direct_fetch_failure: page.directFetchFailure } : {}), count: links.length, links: links.slice(0, maximum) };
        }
        case 'extract_metadata': {
          const page = await fetchWebDocument(args.url, signal);
          const meta = name => page.document.querySelector(`meta[name="${name}" i]`)?.content || page.document.querySelector(`meta[property="${name}" i]`)?.content || '';
          return { url: page.url, ...(page.directFetchFailure ? { direct_fetch_failure: page.directFetchFailure } : {}), title: page.title || page.document.title || '', description: meta('description'), author: meta('author') || page.author || '', published: meta('article:published_time') || meta('datePublished') || meta('date') || page.publishedAt || '', modified: meta('article:modified_time') || meta('dateModified') || meta('last-modified') || page.modifiedAt || '', canonical: page.document.querySelector('link[rel="canonical"]')?.href || '', openGraph: { title: meta('og:title'), description: meta('og:description'), type: meta('og:type'), image: meta('og:image'), siteName: meta('og:site_name') }, language: page.document.documentElement.lang || '', contentType: page.type };
        }
        case 'extract_tables': {
          const page = await fetchWebDocument(args.url, signal);
          const maximumTables = Math.max(1, Math.min(20, Number(args.max_tables) || 5));
          const maximumRows = Math.max(1, Math.min(200, Number(args.max_rows) || 40));
          const tables = [...page.document.querySelectorAll('table')].slice(0, maximumTables).map((table, index) => ({ index, caption: table.querySelector('caption')?.innerText?.trim() || '', rows: [...table.querySelectorAll('tr')].slice(0, maximumRows).map(row => [...row.querySelectorAll('th,td')].slice(0,30).map(cell => (cell.innerText || '').trim().slice(0,1000))) }));
          return { url: page.url, ...(page.directFetchFailure ? { direct_fetch_failure: page.directFetchFailure } : {}), tableCount: page.document.querySelectorAll('table').length, tables };
        }
        case 'read_sitemap': {
          let rootUrl;
          try { rootUrl = new URL(String(args.url || '').trim()); } catch (_) { throw new Error('Provide a valid absolute sitemap URL.'); }
          if (!['http:', 'https:'].includes(rootUrl.protocol)) throw new Error('Sitemap URLs must use HTTP or HTTPS.');
          rootUrl.hash = '';
          const host = rootUrl.hostname.toLowerCase();
          const maximumUrls = Math.max(1, Math.min(2000, Math.floor(Number(args.max_urls) || 250)));
          const maximumSitemaps = Math.max(1, Math.min(20, Math.floor(Number(args.max_sitemaps) || 10)));
          const maximumScanned = Math.max(maximumUrls, Math.min(50000, maximumUrls * 25));
          const query = String(args.query || '').trim().toLowerCase();
          const queue = [rootUrl.href]; const queued = new Set(queue); const visitedSitemaps = new Set(); const seenUrls = new Set();
          const urls = []; const errors = []; let scannedUrls = 0, crossHostSitemapsSkipped = 0, urlsetCount = 0, indexCount = 0;
          let directFetchFailure = '';
          while (queue.length && visitedSitemaps.size < maximumSitemaps && scannedUrls < maximumScanned && urls.length < maximumUrls) {
            if (signal?.aborted) throw new DOMException('Task cancelled.', 'AbortError');
            const sitemapUrl = queue.shift();
            if (visitedSitemaps.has(sitemapUrl)) continue;
            visitedSitemaps.add(sitemapUrl);
            try {
              const page = await fetchWebDocument(sitemapUrl, signal, 'application/xml,text/xml,*/*');
              directFetchFailure ||= page.directFetchFailure || '';
              const finalHostname = (() => { try { return new URL(page.url || sitemapUrl).hostname.toLowerCase(); } catch (_) { return ''; } })();
              if (finalHostname !== host) throw new Error(`Sitemap redirected outside the starting hostname (${finalHostname || 'unknown'}).`);
              const document = page.document;
              const rootName = String(document.documentElement?.localName || '').toLowerCase();
              if (rootName === 'sitemapindex') {
                indexCount++;
                const children = xmlElementsByName(document, 'sitemap').filter(node => String(node.parentNode?.localName || '').toLowerCase() === 'sitemapindex');
                for (const node of children) {
                  const location = xmlChildText(node, ['loc']);
                  if (!location) continue;
                  let child;
                  try { child = new URL(location, page.url || sitemapUrl); } catch (_) { continue; }
                  if (!['http:', 'https:'].includes(child.protocol)) continue;
                  if (child.hostname.toLowerCase() !== host) { crossHostSitemapsSkipped++; continue; }
                  child.hash = '';
                  if (!queued.has(child.href) && !visitedSitemaps.has(child.href) && queue.length + visitedSitemaps.size < maximumSitemaps) { queued.add(child.href); queue.push(child.href); }
                }
              } else if (rootName === 'urlset') {
                urlsetCount++;
                for (const node of xmlElementsByName(document, 'url').filter(item => String(item.parentNode?.localName || '').toLowerCase() === 'urlset')) {
                  if (scannedUrls >= maximumScanned || urls.length >= maximumUrls) break;
                  scannedUrls++;
                  const item = { url: xmlChildText(node, ['loc']), lastModified: xmlChildText(node, ['lastmod']), changeFrequency: xmlChildText(node, ['changefreq']), priority: xmlChildText(node, ['priority']) };
                  let target;
                  try { target = new URL(item.url, page.url || sitemapUrl); } catch (_) { continue; }
                  if (!['http:', 'https:'].includes(target.protocol) || target.hostname.toLowerCase() !== host) continue;
                  target.hash = ''; item.url = target.href;
                  if (seenUrls.has(item.url)) continue;
                  seenUrls.add(item.url);
                  if (!query || `${item.url} ${item.lastModified} ${item.changeFrequency} ${item.priority}`.toLowerCase().includes(query)) urls.push(item);
                }
              } else {
                throw new Error(`Unsupported sitemap root element '${rootName || '(missing)'}'.`);
              }
            } catch (error) {
              if (error?.name === 'AbortError') throw error;
              if (visitedSitemaps.size === 1) throw error;
              errors.push({ sitemap: sitemapUrl, error: String(error?.message || error).slice(0, 500) });
            }
          }
          return { url: rootUrl.href, type: indexCount ? 'sitemap-index' : 'urlset', hostname: host, query: query || null, sitemapsRead: visitedSitemaps.size, sitemapsQueued: queued.size, urlsetsRead: urlsetCount, scannedUrls, matchingUrls: urls.length, urls, crossHostSitemapsSkipped, errors, truncated: queue.length > 0 || scannedUrls >= maximumScanned || urls.length >= maximumUrls, ...(directFetchFailure ? { direct_fetch_failure: directFetchFailure } : {}), limits: { maxSitemaps: maximumSitemaps, maxMatchingUrls: maximumUrls, maxScannedUrls: maximumScanned } };
        }
        case 'read_rss_feed': {
          const page = await fetchWebDocument(args.url, signal, 'application/rss+xml,application/atom+xml,application/xml,text/xml,*/*');
          const maximum = Math.max(1, Math.min(100, Number(args.max_items) || 30));
          const rssItems = xmlElementsByName(page.document, 'item').slice(0, maximum).map(node => ({ title: xmlChildText(node, ['title']), link: xmlChildText(node, ['link']), published: xmlChildText(node, ['pubDate']), summary: xmlChildText(node, ['description']).slice(0,2000) }));
          const atomItems = xmlElementsByName(page.document, 'entry').slice(0, maximum).map(node => {
            const link = xmlElementsByName(node, 'link').find(item => (item.getAttribute('rel') || 'alternate') === 'alternate') || xmlElementsByName(node, 'link')[0];
            return { title: xmlChildText(node, ['title']), link: link?.getAttribute('href') || '', published: xmlChildText(node, ['published','updated']), summary: xmlChildText(node, ['summary','content']).slice(0,2000) };
          });
          const items = rssItems.length ? rssItems : atomItems;
          return { url: page.url, ...(page.directFetchFailure ? { direct_fetch_failure: page.directFetchFailure } : {}), feedTitle: xmlChildText(page.document, ['title']), count: items.length, items };
        }
        case 'fetch_webpage': {
          const page = await fetchReadableWebPage(args.url, signal);
          return {
            url: page.url,
            title: page.title,
            content_type: page.contentType,
            retrieval: page.retrieval,
            ...(page.directFetchFailure ? { direct_fetch_failure: page.directFetchFailure } : {}),
            publishedAt: page.publishedAt || '',
            modifiedAt: page.modifiedAt || '',
            author: page.author || '',
            retrievedAt: new Date().toISOString(),
            content: String(page.content || '').slice(0, 90000),
            content_characters: String(page.content || '').length,
            ...(page.description ? { description: page.description } : {})
          };
        }
        case 'web_search': {
          const results = await searchWebQuery(args.query, signal, 8);
          return results.filter(item => !deepResearchEnabled || isResearchDomainAllowed(item.url));
        }
        case 'list_files': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected. Ask the user to choose a folder first.');
          const dir = await getDirectoryAtPath(agentDirectoryHandle, args.path || ''); const items = [];
          let directoryEntriesScanned = 0, truncated = false;
          for await (const [name, handle] of dir.entries()) {
            if (signal?.aborted) throw new DOMException('Task cancelled.', 'AbortError');
            if (directoryEntriesScanned >= 10000) { truncated = true; break; }
            directoryEntriesScanned++;
            if (items.length < 300) items.push({ name, type: handle.kind });
            else truncated = true;
          }
          return { items, directoryEntriesScanned, truncated, note: truncated ? 'Listing is capped at 300 items and scanning stops at 10,000 directory entries.' : undefined };
        }
        case 'read_file': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          const parts = safeRelativePath(args.path); const fileName = parts.pop();
          const dir = await getDirectoryAtPath(agentDirectoryHandle, parts.join('/'));
          const handle = await dir.getFileHandle(fileName); const file = await handle.getFile();
          if (file.size > 2 * 1024 * 1024) throw new Error('Files larger than 2 MB are not read by this tool.');
          return { path: args.path, content: await file.text(), size: file.size };
        }
        case 'create_file': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          const content = String(args.content || '');
          const approved = await requireAgentApproval({ title: 'Create a file?', subtitle: 'File write · existing files will not be overwritten', detail: `${args.path}\n\n${content.slice(0, 3000)}`, risky: true }, signal);
          if (!approved) return { cancelled: true, message: 'User declined file creation.' };
          const ownershipBaseline = await projectDevelopmentPrepareMutation(signal);
          const written = await writeWorkspaceFile(args.path, new Blob([content]), false);
          const createdFile = (await getFileAtPath(agentDirectoryHandle, written.path || args.path)).handle;
          await projectDevelopmentTrackMutation({ path: written.path || args.path, operation: 'create', currentFile: await createdFile.getFile(), baseline: ownershipBaseline });
          return { created: written.path, bytes: written.bytes, ownershipTracked: !!projectDevelopmentIdentity?.key };
        }
        case 'search_files': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          return await walkWorkspace(agentDirectoryHandle, { query: args.query || '', searchContent: !!args.search_content, maxDepth: args.max_depth ?? 3, maxResults: args.max_results ?? 200 }, signal);
        }
        case 'file_info': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          const { handle } = await getFileAtPath(agentDirectoryHandle, args.path);
          const file = await handle.getFile();
          return { path: args.path, name: file.name, size: file.size, type: file.type || 'unknown', lastModified: new Date(file.lastModified).toISOString() };
        }
        case 'edit_file': {
          return await withWorkspaceFileMutationLock(args.path, async () => {
            const content = String(args.content ?? ''); if (content.length > 2 * 1024 * 1024) throw new Error('Edited text is limited to 2 MB.');
            const prior = await readWorkspaceText(args.path, 2 * 1024 * 1024);
            if (prior.source !== 'workspace' || !prior.handle) throw new Error('Only files in the selected workspace can be edited; conversation attachments are read-only.');
            const approved = await requireAgentApproval({ title: 'Replace file contents?', subtitle: 'File edit · an automatic backup will be created first', detail: `${args.path}\n\nOld size: ${prior.file.size} bytes\nNew size: ${new Blob([content]).size} bytes\n\n${content.slice(0, 2200)}`, risky: true }, signal);
            if (!approved) return { cancelled: true };
            const currentFile = await prior.handle.getFile();
            if (!(await workspaceFilesMatchSnapshot(prior.file, currentFile))) throw new Error(`'${args.path}' changed while approval was pending. Nothing was modified; review the current file and retry.`);
            const ownershipBaseline = await projectDevelopmentPrepareMutation(signal);
            const previousText = await currentFile.text();
            const backup = await createWorkspaceBackup(args.path, currentFile, 'edit');
            const immediatelyBeforeWrite = await prior.handle.getFile();
            if (!(await workspaceFilesMatchSnapshot(currentFile, immediatelyBeforeWrite))) throw new Error(`'${args.path}' changed while its backup was being created. The original was not overwritten; the recovery backup was preserved.`);
            const writable = await prior.handle.createWritable({ keepExistingData: false, overwrite: true });
            try { await writable.write(content); await writable.close(); } catch (error) { try { await writable.abort(); } catch (_) {} throw error; }
            const updatedFile = await prior.handle.getFile();
            await projectDevelopmentTrackMutation({ path: args.path, operation: 'edit', backupPath: backup.backupPath, previousText, previousFile: currentFile, currentFile: updatedFile, currentText: await updatedFile.text(), baseline: ownershipBaseline });
            return { edited: args.path, previousBytes: currentFile.size, bytes: new Blob([content]).size, backup, ownershipTracked: !!projectDevelopmentIdentity?.key };
          });
        }
        case 'edit_files': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          const changes = Array.isArray(args.files) ? args.files : [];
          if (changes.length < 2 || changes.length > 20) throw new Error('A multi-file edit must contain between 2 and 20 files.');
          const paths = changes.map(item => String(item?.path || ''));
          const normalized = paths.map(path => safeRelativePath(path).join('/').toLowerCase());
          if (new Set(normalized).size !== normalized.length) throw new Error('The multi-file edit contains duplicate paths.');
          const totalBytes = changes.reduce((total, item) => total + new Blob([String(item?.content ?? '')]).size, 0);
          if (totalBytes > 8 * 1024 * 1024) throw new Error('The combined multi-file edit is limited to 8 MB.');
          return await withWorkspaceFileMutationLocks(paths, async () => {
            const snapshots = [];
            for (const item of changes) {
              const path = String(item.path);
              const content = String(item.content ?? '');
              if (new Blob([content]).size > 2 * 1024 * 1024) throw new Error(`'${path}' exceeds the 2 MB per-file edit limit.`);
              const prior = await readWorkspaceText(path, 2 * 1024 * 1024);
              if (prior.source !== 'workspace' || !prior.handle) throw new Error(`'${path}' is not an editable file in the selected workspace.`);
              snapshots.push({ path, content, prior, backup: null });
            }
            const summary = snapshots.map(item => `${item.path}: ${item.prior.file.size.toLocaleString()} → ${new Blob([item.content]).size.toLocaleString()} bytes`).join('\n');
            const approved = await requireAgentApproval({ title: `Apply ${snapshots.length} file changes?`, subtitle: 'Multi-file edit · all originals are backed up before writing', detail: `${summary}\n\nCombined new content: ${totalBytes.toLocaleString()} bytes`, risky: true }, signal);
            if (!approved) return { cancelled: true, changed: [], backups: [] };

            for (const item of snapshots) {
              const current = await item.prior.handle.getFile();
              if (!(await workspaceFilesMatchSnapshot(item.prior.file, current))) throw new Error(`'${item.path}' changed while approval was pending. No files were modified.`);
              item.previousText = await current.text();
            }
            const ownershipBaseline = await projectDevelopmentPrepareMutation(signal);
            for (const item of snapshots) item.backup = await createWorkspaceBackup(item.path, item.prior.file, 'multi-edit');
            for (const item of snapshots) {
              const current = await item.prior.handle.getFile();
              if (!(await workspaceFilesMatchSnapshot(item.prior.file, current))) throw new Error(`'${item.path}' changed while recovery backups were being created. No files were modified; backups were preserved.`);
            }

            const changed = [];
            try {
              for (const item of snapshots) {
                const writable = await item.prior.handle.createWritable({ keepExistingData: false, overwrite: true });
                changed.push(item.path);
                try { await writable.write(item.content); await writable.close(); }
                catch (error) { try { await writable.abort(); } catch (_) {} throw error; }
              }
            } catch (error) {
              const rollback = [];
              for (const item of snapshots.filter(entry => changed.includes(entry.path)).reverse()) {
                try {
                  const writable = await item.prior.handle.createWritable({ keepExistingData: false, overwrite: true });
                  try { await writable.write(item.prior.file); await writable.close(); }
                  catch (rollbackError) { try { await writable.abort(); } catch (_) {} throw rollbackError; }
                } catch (rollbackError) { rollback.push({ path: item.path, error: String(rollbackError?.message || rollbackError) }); }
              }
              throw new Error(`Multi-file write failed: ${error?.message || error}. ${rollback.length ? `Rollback was incomplete for: ${rollback.map(item => item.path).join(', ')}.` : 'Previously written files were restored from their in-memory snapshots.'} Recovery backups were preserved.`);
            }
            for (const item of snapshots) {
              if (!changed.includes(item.path)) continue;
              const updatedFile = await item.prior.handle.getFile();
              await projectDevelopmentTrackMutation({ path: item.path, operation: 'edit', backupPath: item.backup?.backupPath, previousText: item.previousText, previousFile: item.prior.file, currentFile: updatedFile, currentText: await updatedFile.text(), baseline: ownershipBaseline });
            }
            return { edited: changed, count: changed.length, bytes: totalBytes, backups: snapshots.map(item => ({ path: item.path, ...item.backup })), rollback: 'not-needed', ownershipTracked: !!projectDevelopmentIdentity?.key };
          });
        }
        case 'restore_file_backup': {
          const destination = String(args.path || '');
          return await withWorkspaceFileMutationLock(destination, async () => {
          const backupPath = String(args.backup_path || '').replace(/\\/g, '/');
          if (!backupPath.startsWith('.runmind-backups/')) throw new Error('Only files inside .runmind-backups can be restored.');
          if (!destination || destination.startsWith('.runmind-backups/')) throw new Error('Choose a destination outside the backup folder.');
          const { handle: backupHandle } = await getFileAtPath(agentDirectoryHandle, backupPath);
          const backupFile = await backupHandle.getFile();
          if (backupFile.size > 100 * 1024 * 1024) throw new Error('Backup files larger than 100 MB cannot be restored.');
          const parts = safeRelativePath(destination); const name = parts.pop();
          const parent = await getDirectoryAtPath(agentDirectoryHandle, parts.join('/'));
          let existingHandle = null, existingFile = null;
          try { existingHandle = await parent.getFileHandle(name); existingFile = await existingHandle.getFile(); }
          catch (error) { if (error?.name !== 'NotFoundError') throw error; }
          const approved = await requireAgentApproval({ title: 'Restore file backup?', subtitle: existingFile ? 'The current destination will also be backed up before replacement' : 'Restore backup to a new file', detail: `${backupPath}\n→ ${destination}\n${backupFile.size.toLocaleString()} bytes`, risky: true }, signal);
          if (!approved) return { cancelled: true };
          let currentDestination = null;
          try {
            const currentHandle = await parent.getFileHandle(name);
            currentDestination = await currentHandle.getFile();
            if (!existingFile || !(await workspaceFilesMatchSnapshot(existingFile, currentDestination))) throw new Error(`'${destination}' changed while approval was pending. Nothing was restored; review the current destination and retry.`);
          } catch (error) {
            if (error?.name !== 'NotFoundError') throw error;
            if (existingFile) throw new Error(`'${destination}' was removed while approval was pending. Nothing was restored; retry the operation.`);
          }
          const recoveryPoint = currentDestination ? await createWorkspaceBackup(destination, currentDestination, 'before-restore') : null;
          let immediatelyBeforeRestore = null;
          try { immediatelyBeforeRestore = await (await parent.getFileHandle(name, { create: false })).getFile(); }
          catch (error) { if (error?.name !== 'NotFoundError') throw error; }
          if (currentDestination ? !immediatelyBeforeRestore || !(await workspaceFilesMatchSnapshot(currentDestination, immediatelyBeforeRestore)) : !!immediatelyBeforeRestore) {
            throw new Error(`'${destination}' changed while the recovery backup was being created. The restore was cancelled and the current destination was preserved.`);
          }
          const ownershipBaseline = await projectDevelopmentPrepareMutation(signal);
          const previousText = currentDestination ? await currentDestination.text() : '';
          const restoredText = await backupFile.text();
          const written = await writeWorkspaceFileCore(destination, backupFile, !!currentDestination);
          const restoredFile = (await getFileAtPath(agentDirectoryHandle, destination)).handle;
          await projectDevelopmentTrackMutation({ path: destination, operation: 'restore', backupPath: recoveryPoint?.backupPath || '', previousText, previousFile: currentDestination, currentFile: await restoredFile.getFile(), currentText: restoredText, baseline: ownershipBaseline });
          return { restored: destination, from: backupPath, bytes: written.bytes, recoveryPoint, ownershipTracked: !!projectDevelopmentIdentity?.key };
          });
        }
        case 'delete_file': {
          return await withWorkspaceFileMutationLock(args.path, async () => {
            const { dir, name, handle } = await getFileAtPath(agentDirectoryHandle, args.path);
            const file = await handle.getFile();
            const approved = await requireAgentApproval({ title: 'Delete this file?', subtitle: 'An automatic backup will be created first', detail: `${args.path}\n${file.size.toLocaleString()} bytes`, risky: true }, signal);
            if (!approved) return { cancelled: true };
            const currentFile = await handle.getFile();
            if (!(await workspaceFilesMatchSnapshot(file, currentFile))) throw new Error(`'${args.path}' changed while approval was pending. Nothing was deleted; review the current file and retry.`);
            const ownershipBaseline = await projectDevelopmentPrepareMutation(signal);
            const previousText = await currentFile.text();
            const backup = await createWorkspaceBackup(args.path, currentFile, 'delete');
            const immediatelyBeforeRemove = await handle.getFile();
            if (!(await workspaceFilesMatchSnapshot(currentFile, immediatelyBeforeRemove))) throw new Error(`'${args.path}' changed while its backup was being created. The source was not deleted; the recovery backup was preserved.`);
            await dir.removeEntry(name);
            await projectDevelopmentTrackMutation({ path: args.path, operation: 'delete', backupPath: backup.backupPath, previousText, previousFile: currentFile, baseline: ownershipBaseline });
            return { deleted: args.path, bytes: currentFile.size, backup, ownershipTracked: !!projectDevelopmentIdentity?.key };
          });
        }
        case 'create_folder': {
          return await withWorkspaceFileMutationLock(args.path, async () => {
            const parts = safeRelativePath(args.path); const name = parts.pop(); const parent = await getDirectoryAtPath(agentDirectoryHandle, parts.join('/'));
            const approved = await requireAgentApproval({ title: 'Create folder?', subtitle: 'Workspace change', detail: args.path, risky: true }, signal);
            if (!approved) return { cancelled: true };
            try { await parent.getDirectoryHandle(name); throw new Error(`Folder '${args.path}' already exists.`); } catch (error) { if (error?.name !== 'NotFoundError') throw error; }
            await parent.getDirectoryHandle(name, { create: true }); return { createdFolder: args.path };
          });
        }
        case 'copy_file': {
          const source = await getFileAtPath(agentDirectoryHandle, args.source); const file = await source.handle.getFile();
          if (file.size > 100 * 1024 * 1024) throw new Error('Copy/move is limited to 100 MB per file.');
          const approved = await requireAgentApproval({ title: 'Copy this file?', subtitle: 'Workspace file operation', detail: `${args.source}\n→ ${args.destination}\n${file.size.toLocaleString()} bytes`, risky: true }, signal);
          if (!approved) return { cancelled: true };
          const written = await writeWorkspaceFile(args.destination, file, false);
          return { copied: args.source, to: written.path, bytes: written.bytes };
        }
        case 'move_file': {
          if (safeRelativePath(args.source).join('/').toLowerCase() === safeRelativePath(args.destination).join('/').toLowerCase()) throw new Error('Source and destination must be different paths.');
          return await withWorkspaceFileMutationLocks([args.source, args.destination], async () => {
            const source = await getFileAtPath(agentDirectoryHandle, args.source); const file = await source.handle.getFile();
            if (file.size > 100 * 1024 * 1024) throw new Error('Copy/move is limited to 100 MB per file.');
            const approved = await requireAgentApproval({ title: 'Move this file?', subtitle: 'Workspace file operation', detail: `${args.source}\n→ ${args.destination}\n${file.size.toLocaleString()} bytes`, risky: true }, signal);
            if (!approved) return { cancelled: true };
            const afterApproval = await source.handle.getFile();
            if (!(await workspaceFilesMatchSnapshot(file, afterApproval))) throw new Error(`'${args.source}' changed while approval was pending. The move was cancelled; neither file was changed.`);
            const written = await writeWorkspaceFileCore(args.destination, afterApproval, false);
            const immediatelyBeforeRemove = await source.handle.getFile();
            if (!(await workspaceFilesMatchSnapshot(afterApproval, immediatelyBeforeRemove))) throw new Error(`'${args.source}' changed while the move was being completed. The destination copy was preserved and the source was not deleted.`);
            await source.dir.removeEntry(source.name);
            return { moved: args.source, to: written.path, bytes: written.bytes };
          });
        }
        case 'rename_file': {
          const newName = String(args.new_name || '').trim();
          if (!newName || /[\\/:]/.test(newName) || newName === '.' || newName === '..') throw new Error('Provide a simple filename without path separators.');
          const destPath = args.path.split('/').slice(0,-1).concat(newName).join('/');
          if (safeRelativePath(args.path).join('/').toLowerCase() === safeRelativePath(destPath).join('/').toLowerCase()) throw new Error('The new filename must be different from the current filename.');
          return await withWorkspaceFileMutationLocks([args.path, destPath], async () => {
            const source = await getFileAtPath(agentDirectoryHandle, args.path); const file = await source.handle.getFile();
            const approved = await requireAgentApproval({ title: 'Rename this file?', subtitle: 'Workspace file operation', detail: `${args.path}\n→ ${newName}`, risky: true }, signal);
            if (!approved) return { cancelled: true };
            const afterApproval = await source.handle.getFile();
            if (!(await workspaceFilesMatchSnapshot(file, afterApproval))) throw new Error(`'${args.path}' changed while approval was pending. The rename was cancelled; neither file was changed.`);
            const written = await writeWorkspaceFileCore(destPath, afterApproval, false);
            const immediatelyBeforeRemove = await source.handle.getFile();
            if (!(await workspaceFilesMatchSnapshot(afterApproval, immediatelyBeforeRemove))) throw new Error(`'${args.path}' changed while the rename was being completed. The destination copy was preserved and the source was not deleted.`);
            await source.dir.removeEntry(source.name);
            return { renamed: args.path, to: destPath, bytes: written.bytes };
          });
        }
        case 'checksum_file': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          const { handle } = await getFileAtPath(agentDirectoryHandle, args.path);
          const file = await handle.getFile();
          if (file.size > 100 * 1024 * 1024) throw new Error('SHA-256 is limited to 100 MB per file.');
          const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
          return { path: args.path, algorithm: 'SHA-256', checksum: [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2,'0')).join('') };
        }
        case 'compare_files': {
          const a = await readWorkspaceText(args.path_a), b = await readWorkspaceText(args.path_b);
          if (a.text === b.text) return { identical: true, lineCount: a.text.split(/\r?\n/).length };
          const aa = a.text.split(/\r?\n/), bb = b.text.split(/\r?\n/); let line = 0;
          while (line < Math.max(aa.length, bb.length) && aa[line] === bb[line]) line++;
          return { identical: false, firstDifferentLine: line + 1, left: aa[line] ?? null, right: bb[line] ?? null, leftLines: aa.length, rightLines: bb.length };
        }
        case 'project_overview': {
          const scan = await walkWorkspace(agentDirectoryHandle, { maxDepth: args.max_depth ?? 3, maxResults: args.max_results ?? 300 }, signal);
          const items = scan.results;
          return { root: agentDirectoryHandle.name || 'workspace', itemCount: items.length, files: items.filter(item => item.type === 'file').length, folders: items.filter(item => item.type === 'directory').length, filesScanned: scan.filesScanned, directoryEntriesScanned: scan.directoryEntriesScanned, truncated: scan.truncated, stopReason: scan.stopReason || undefined, items };
        }
        case 'project_index': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          return await buildProjectIndex({ force: !!args.force, signal });
        }
        case 'project_search': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          return await searchProjectIndex(args.query, { kind: args.kind || 'all', limit: args.limit || 30 });
        }
        case 'project_index_overview': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          return await getProjectIndexOverview();
        }
        case 'project_understanding': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          const index = await loadProjectIndex();
          if (!index) throw new Error('Build or refresh the project index before requesting Project Understanding.');
          return projectIndexBuildUnderstanding(index);
        }
        case 'project_diagnostics': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          const index = await loadProjectIndex();
          if (!index) throw new Error('Build or refresh the project index before running Project Diagnostics.');
          const report = projectIndexBuildDiagnostics(index);
          return RunMindVerification.verifyProjectDiagnostics(index, report);
        }
        case 'verify_project_findings': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          const index = await loadProjectIndex();
          if (!index) throw new Error('Build or refresh the project index before verifying findings.');
          if (!Array.isArray(args.findings) || !args.findings.length) throw new Error('Provide at least one finding with a claim and optional evidence references.');
          return RunMindVerification.verifySubmittedFindings(index, args.findings);
        }
        case 'project_mission_control': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          const changedPaths = Array.isArray(args.changed_paths) ? args.changed_paths : [];
          return await getProjectMissionControl({ changedPaths });
        }
        case 'project_test_impact': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          const index = await loadProjectIndex();
          if (!index) throw new Error('Build or refresh the project index before analyzing test impact.');
          return projectIndexAnalyzeTestImpact(index, args.changed_paths || []);
        }
        case 'project_change_impact': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          const explicitPaths = Array.isArray(args.changed_paths) ? args.changed_paths.filter(value => typeof value === 'string' && value.trim()) : [];
          const requestedSource = String(args.source || '').toLowerCase();
          const useGit = requestedSource === 'git-working-tree' || requestedSource === 'git-branch' || (!requestedSource && explicitPaths.length === 0);
          let result;
          if (!useGit) {
            if (!explicitPaths.length) throw new Error('Provide changed_paths for explicit analysis, or select source="git-working-tree" to inspect the selected repository automatically.');
            const index = await buildProjectIndex({ force: false, signal });
            if (!index) throw new Error('Project index could not be built or refreshed before exploring change impact.');
            result = projectIndexAnalyzeChangeImpact(index, explicitPaths, args.changed_symbols || [], { source: 'explicit-paths' });
          } else {
            const baseRef = String(args.base_ref || '').trim();
            if (requestedSource === 'git-branch' && !baseRef) throw new Error('Provide base_ref when source is git-branch. The ref must already exist locally; RunMind will not fetch it.');
            const approved = await requireAgentApproval({
              title: baseRef ? 'Compare repository changes against a Git base ref?' : 'Inspect current Git changes for Change Impact Explorer?',
              subtitle: 'Git read-only · Change Impact Explorer',
              detail: baseRef
                ? `Reads the selected repository status, staged/unstaged changes, untracked path names and the local commit range ${baseRef}...HEAD. It does not fetch, stage, commit, switch branches or modify Git data. The project index is refreshed to inspect current and untracked files.`
                : 'Reads the selected repository branch, staged/unstaged diffs and untracked path names. It does not modify Git data. The project index is refreshed to inspect current and untracked files.',
              risky: false, permissionCategory: 'gitRead'
            }, signal);
            if (!approved) return { cancelled: true, message: 'Git Change Impact analysis was declined.' };
            const snapshot = await callAgentHost('git.run', { action: 'impact_snapshot', baseRef, contextId: workspaceContext.id }, signal, 90000);
            if (!snapshot?.success) throw new Error(snapshot?.error || 'Git impact snapshot could not be collected. Select the canonical workspace with git_select_repository first.');
            const index = await buildProjectIndex({ force: false, signal });
            if (!index) throw new Error('Project index could not be built or refreshed before exploring Git changes.');
            const review = projectDevelopmentAnalyzeGitSnapshot(index, snapshot);
            if (!review.architectureImpact?.available) {
              if (!review.changedPaths.length) return { available: true, schemaVersion: 2, source: baseRef ? 'git-working-tree-and-branch' : 'git-working-tree', git: { branch: review.branch, baseRef: review.baseRef }, changedPaths: [], summary: { suppliedChanges: 0, matchedChanges: 0, directDependents: 0, transitiveDependents: 0, recommendedTests: 0 }, message: 'No changed paths were detected in the selected repository or requested branch range.' };
              throw new Error(review.architectureImpact?.message || 'Git changes were found, but architecture impact analysis could not be completed.');
            }
            result = { ...review.architectureImpact, git: { ...(review.architectureImpact.git || {}), branch: review.branch, baseRef: review.baseRef, changedFiles: review.changedFiles, diffSummary: review.diffSummary, branchComparison: review.branchComparison } };
          }
          const limit = Math.max(1, Math.min(500, Math.floor(Number(args.max_results) || 200)));
          const bounded = { ...result };
          for (const key of ['directDependents','transitiveDependents','impactedModules','symbolConsumers','assetConsumers','removedModuleConsumers','dynamicDependencySignals','unresolvedImports','tests','changedSymbols','removedSymbolCandidates','exportedSymbolChanges']) {
            if (Array.isArray(bounded[key])) bounded[key] = bounded[key].slice(0, limit);
          }
          return bounded;
        }
        case 'development_session_timeline': {
          if (deepResearchEnabled || taskContext?.deepResearch || taskContext?.subAgentDepth) throw new Error('Development Session Timeline is available only in the primary Agent session.');
          return buildDevelopmentSessionTimeline({ checkpointId: String(args.checkpoint_id || ''), limit: args.limit });
        }
        case 'project_release_readiness': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          const index = await loadProjectIndex();
          if (!index) throw new Error('Build or refresh the project index before assessing release readiness.');
          const diagnostics = projectIndexBuildDiagnostics(index);
          return projectIndexBuildReleaseReadiness(index, diagnostics);
        }
        case 'project_development_review': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          const approved = await requireAgentApproval({ title: 'Inspect Git changes for a project review?', subtitle: 'Git read-only · architecture and test impact', detail: 'Reads the selected repository branch, staged/unstaged diffs, untracked path names and merge-conflict index. It does not stage, commit, restore or modify Git data.', risky: false, permissionCategory: 'gitRead' }, signal);
          if (!approved) return { cancelled: true, message: 'Git change review was declined.' };
          const snapshot = await callAgentHost('git.run', { action: 'review_snapshot', contextId: workspaceContext.id }, signal, 60000);
          if (!snapshot?.success) throw new Error(snapshot?.error || 'Git review snapshot could not be collected. Select this canonical workspace with git_select_repository first.');
          const index = await loadProjectIndex() || await buildProjectIndex({ force: false, signal });
          if (!index) throw new Error('Project index could not be loaded or built for architecture impact analysis.');
          const result = projectDevelopmentAnalyzeGitSnapshot(index, snapshot);
          const maximum = Math.max(1000, Math.min(100000, Number(args.max_diff_chars) || 50000));
          result.diffs.staged = result.diffs.staged.slice(0, maximum);
          result.diffs.unstaged = result.diffs.unstaged.slice(0, Math.max(0, maximum - result.diffs.staged.length));
          result.snapshot = { folder: snapshot.folder, branch: snapshot.branch, changedFileCount: snapshot.changedFileCount, truncated: snapshot.truncated === true };
          result.generatedAt = new Date().toISOString();
          return result;
        }
        case 'project_remote_code_review_context': {
          if (!agentDirectoryHandle) throw new Error('Select the project workspace before starting a remote Code Review so results can be stored in this project history.');
          if (!globalThis.RunMindReviewIntegrations || !globalThis.RunMindCodeReview) throw new Error('Remote Code Review modules are unavailable.');
          const identity = await projectDevelopmentEnsureIdentity(signal);
          if (!identity?.available) throw new Error(identity?.reason || 'The selected workspace identity is unavailable.');
          const parsed = RunMindReviewIntegrations.parseReference(args.url);
          if (!parsed.valid) throw new Error(parsed.error);
          const approved = await requireAgentApproval({
            title: `Fetch ${parsed.provider === 'github' ? 'GitHub pull request' : 'GitLab merge request'}?`,
            subtitle: 'Remote review · read-only API access',
            detail: `Fetch metadata and bounded changed-file patches from ${parsed.host} for ${parsed.repository} #${parsed.number}. The saved provider token is read from Windows Credential Manager and is never returned to ChatWindow or the model. The remote diff is untrusted input. No comment will be published, and Git or project files will not be modified.`,
            risky: false, alwaysAsk: true, permissionCategory: 'gitRemote'
          }, signal);
          if (!approved) return { cancelled: true, message: 'Remote Code Review access was declined.' };
          const remote = await callAgentHost('review.integrations.fetch', { url: parsed.url }, signal, 70000);
          if (!remote?.available) throw new Error('The provider did not return remote review context.');
          await buildProjectIndex({ force: false, signal });
          const index = await loadProjectIndex();
          if (!index) throw new Error('The local project index could not be refreshed for remote Code Review.');
          const changedPaths = (Array.isArray(remote.changedPaths) ? remote.changedPaths : []).slice(0, 500);
          if (!changedPaths.length) return {
            available: true, empty: true, sourceType: 'remote', remoteSource: {
              provider: remote.provider, host: remote.host, repository: remote.repository, number: remote.number,
              url: remote.url, title: remote.title, author: remote.author, state: remote.state,
              baseRef: remote.baseRef, headRef: remote.headRef, baseSha: remote.baseSha, headSha: remote.headSha
            }, changedFileCount: remote.changedFileCount || 0,
            limitations: [...(Array.isArray(remote.limitations) ? remote.limitations : []), 'The provider returned no changed-file paths. No review session was created.'],
            message: 'The remote request has no changed-file paths to review, so no session was created.'
          };
          const retrieval = projectIndexRetrieveContext(index, `Remote change review ${changedPaths.slice(0, 60).join(' ')}`, { maxFiles: 4, maxTokens: 750, includeNeighbors: true });
          const testRecommendations = projectDevelopmentRecommendBuildTestTargets(index, changedPaths);
          const remoteSource = {
            provider: remote.provider, host: remote.host, repository: remote.repository, number: remote.number,
            url: remote.url, title: remote.title, author: remote.author, state: remote.state,
            baseRef: remote.baseRef, headRef: remote.headRef, baseSha: remote.baseSha, headSha: remote.headSha
          };
          const snapshotFingerprint = await RunMindCodeReview.hashSnapshot({ remoteSource, index });
          const sessionKey = `runmind.project-code-review-sessions.v1.${identity.key}`;
          const pending = await workspaceDbAction('readonly', 'get', undefined, sessionKey) || [];
          const previous = args.resume_review_id ? (Array.isArray(pending) ? pending.find(item => item.reviewId === String(args.resume_review_id) && item.workspaceFingerprint === identity.key && item.sourceType === 'remote') : null) : null;
          if (args.resume_review_id && !previous) throw new Error('The interrupted remote review no longer exists or belongs to another workspace. Start a new remote review.');
          if (previous) {
            if (new Date(previous.createdAt).getTime() <= Date.now() - 3 * 60 * 60 * 1000) throw new Error('This remote Code Review session expired. Start a new review.');
            if (previous.snapshotFingerprint?.complete !== true || previous.snapshotFingerprint.fingerprint !== snapshotFingerprint.fingerprint) throw new Error('The remote head SHA or local project index changed since interruption. Start a fresh remote review instead of resuming stale evidence.');
          }
          const reviewId = previous?.reviewId || `cr-${crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`}`;
          const createdAt = previous?.createdAt || new Date().toISOString();
          const attempts = Math.max(1, Number(previous?.attempts) || 1) + (previous ? 1 : 0);
          const progressEvents = [...(Array.isArray(previous?.progressEvents) ? previous.progressEvents : []), { stage: previous ? 'retrying' : 'context', progress: 25, message: previous ? 'Remote head SHA and project index match; safely resuming analysis.' : 'Remote request and bounded patches retrieved.', at: new Date().toISOString() }].slice(-30);
          const session = {
            reviewId, createdAt, workspace: identity.folder, workspaceFingerprint: identity.key,
            contextId: workspaceContext.id, branch: remote.headRef || 'remote', sourceType: 'remote', remoteSource,
            indexUpdatedAt: index.updatedAt, indexVersion: Number(index.version) || null,
            indexPartial: index.stats?.truncated === true || (index.files || []).some(file => file.textTruncated || file.analysisSourceTruncated || file.manifestTruncated),
            gitSnapshotTruncated: false, diffTruncated: remote.diffTruncated === true,
            snapshotFingerprint, status: 'running', stage: previous ? 'retrying' : 'context', progress: 25, attempts,
            progressEvents,
            changedFiles: (remote.changedFiles || []).slice(0, 250).map(item => ({ path: item.path, originalPath: item.oldPath || null, status: item.status || 'modified', staged: false, unstaged: false, untracked: false, conflicted: false, additions: item.additions || 0, deletions: item.deletions || 0 })),
            diffSummary: { files: remote.changedFileCount || changedPaths.length, addedLines: (remote.changedFiles || []).reduce((sum, item) => sum + (Number(item.additions) || 0), 0), removedLines: (remote.changedFiles || []).reduce((sum, item) => sum + (Number(item.deletions) || 0), 0), binaryFiles: [] },
            conflicts: { count: 0, paths: [] }, changedPaths,
            testRecommendations: [
              ...(testRecommendations.recommendations?.tests || []).map(item => ({ ...item, kind: 'test' })),
              ...(testRecommendations.recommendations?.quality || []).map(item => ({ ...item, kind: 'quality' })),
              ...(testRecommendations.recommendations?.builds || []).map(item => ({ ...item, kind: 'build' }))
            ].slice(0, 30).map(item => ({ targetId: item.id || null, kind: item.kind, ecosystem: item.ecosystem || null, name: item.name, confidence: item.recommendationConfidence || item.confidence || 'unknown', reason: item.reason || '', source: item.source || '', executable: item.execution?.supported === true })),
            limitations: Array.isArray(remote.limitations) ? remote.limitations.slice(0, 12) : []
          };
          const nextPending = [...(Array.isArray(pending) ? pending.filter(item => item.reviewId !== reviewId && new Date(item.createdAt).getTime() > Date.now() - 3 * 60 * 60 * 1000) : []), session].slice(-10);
          await workspaceDbAction('readwrite', 'put', nextPending, sessionKey);
          document.dispatchEvent(new CustomEvent('runmind:code-review-progress', { detail: { reviewId, workspaceFingerprint: identity.key, status: 'running', stage: session.stage, progress: session.progress, message: previous ? 'Remote snapshot matched; review resumed.' : 'Remote request context ready.' } }));
          return {
            available: true, empty: changedPaths.length === 0, reviewId, sourceType: 'remote', remoteSource,
            project: { root: index.rootName, indexVersion: index.version, indexUpdatedAt: index.updatedAt, partial: session.indexPartial },
            changedFileCount: remote.changedFileCount || changedPaths.length, changedFiles: session.changedFiles.slice(0, 50), changedFilesOmitted: Math.max(0, session.changedFiles.length - 50),
            changedPaths: changedPaths.slice(0, 50), changedPathsOmitted: Math.max(0, changedPaths.length - 50),
            diffPreview: String(remote.diffPreview || '').slice(0, 10000), diffTruncated: remote.diffTruncated === true || String(remote.diffPreview || '').length > 10000,
            diffCharactersOmitted: Math.max(Number(remote.omittedDiffCharacters) || 0, String(remote.diffPreview || '').length - 10000),
            changedFilesWithoutPatch: remote.filesWithoutPatch || 0,
            localProjectEvidence: (retrieval.selectedFiles || []).slice(0, 4).map(item => ({ path: item.path, score: item.score, reasons: item.reasons || [] })),
            localEvidenceNote: 'Local project-index metadata is auxiliary only. The selected local checkout is not proven to match the remote head SHA; do not present local source text as exact remote revision content.',
            contextRetrieval: { strategy: retrieval.strategy, candidates: retrieval.candidates, estimatedTokens: retrieval.estimatedTokens, truncated: retrieval.truncated, indexCoverage: retrieval.indexCoverage },
            testRecommendations: session.testRecommendations,
            limitations: [...session.limitations, 'The remote PR/MR diff is authoritative. The local project index may represent a different revision.', 'No remote CI result is inferred. Inspect provider checks separately if required.', ...(session.indexPartial ? ['The local auxiliary index is partial.'] : [])]
          };
        }
        case 'project_code_review_context': {
          if (!agentDirectoryHandle) throw new Error('Select the project workspace before starting Code Review.');
          const identity = await projectDevelopmentEnsureIdentity(signal);
          if (!identity?.available) throw new Error(identity?.reason || 'Code Review requires the selected native workspace identity.');
          const approved = await requireAgentApproval({
            title: 'Read the current Git changes for Code Review?',
            subtitle: 'Git read-only · Code Review dossier',
            detail: 'Reads the current branch, staged and unstaged diffs, untracked path names, merge conflicts and whitespace checks. RunMind also refreshes the selected project index and reads indexed project source for review context. It does not stage, commit, restore, execute commands or modify project files.',
            risky: false, permissionCategory: 'gitRead'
          }, signal);
          if (!approved) return { cancelled: true, message: 'Code Review Git access was declined.' };
          const snapshot = await callAgentHost('git.run', { action: 'review_snapshot', contextId: workspaceContext.id }, signal, 60000);
          if (!snapshot?.success) throw new Error(snapshot?.error || 'Git review snapshot could not be collected. Select this canonical workspace with git_select_repository first.');
          await buildProjectIndex({ force: false, signal });
          const index = await loadProjectIndex();
          if (!index) throw new Error('The project index could not be refreshed for Code Review.');
          const analysis = projectDevelopmentAnalyzeGitSnapshot(index, snapshot);
          if (!analysis.changedPaths?.length) return {
            available: true, empty: true, workspace: identity.folder, branch: analysis.branch,
            message: 'No staged, unstaged, renamed or untracked changes were detected. Code Review has nothing to inspect.',
            snapshotTruncated: snapshot.truncated === true, indexUpdatedAt: index.updatedAt
          };
          const maximum = Math.max(5000, Math.min(10000, Math.floor(Number(args.max_diff_chars) || 8000)));
          const stagedRaw = String(analysis.diffs?.staged || '');
          const unstagedRaw = String(analysis.diffs?.unstaged || '');
          let stagedBudget = Math.min(stagedRaw.length, Math.floor(maximum / 2));
          let unstagedBudget = Math.min(unstagedRaw.length, maximum - stagedBudget);
          let remaining = maximum - stagedBudget - unstagedBudget;
          if (remaining > 0) {
            const stagedExtra = Math.min(remaining, stagedRaw.length - stagedBudget);
            stagedBudget += stagedExtra; remaining -= stagedExtra;
          }
          if (remaining > 0) unstagedBudget += Math.min(remaining, unstagedRaw.length - unstagedBudget);
          const stagedDiff = stagedRaw.slice(0, stagedBudget);
          const unstagedDiff = unstagedRaw.slice(0, unstagedBudget);
          const diffTruncated = stagedDiff.length < stagedRaw.length || unstagedDiff.length < unstagedRaw.length;
          const allUntrackedRows = Array.isArray(snapshot.untrackedPaths) ? snapshot.untrackedPaths : [];
          const untrackedRows = allUntrackedRows.slice(0, 50).map(path => String(path).replace(/\\/g, '/')).filter(Boolean);
          const untrackedOmitted = Math.max(0, allUntrackedRows.length - untrackedRows.length);
          const symbols = (analysis.changedSymbols || []).slice(0, 20).map(item => item.name).filter(Boolean);
          const retrieval = projectIndexRetrieveContext(index, `Review changed code ${analysis.changedPaths.slice(0, 60).join(' ')} ${symbols.join(' ')}`, { maxFiles: 4, maxTokens: 750, includeNeighbors: true });
          const testReport = projectDevelopmentBuildTestAnalysis(index, projectDevelopmentLoadMemory());
          const testRecommendations = projectDevelopmentRecommendBuildTestTargets(index, analysis.changedPaths || []);
          const workspaceStatus = await callAgentHost('process.workspace.status', { contextId: workspaceContext.id }, signal, 15000);
          let changedFileHashes = null;
          if (workspaceStatus?.selected && workspaceStatus.workspaceId && analysis.changedPaths.length > 0) {
            changedFileHashes = await callAgentHost('workspace.fs.hash', { contextId: workspaceContext.id, workspaceId: workspaceStatus.workspaceId, paths: analysis.changedPaths.slice(0, 12) }, signal, 60000);
          }
          const snapshotFingerprint = await RunMindCodeReview.hashSnapshot({ gitSnapshot: snapshot, index, changedFileHashes, changedPaths: analysis.changedPaths });
          const sessionKey = `runmind.project-code-review-sessions.v1.${identity.key}`;
          const pending = await workspaceDbAction('readonly', 'get', undefined, sessionKey) || [];
          const previous = args.resume_review_id ? (Array.isArray(pending) ? pending.find(item => item.reviewId === String(args.resume_review_id) && item.workspaceFingerprint === identity.key) : null) : null;
          if (args.resume_review_id && !previous) throw new Error('The interrupted review no longer exists or belongs to another workspace. Start a new Code Review.');
          if (previous) {
            if (new Date(previous.createdAt).getTime() <= Date.now() - 3 * 60 * 60 * 1000) throw new Error('This Code Review session expired. Start a new review.');
            if (previous.snapshotFingerprint?.complete !== true || snapshotFingerprint.complete !== true) throw new Error('This review cannot be safely resumed because its full changed-file snapshot could not be hashed. Start a new Code Review.');
            if (previous.snapshotFingerprint.fingerprint !== snapshotFingerprint.fingerprint) throw new Error('The Git working tree or indexed project changed since this review was interrupted. Start a new Code Review instead of resuming stale evidence.');
          }
          const reviewId = previous?.reviewId || `cr-${crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`}`;
          const createdAt = previous?.createdAt || new Date().toISOString();
          const progressEvents = [...(Array.isArray(previous?.progressEvents) ? previous.progressEvents : []), { stage: previous ? 'retrying' : 'context', progress: 25, message: previous ? 'Verified the interrupted snapshot is unchanged; safely restarting review analysis.' : 'Captured the current Git snapshot and project evidence.', at: new Date().toISOString() }].slice(-30);
          const session = {
            reviewId, createdAt, workspace: identity.folder, workspaceFingerprint: identity.key,
            contextId: workspaceContext.id, branch: analysis.branch, sourceType: 'local', snapshotFingerprint,
            status: 'running', stage: 'context', progress: 25, attempts: Math.max(1, Number(previous?.attempts) || 1) + (previous ? 1 : 0), progressEvents,
            indexUpdatedAt: index.updatedAt, indexVersion: Number(index.version) || null,
            indexPartial: index.stats?.truncated === true || (index.files || []).some(file => file.textTruncated || file.analysisSourceTruncated || file.manifestTruncated),
            gitSnapshotTruncated: snapshot.truncated === true, diffTruncated,
            changedFiles: (analysis.changedFiles || []).slice(0, 300), diffSummary: analysis.diffSummary || {},
            conflicts: analysis.conflicts || { count: 0, paths: [] }, testRecommendations: [
              ...(testRecommendations.recommendations?.tests || []).map(item => ({ ...item, kind: 'test' })),
              ...(testRecommendations.recommendations?.quality || []).map(item => ({ ...item, kind: 'quality' })),
              ...(testRecommendations.recommendations?.builds || []).map(item => ({ ...item, kind: 'build' }))
            ].slice(0, 30).map(item => ({
              targetId: item.id || item.targetId || null, kind: item.kind, ecosystem: item.ecosystem || null,
              name: item.name, confidence: item.recommendationConfidence || item.confidence || 'unknown',
              reason: item.reason || '', source: item.source || '', executable: item.execution?.supported === true
            })),
            changedPaths: analysis.changedPaths.slice(0, 500)
          };
          const nextPending = [...(Array.isArray(pending) ? pending.filter(item => item.reviewId !== reviewId && new Date(item.createdAt).getTime() > Date.now() - 3 * 60 * 60 * 1000) : []), session].slice(-10);
          await workspaceDbAction('readwrite', 'put', nextPending, sessionKey);
          document.dispatchEvent(new CustomEvent('runmind:code-review-progress', { detail: { reviewId, workspaceFingerprint: identity.key, status: 'running', stage: session.stage, progress: session.progress, message: previous ? 'Resume snapshot matched.' : 'Local review snapshot ready.' } }));
          const changedFiles = (analysis.changedFiles || []).slice(0, 300).map(item => ({ path: item.path, originalPath: item.originalPath || null, staged: item.staged === true, unstaged: item.unstaged === true, untracked: item.untracked === true, conflicted: item.conflicted === true, status: `${item.indexStatus || ''}${item.worktreeStatus || ''}` }));
          return {
            available: true, empty: false, reviewId, generatedAt: session.createdAt, scope: 'current-git-working-tree',
            snapshotFingerprint: { status: snapshotFingerprint.status, complete: snapshotFingerprint.complete, hashedFiles: snapshotFingerprint.hashedFiles, requestedFiles: snapshotFingerprint.requestedFiles, reason: snapshotFingerprint.reason },
            project: { root: index.rootName, indexVersion: index.version, indexUpdatedAt: index.updatedAt, partial: session.indexPartial, fileCount: index.stats?.files || index.files?.length || 0 },
            git: { branch: analysis.branch, status: analysis.status, stagedCount: analysis.summary?.staged || 0, unstagedCount: analysis.summary?.unstaged || 0, untrackedCount: analysis.summary?.untracked || 0, conflicts: analysis.conflicts, whitespace: analysis.whitespace, truncated: session.gitSnapshotTruncated },
            changedPathCount: analysis.changedPaths.length, changedPathsOmitted: Math.max(0, analysis.changedPaths.length - 50),
            changedFiles: changedFiles.slice(0, 50), changedFilesOmitted: Math.max(0, (analysis.changedFiles || []).length - 50), changedPaths: session.changedPaths.slice(0, 50),
            diffSummary: analysis.diffSummary,
            diffs: { staged: stagedDiff, unstaged: unstagedDiff, truncated: diffTruncated, omittedCharacters: Math.max(0, stagedRaw.length + unstagedRaw.length - stagedDiff.length - unstagedDiff.length) },
            untrackedPaths: untrackedRows, untrackedFilesOmitted: untrackedOmitted,
            changedSymbols: (analysis.changedSymbols || []).slice(0, 20).map(item => ({ path: item.path, name: item.name, kind: item.kind || null, change: item.change || null, confidence: item.confidence || null, changedLine: item.changedLine || null })),
            changedSymbolsOmitted: Math.max(0, (analysis.changedSymbols || []).length - 20),
            architectureImpact: analysis.architectureImpact ? {
              summary: analysis.architectureImpact.summary, risk: analysis.architectureImpact.risk,
              confidence: analysis.architectureImpact.confidence,
              directDependents: (analysis.architectureImpact.directDependents || []).slice(0, 12),
              transitiveDependents: (analysis.architectureImpact.transitiveDependents || []).slice(0, 12),
              impactedModules: (analysis.architectureImpact.impactedModules || []).slice(0, 10),
              tests: (analysis.architectureImpact.tests || []).slice(0, 12).map(item => typeof item === 'string' ? item : ({ path: item.path || item.testPath || null, confidence: item.confidence || null, reason: item.reason || null })),
              limitations: (analysis.architectureImpact.limitations || []).slice(0, 10)
            } : null,
            rankedProjectEvidence: (retrieval.selectedFiles || []).slice(0, 4),
            rankedProjectEvidenceOmitted: Math.max(0, (retrieval.selectedFiles || []).length - 4),
            contextRetrieval: { strategy: retrieval.strategy, candidates: retrieval.candidates, estimatedTokens: retrieval.estimatedTokens, budgetTokens: retrieval.budgetTokens, truncated: retrieval.truncated, indexCoverage: retrieval.indexCoverage, note: retrieval.note },
            testRecommendations: {
              summary: testRecommendations.summary || {},
              tests: (testRecommendations.recommendations?.tests || []).slice(0, 8).map(item => ({ id: item.id || null, name: item.name || null, ecosystem: item.ecosystem || null, confidence: item.recommendationConfidence || item.confidence || null, reason: item.reason || null, source: item.source || null })),
              quality: (testRecommendations.recommendations?.quality || []).slice(0, 5).map(item => ({ id: item.id || null, name: item.name || null, ecosystem: item.ecosystem || null, confidence: item.recommendationConfidence || item.confidence || null, reason: item.reason || null, source: item.source || null })),
              builds: (testRecommendations.recommendations?.builds || []).slice(0, 5).map(item => ({ id: item.id || null, name: item.name || null, ecosystem: item.ecosystem || null, confidence: item.recommendationConfidence || item.confidence || null, reason: item.reason || null, source: item.source || null })),
              affectedTestFiles: (testRecommendations.recommendations?.affectedTestFiles || []).slice(0, 12).map(item => typeof item === 'string' ? item : ({ path: item.path || null, confidence: item.confidence || null, reason: item.reason || null })),
              truncated: testRecommendations.truncated === true
            },
            buildTestCoverage: { targetsDiscovered: testReport.targets?.length || 0, history: testReport.history?.summary || null },
            limitations: [
              'Only the captured local Git working tree is in scope. This is not a review of every commit on a branch or a remote pull request.',
              'Untracked file contents come from the bounded Project Intelligence index. Ignored, excluded, binary, unindexed or truncated files may be omitted.',
              'The review dossier has a bounded diff and evidence preview. Read changed files and relevant neighbors through read_file rather than treating the preview as the complete source.',
              'The static dependency graph and test recommendations are heuristic and may not capture dynamic dependencies or runtime behavior.',
              ...(snapshot.truncated ? ['The native Git snapshot was truncated. Findings must not be described as exhaustive.'] : []),
              ...(diffTruncated ? ['The diff payload was truncated to the review budget.'] : []),
              ...(untrackedOmitted ? [`${untrackedOmitted} untracked file(s) could not be included as source evidence.`] : []),
              ...(index.stats?.truncated ? ['The project index is partial.'] : [])
            ]
          };
        }
        case 'update_project_code_review_progress': {
          if (!agentDirectoryHandle) throw new Error('Select the project workspace before updating Code Review progress.');
          const identity = await projectDevelopmentEnsureIdentity(signal);
          if (!identity?.available) throw new Error(identity?.reason || 'The selected workspace identity is unavailable.');
          const reviewId = String(args.review_id || '').trim();
          const key = `runmind.project-code-review-sessions.v1.${identity.key}`;
          const pending = await workspaceDbAction('readonly', 'get', undefined, key) || [];
          const rows = Array.isArray(pending) ? pending : [];
          const index = rows.findIndex(item => item.reviewId === reviewId && item.workspaceFingerprint === identity.key);
          if (index < 0) throw new Error('The Code Review session is no longer active in this workspace.');
          const stages = new Set(['context','analysis','verification','saving','interrupted','retrying']);
          const stage = String(args.stage || 'analysis');
          if (!stages.has(stage)) throw new Error('Unsupported Code Review stage.');
          const progress = Math.max(0, Math.min(100, Math.floor(Number(args.progress) || 0)));
          const message = String(args.message || '').replace(/[\u0000-\u001f]/g, ' ').slice(0, 300);
          const current = { ...rows[index], stage, progress, status: stage === 'interrupted' ? 'interrupted' : 'running', updatedAt: new Date().toISOString(), progressEvents: [...(Array.isArray(rows[index].progressEvents) ? rows[index].progressEvents : []), { stage, progress, message, at: new Date().toISOString() }].slice(-30) };
          const next = [...rows]; next[index] = current;
          await workspaceDbAction('readwrite', 'put', next, key);
          document.dispatchEvent(new CustomEvent('runmind:code-review-progress', { detail: { reviewId, workspaceFingerprint: identity.key, status: current.status, stage, progress, message } }));
          return { updated: true, reviewId, status: current.status, stage, progress, message };
        }
        case 'submit_project_code_review': {
          if (!agentDirectoryHandle) throw new Error('Select the project workspace before saving a Code Review.');
          if (!globalThis.RunMindCodeReview || !globalThis.RunMindVerification) throw new Error('The Code Review and verification modules are unavailable.');
          const identity = await projectDevelopmentEnsureIdentity(signal);
          if (!identity?.available) throw new Error(identity?.reason || 'The selected native workspace identity is unavailable.');
          const sessionKey = `runmind.project-code-review-sessions.v1.${identity.key}`;
          const pending = await workspaceDbAction('readonly', 'get', undefined, sessionKey) || [];
          const reviewId = String(args.review_id || '').trim();
          const session = (Array.isArray(pending) ? pending : []).find(item => item.reviewId === reviewId && item.workspaceFingerprint === identity.key);
          if (!session) throw new Error('The review_id is unknown, expired, or belongs to another workspace. Start a fresh project_code_review_context before submitting findings.');
          if (Date.now() - new Date(session.createdAt).getTime() > 3 * 60 * 60 * 1000) throw new Error('This Code Review session expired. Start a fresh review so findings are checked against current project evidence.');
          const progressRows = (Array.isArray(pending) ? pending : []).map(item => item.reviewId === reviewId ? { ...item, stage: 'saving', progress: 90, status: 'running', progressEvents: [...(Array.isArray(item.progressEvents) ? item.progressEvents : []), { stage: 'saving', progress: 90, message: 'Validating findings and writing local review history.', at: new Date().toISOString() }].slice(-30) } : item);
          await workspaceDbAction('readwrite', 'put', progressRows, sessionKey);
          document.dispatchEvent(new CustomEvent('runmind:code-review-progress', { detail: { reviewId, workspaceFingerprint: identity.key, status: 'running', stage: 'saving', progress: 90, message: 'Validating findings and saving review.' } }));
          const index = await loadProjectIndex();
          if (!index || index.updatedAt !== session.indexUpdatedAt) throw new Error('The project index changed after this review snapshot was captured. Start a fresh Code Review before submitting findings.');
          const suppliedFindings = Array.isArray(args.findings) ? args.findings : [];
          const omittedFindings = Math.max(0, suppliedFindings.length - RunMindCodeReview.maxFindings);
          const normalizedFindings = RunMindCodeReview.deduplicateFindings(suppliedFindings.slice(0, RunMindCodeReview.maxFindings).map(RunMindCodeReview.normalizeFinding));
          const verifierInput = normalizedFindings.map(item => ({
            rule_id: item.ruleId || undefined, title: item.title, claim: item.claim,
            evidence: item.evidence.map(evidence => ({ path: evidence.path, line_start: evidence.lineStart || undefined, line_end: evidence.lineEnd || undefined, quote: evidence.quote || undefined }))
          }));
          const verification = session.sourceType === 'remote'
            ? { verificationVersion: RunMindVerification.version, results: normalizedFindings.map(() => ({ note: 'Remote review evidence was not assessed against the local checkout.' })), omittedFindings: 0, truncated: false }
            : RunMindVerification.verifySubmittedFindings(index, verifierInput);
          const record = RunMindCodeReview.buildReviewRecord({ session, summary: args.summary, assessment: args.assessment, findings: normalizedFindings, verification, recommendations: args.recommendations, omittedFindings });
          const historyKey = `runmind.project-code-reviews.v1.${identity.key}`;
          const priorHistory = await workspaceDbAction('readonly', 'get', undefined, historyKey) || [];
          const history = [record, ...(Array.isArray(priorHistory) ? priorHistory.filter(item => item.id !== record.id) : [])].slice(0, RunMindCodeReview.maxReviews);
          let serialized = JSON.stringify(history);
          while (serialized.length > 3 * 1024 * 1024 && history.length > 1) { history.pop(); serialized = JSON.stringify(history); }
          if (serialized.length > 3 * 1024 * 1024) throw new Error('This review is too large to persist safely. Reduce findings or evidence and submit again.');
          await workspaceDbAction('readwrite', 'put', history, historyKey);
          const remaining = (Array.isArray(pending) ? pending : []).filter(item => item.reviewId !== reviewId);
          await workspaceDbAction('readwrite', 'put', remaining, sessionKey);
          document.dispatchEvent(new CustomEvent('runmind:code-review-progress', { detail: { reviewId, workspaceFingerprint: identity.key, status: 'completed', stage: 'completed', progress: 100, message: 'Review saved.' } }));
          document.dispatchEvent(new CustomEvent('runmind:code-review-updated', { detail: { review: record, workspaceFingerprint: identity.key } }));
          return {
            saved: true, reviewId: record.id, createdAt: record.createdAt, workspace: record.workspace, branch: record.branch,
            changedFiles: record.changedFiles.length, findings: record.findings.length, omittedFindings: record.verification.omitted,
            severityCounts: record.severityCounts, verificationCounts: record.verificationCounts,
            verificationPolicy: record.verification.policy,
            message: 'The Code Review was saved to local project history. Natural-language findings remain AI-generated hypotheses; inspect evidence and verification status before acting.'
          };
        }
        case 'publish_project_code_review': {
          if (!agentDirectoryHandle) throw new Error('Select the project workspace before publishing a Code Review.');
          const identity = await projectDevelopmentEnsureIdentity(signal);
          if (!identity?.available) throw new Error(identity?.reason || 'The selected workspace identity is unavailable.');
          const reviewId = String(args.review_id || '').trim();
          const historyKey = `runmind.project-code-reviews.v1.${identity.key}`;
          const history = await workspaceDbAction('readonly', 'get', undefined, historyKey) || [];
          const record = (Array.isArray(history) ? history : []).find(item => item.id === reviewId);
          if (!record) throw new Error('The saved review was not found in this workspace.');
          const remote = globalThis.RunMindReviewIntegrations?.normalizeRemoteSource(record.remoteSource);
          if (record.sourceType !== 'remote' || !remote?.provider || !remote?.url) throw new Error('Only a saved remote GitHub/GitLab review can be published. Local reviews cannot be published remotely.');
          if (record.publication?.published === true) throw new Error('This review has already been published. A second comment would duplicate it.');
          const approved = await requireAgentApproval({
            title: `Publish this Code Review to ${remote.provider === 'github' ? 'GitHub' : 'GitLab'}?`,
            subtitle: 'Remote write · public or repository-visible comment',
            detail: `Publishes the saved RunMind Code Review ${reviewId} to ${remote.url} as a pull-request issue comment or merge-request note. This is an external write and cannot be undone reliably. The complete Markdown report will be sent using the token stored in Windows Credential Manager.`,
            risky: true, alwaysAsk: true, permissionCategory: 'gitRemote'
          }, signal);
          if (!approved) return { cancelled: true, message: 'Publishing was declined.' };
          const body = RunMindCodeReview.toMarkdown(record);
          if (body.length > 60000) throw new Error('The saved review is too large to publish as one comment. Export Markdown or reduce the report first.');
          const expectedHeadSha = String(remote.headSha || '').trim();
          if (!/^[a-f0-9]{40,64}$/i.test(expectedHeadSha)) throw new Error('The saved review has no valid remote head SHA. Publishing is blocked to prevent commenting on a revision that was not reviewed.');
          const result = await callAgentHost('review.integrations.publish', { url: remote.url, body, expected_head_sha: expectedHeadSha }, signal, 70000);
          const updatedRecord = { ...record, publication: { published: result?.published === true, provider: remote.provider, url: result?.url || remote.url, remoteCommentId: result?.id || null, publishedAt: new Date().toISOString() } };
          const updatedHistory = [updatedRecord, ...(Array.isArray(history) ? history.filter(item => item.id !== reviewId) : [])].slice(0, RunMindCodeReview.maxReviews);
          await workspaceDbAction('readwrite', 'put', updatedHistory, historyKey);
          document.dispatchEvent(new CustomEvent('runmind:code-review-updated', { detail: { review: updatedRecord, workspaceFingerprint: identity.key } }));
          return { published: true, provider: remote.provider, reviewId, commentId: updatedRecord.publication.remoteCommentId, url: updatedRecord.publication.url, message: 'The saved review was published successfully.' };
        }
        case 'project_build_test_intelligence': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          await projectDevelopmentEnsureIdentity(signal);
          // Refresh incrementally before making recommendations so target IDs and declared commands reflect the current workspace.
          await buildProjectIndex({ force: false, signal });
          const index = await loadProjectIndex();
          if (!index) throw new Error('The project index could not be refreshed for build/test analysis.');
          const report = projectDevelopmentBuildTestAnalysis(index, projectDevelopmentLoadMemory(), Array.isArray(args.ci_results) ? args.ci_results : []);
          const explicitChangedPaths = Array.isArray(args.changed_paths) ? args.changed_paths.slice(0, 1000) : [];
          let currentChanges = explicitChangedPaths.length ? { branch: null, changedPaths: explicitChangedPaths, affectedTests: [], source: 'user-supplied-paths' } : null;
          if (!explicitChangedPaths.length && args.include_git_changes !== false) {
            try {
              const gitReadApproved = await requireAgentApproval({ title: 'Read Git status for build/test recommendations?', subtitle: 'Git read-only · changed-file discovery', detail: 'Reads the current branch, staged/unstaged diff and changed paths only. It does not modify Git data.', risky: false, permissionCategory: 'gitRead' }, signal);
              if (gitReadApproved) {
                const snapshot = await callAgentHost('git.run', { action: 'review_snapshot', contextId: workspaceContext.id }, signal, 45000);
                if (snapshot?.success) {
                  const review = projectDevelopmentAnalyzeGitSnapshot(index, snapshot);
                  currentChanges = { branch: review.branch, changedPaths: review.changedPaths, affectedTests: review.testImpact?.tests || [], source: 'git-working-tree',
                    note: 'These are current working-tree changes alongside recorded run failures. They indicate possible investigation relationships, not proof that a change caused a failure.' };
                }
              }
            } catch (error) {
              if (signal?.aborted || error?.name === 'AbortError') throw error;
              // Static target inventory remains useful without a Git repository or Git-read approval.
            }
          }
          const changePaths = Array.isArray(currentChanges?.changedPaths) ? currentChanges.changedPaths : [];
          const recommendations = projectDevelopmentRecommendBuildTestTargets(index, changePaths);
          if (currentChanges) currentChanges.affectedTests = recommendations.recommendations?.affectedTestFiles || currentChanges.affectedTests || [];
          const failedRuns = report.history.commands.filter(item => item.failureCount > 0).map(item => ({ command: item.command, failures: item.failureCount, flaky: item.flaky, environmentOutcomeDiffers: item.environmentOutcomeDiffers, environmentSignal: item.environmentSignal, currentAffectedTests: currentChanges?.affectedTests || [] })).slice(0, 30);
          return { ...report, currentChanges, recommendations, failureChangeCorrelation: failedRuns, failureCorrelationNote: 'Current changes are not temporally tied to each historical run; correlation is a lead for investigation, not causation.' };
        }
        case 'project_run_build_test_target': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          await buildProjectIndex({ force: false, signal });
          const index = await loadProjectIndex();
          if (!index) throw new Error('Build or refresh Project Understanding before running a target.');
          const target = projectDevelopmentResolveBuildTarget(index, args.target_id);
          const timeout = Math.max(1, Math.min(900, Number(args.timeout_seconds) || 300));
          const identity = await projectDevelopmentEnsureIdentity(signal);
          if (!identity?.available) throw new Error(identity?.reason || 'Select the same native workspace before running build/test targets.');
          if (target.execution.strategy === 'package-script') {
            return await executeAgentToolInternal('project_run_script', { package_path: target.execution.packagePath, script: target.execution.script, timeout_seconds: timeout }, signal, assistantMessage, taskContext);
          }
          if (target.execution.strategy !== 'native-argv') throw new Error('This target has no approved fixed executor.');
          const commandPreview = target.execution.commandPreview;
          const detail = `Project target: ${target.name}
Type: ${target.kind}
Ecosystem: ${target.ecosystem}
Source: ${target.source}
Working directory: ${target.execution.workingDirectory || '(workspace root)'}
Command: ${commandPreview}
Timeout: ${timeout} seconds

${target.execution.riskNote || 'This target executes project-defined build or test behavior.'}

RunMind invokes a fixed executable and argument list; it does not accept a free-form shell command. The target may write build artifacts, run project code, access the network or download dependencies through its own build tool. RunMind will not install or update dependencies itself. Fresh approval is required for every execution.`;
          const approved = await requireAgentApproval({ title: `Run ${target.kind} target '${target.name}'?`, subtitle: `${target.ecosystem} · ${target.confidence} discovery`, detail, risky: true, alwaysAsk: true }, signal);
          if (!approved) return { cancelled: true, executed: false, target: { id: target.id, name: target.name, kind: target.kind, source: target.source } };
          const started = Date.now();
          const script = projectDevelopmentBuildTargetPowerShellScript(target);
          const native = await callAgentHost('process.powershell', { script, working_directory: target.execution.workingDirectory || '', timeout_seconds: timeout, contextId: workspaceContext.id }, signal, timeout * 1000 + 15000);
          const rawStdout = String(native?.stdout || '');
          const rawStderr = String(native?.stderr || '');
          const stdout = rawStdout.slice(0, 30000);
          const stderr = rawStderr.slice(0, 12000);
          const stdoutTruncated = rawStdout.length > stdout.length;
          const stderrTruncated = rawStderr.length > stderr.length;
          const output = `${rawStdout}\n${rawStderr}`.trim();
          const excerpt = output.split(/\r?\n/).filter(line => /(?:test|pass|fail|error|exception|warning|built|compiled|skipped)/i.test(line)).slice(-10).join('\n') || output.slice(-600);
          const exitCode = Number.isFinite(Number(native?.exitCode)) ? Number(native.exitCode) : null;
          const success = exitCode === 0;
          const environmentLine = output.split(/\r?\n/).find(line => line.startsWith('[RunMind Environment]')) || '';
          const environment = Object.fromEntries([...environmentLine.matchAll(/(node|packageManager|packageManagerVersion|os|powershell)=([^;]+)/g)].map(match => [match[1], match[2].trim().slice(0, 100)]));
          projectDevelopmentRecordRun({ kind: target.kind, command: commandPreview, scriptName: target.name, success, exitCode, durationMs: Date.now() - started, excerpt,
            failureSignature: projectDevelopmentRedact(native?.stderr || native?.stdout || '', 2000).toLowerCase().replace(/\d+/g, '#').slice(0, 200), environment });
          return { executed: true, success, exitCode, durationMs: Date.now() - started, target: { id: target.id, name: target.name, kind: target.kind, ecosystem: target.ecosystem, source: target.source, confidence: target.confidence }, command: commandPreview, workingDirectory: target.execution.workingDirectory || '', environment, stdout, stderr,
            outputTruncated: native?.outputTruncated === true || stdoutTruncated || stderrTruncated,
            outputLimits: { nativeCaptureCharactersPerStream: 512 * 1024, stdoutReturnedCharacters: stdout.length, stderrReturnedCharacters: stderr.length, stdoutOmittedCharacters: Math.max(0, rawStdout.length - stdout.length), stderrOmittedCharacters: Math.max(0, rawStderr.length - stderr.length), nativeCaptureTruncated: native?.outputTruncated === true, chatWindowOutputTruncated: stdoutTruncated || stderrTruncated },
            historyRecorded: true, note: 'Exit code 0 confirms command completion, not application correctness or complete test coverage. Inspect the reported test counts and failures. Output truncation is explicitly reported; the complete process log may not be present in this response.' };
        }
        case 'project_dependency_health': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          const index = await loadProjectIndex() || await buildProjectIndex({ force: false, signal });
          if (!index) throw new Error('Project index could not be loaded or built.');
          const report = projectDevelopmentDependencyAnalysis(index);
          if (String(args.action || 'inspect') !== 'audit') return report;
          const rootPackage = projectDevelopmentPackageRecords(index).find(item => item.path === 'package.json' && item.data)?.data;
          const manager = String(rootPackage?.packageManager || index.toolchains?.packageManager || (report.summary.lockfiles.includes('package-lock.json') ? 'npm' : '')).split('@')[0].toLowerCase();
          const commands = {
            npm: { audit: "& 'npm.cmd' audit --json", outdated: "& 'npm.cmd' outdated --json" },
            pnpm: { audit: "& 'pnpm.cmd' audit --json", outdated: "& 'pnpm.cmd' outdated --format json" },
            yarn: { audit: "& 'yarn.cmd' npm audit --json", outdated: "& 'yarn.cmd' outdated --json" }
          };
          if (!commands[manager]) throw new Error('A supported, unambiguous npm, pnpm or modern Yarn package manager is required for an approved audit. Bun and nonstandard lockfiles are currently inventory-only.');
          const script = `$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$auditOutput = (${commands[manager].audit} 2>&1 | Out-String)
$auditExitCode = $LASTEXITCODE
$outdatedOutput = (${commands[manager].outdated} 2>&1 | Out-String)
$outdatedExitCode = $LASTEXITCODE
[pscustomobject]@{ packageManager = '${manager}'; auditExitCode = $auditExitCode; auditOutput = $auditOutput.Substring(0, [Math]::Min(100000, $auditOutput.Length)); outdatedExitCode = $outdatedExitCode; outdatedOutput = $outdatedOutput.Substring(0, [Math]::Min(50000, $outdatedOutput.Length)) } | ConvertTo-Json -Compress -Depth 8`;
          const timeout = Math.max(15, Math.min(180, Number(args.timeout_seconds) || 120));
          const approved = await requireAgentApproval({ title: 'Run the JavaScript dependency security audit?', subtitle: `${manager} · read-only package audit · network access`, detail: `Working directory: selected project workspace
Command: ${manager === 'npm' ? 'npm audit --json; npm outdated --json' : manager === 'pnpm' ? 'pnpm audit --json; pnpm outdated --format json' : 'yarn npm audit --json; yarn outdated --json'}
Timeout: ${timeout} seconds

This contacts configured package registries/advisory sources. It does not install, update, rewrite lockfiles or modify project files.`, risky: true, alwaysAsk: true }, signal);
          if (!approved) return { ...report, audit: { ...report.audit, status: 'cancelled', executed: false } };
          const native = await callAgentHost('process.powershell', { script, working_directory: '', timeout_seconds: timeout, contextId: workspaceContext.id }, signal, timeout * 1000 + 15000);
          let auditPayload = null; try { auditPayload = JSON.parse(String(native?.stdout || '').trim()); } catch (_) {}
          const raw = String(auditPayload?.auditOutput || native?.stdout || native?.stderr || '').slice(0, 100000);
          const outdatedRaw = String(auditPayload?.outdatedOutput || '').slice(0, 50000);
          let parsed = null, outdatedParsed = null;
          try { parsed = JSON.parse(raw); } catch (_) {}
          try { outdatedParsed = JSON.parse(outdatedRaw); } catch (_) {}
          const vulnerabilities = parsed?.metadata?.vulnerabilities || {};
          const advisories = Object.entries(parsed?.vulnerabilities || {}).slice(0, 200).map(([name, item]) => ({ name, severity: String(item?.severity || 'unknown'), direct: item?.isDirect === true, range: String(item?.range || '').slice(0, 120), fixAvailable: item?.fixAvailable ?? null, via: (Array.isArray(item?.via) ? item.via : []).slice(0, 5).map(value => typeof value === 'string' ? value : String(value?.title || value?.name || 'advisory').slice(0, 160)) }));
          const outdatedPackages = Array.isArray(outdatedParsed) ? outdatedParsed : outdatedParsed && typeof outdatedParsed === 'object' ? Object.entries(outdatedParsed).map(([name, item]) => ({ name, ...(item || {}) })) : [];
          report.audit = { status: parsed ? 'completed' : 'unparsed-output', executed: true, packageManager: manager, exitCode: auditPayload?.auditExitCode ?? native?.exitCode ?? null,
            vulnerabilityCounts: vulnerabilities, packagesWithAdvisories: advisories.length, advisories,
            outdatedStatus: outdatedParsed ? 'completed' : 'unparsed-output', outdatedExitCode: auditPayload?.outdatedExitCode ?? null,
            outdatedPackages: outdatedPackages.slice(0, 200).map(item => ({ name: String(item.name || item.package || '').slice(0, 160), current: String(item.current || item.version || '').slice(0, 80), wanted: String(item.wanted || '').slice(0, 80), latest: String(item.latest || '').slice(0, 80), location: String(item.location || '').slice(0, 200) })),
            rawOutputPreview: projectDevelopmentRedact(raw, 1800), outdatedOutputPreview: projectDevelopmentRedact(outdatedRaw, 1000),
            note: 'Vulnerability and outdated-package results reflect the configured package registry/source at execution time. Package-manager version differences may affect outdated JSON output. No dependency updates or installs were performed.' };
          return report;
        }
        case 'project_environment_check': {
          const timeout = Math.max(5, Math.min(60, Number(args.timeout_seconds) || 20));
          const script = `$ErrorActionPreference = 'Continue'
$names = @('node','npm','pnpm','yarn','bun','git')
$items = foreach ($name in $names) { $command = Get-Command $name -ErrorAction SilentlyContinue | Select-Object -First 1; if (-not $command) { [pscustomobject]@{ name = $name; installed = $false; version = $null; exitCode = $null } } else { $output = (& $name --version 2>&1 | Out-String).Trim(); [pscustomobject]@{ name = $name; installed = $true; version = $output.Substring(0, [Math]::Min(160, $output.Length)); exitCode = $LASTEXITCODE } } }
ConvertTo-Json -InputObject @($items) -Compress -Depth 4`;
          const approved = await requireAgentApproval({ title: 'Probe the local JavaScript development environment?', subtitle: 'Fixed read-only version checks', detail: `Checks: node, npm, pnpm, yarn, bun and git
Timeout: ${timeout} seconds

RunMind will only query executable availability and version output. It will not install, update, configure or repair tools.`, risky: true, alwaysAsk: true }, signal);
          if (!approved) return { cancelled: true, executed: false };
          const native = await callAgentHost('process.powershell', { script, working_directory: '', timeout_seconds: timeout, contextId: workspaceContext.id }, signal, timeout * 1000 + 15000);
          let toolsFound = []; try { toolsFound = JSON.parse(String(native?.stdout || '')); } catch (_) {}
          const index = await loadProjectIndex();
          const declared = index?.toolchains || {};
          const rootRecord = projectDevelopmentPackageRecords(index).find(item => item.path === 'package.json' && item.data);
          return { executed: true, exitCode: native?.exitCode ?? null, tools: Array.isArray(toolsFound) ? toolsFound : [], declared: { nodeEngine: rootRecord?.data?.engines?.node || null, packageManager: rootRecord?.data?.packageManager || declared.packageManager || null, lockfiles: declared.lockfiles || [] },
            comparison: 'Compare observed versions with package.json engines/packageManager and lockfiles. An installed version alone does not prove compatibility.', stdoutPreview: projectDevelopmentRedact(native?.stdout || '', 12000), stderrPreview: projectDevelopmentRedact(native?.stderr || '', 3000) };
        }
        case 'project_run_script': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          const index = await loadProjectIndex() || await buildProjectIndex({ force: false, signal });
          if (!index) throw new Error('Project index could not be loaded or built.');
          const rawPackagePath = String(args.package_path || '').replace(/\\/g, '/');
          if (rawPackagePath.startsWith('/') || /^[A-Za-z]:/.test(rawPackagePath) || rawPackagePath.split('/').some(part => part === '..' || part === '.')) throw new Error('package_path must be a normalized workspace-relative directory.');
          const requestedPackagePath = rawPackagePath.replace(/^\.\//, '').replace(/\/+$/g, '');
          const packageRelativePath = requestedPackagePath ? `${requestedPackagePath}/package.json` : 'package.json';
          const packageRecord = projectDevelopmentPackageRecords(index).find(item => item.path.toLowerCase() === packageRelativePath.toLowerCase() && item.data);
          if (!packageRecord) throw new Error(`No valid ${packageRelativePath} was found in the project index.`);
          const scriptName = String(args.script || '').trim();
          if (!/^[A-Za-z0-9:_-]{1,100}$/.test(scriptName) || typeof packageRecord.data.scripts?.[scriptName] !== 'string') throw new Error(`'${scriptName}' is not a declared package.json script.`);
          const packageManagerInfo = projectDevelopmentPackageManager(index, requestedPackagePath, packageRecord.data);
          const packageManager = packageManagerInfo.manager;
          const executable = { npm: 'npm.cmd', pnpm: 'pnpm.cmd', yarn: 'yarn.cmd', bun: 'bun.exe' }[packageManager];
          if (!packageManagerInfo.supported || !executable) throw new Error(packageManagerInfo.reason || 'The package manager is ambiguous or unsupported.');
          const scriptEvidence = `${scriptName} ${packageRecord.data.scripts[scriptName]}`;
          const category = /test|spec|vitest|jest|mocha|playwright|tap/i.test(scriptEvidence) ? 'test' : /build|bundle|compile|tsc|vite|webpack|rollup|esbuild/i.test(scriptEvidence) ? 'build' : /lint|eslint|prettier|format|typecheck|check/i.test(scriptEvidence) ? 'quality' : 'other';
          const commandName = executable.replace(/'/g, "''");
          const safeScript = scriptName.replace(/'/g, "''");
          const runArguments = packageManager === 'bun' ? `& '${commandName}' run '${safeScript}'` : `& '${commandName}' run '${safeScript}'`;
          const timeout = Math.max(1, Math.min(900, Number(args.timeout_seconds) || 300));
          const packageDirectory = requestedPackagePath;
          const approved = await requireAgentApproval({ title: `Run package script '${scriptName}'?`, subtitle: `${packageManager} · ${category} · executes project code`, detail: `Package: ${packageRelativePath}
Command: ${packageManager} run ${scriptName}
Working directory: ${packageDirectory || '(workspace root)'}
Declared script: ${String(packageRecord.data.scripts[scriptName]).slice(0, 700)}
Timeout: ${timeout} seconds

The script may execute arbitrary project lifecycle/build/test code and may write files or access the network. RunMind records only a redacted command/result summary; full output remains in this tool result.`, risky: true, alwaysAsk: true }, signal);
          if (!approved) return { cancelled: true, executed: false };
          const started = Date.now();
          const runScript = `$ErrorActionPreference = 'Continue'\n$nodeVersion = if (Get-Command node -ErrorAction SilentlyContinue) { (& node --version 2>&1 | Out-String).Trim() } else { 'not-found' }\n$managerVersion = if (Get-Command '${commandName}' -ErrorAction SilentlyContinue) { (& '${commandName}' --version 2>&1 | Out-String).Trim() } else { 'not-found' }\n$osVersion = [Environment]::OSVersion.VersionString\n$powerShellVersion = [string]$PSVersionTable.PSVersion\nWrite-Output ('[RunMind Environment] node={0}; packageManager=${packageManager}; packageManagerVersion={1}; os={2}; powershell={3}' -f $nodeVersion.Replace([char]13,' ').Replace([char]10,' '), $managerVersion.Replace([char]13,' ').Replace([char]10,' '), $osVersion, $powerShellVersion)\n${runArguments}\nexit $LASTEXITCODE`;
          const native = await callAgentHost('process.powershell', { script: runScript, working_directory: packageDirectory, timeout_seconds: timeout, contextId: workspaceContext.id }, signal, timeout * 1000 + 15000);
          const rawStdout = String(native?.stdout || '');
          const rawStderr = String(native?.stderr || '');
          const stdout = rawStdout.slice(0, 30000);
          const stderr = rawStderr.slice(0, 12000);
          const stdoutTruncated = rawStdout.length > stdout.length;
          const stderrTruncated = rawStderr.length > stderr.length;
          const output = `${rawStdout}\n${rawStderr}`.trim();
          const excerpt = output.split(/\r?\n/).filter(line => /(?:test|pass|fail|error|exception|warning|built|compiled|vulnerab)/i.test(line)).slice(-8).join('\n') || output.slice(-500);
          const environmentLine = output.split(/\r?\n/).find(line => line.startsWith('[RunMind Environment]')) || '';
          const environment = Object.fromEntries([...environmentLine.matchAll(/(node|packageManager|packageManagerVersion|os|powershell)=([^;]+)/g)].map(match => [match[1], match[2].trim().slice(0, 100)]));
          if (category !== 'other') {
            const normalizedFailure = projectDevelopmentRedact(native?.stderr || native?.stdout || '', 2000).toLowerCase().replace(/\d+/g, '#').slice(0, 200);
            await projectDevelopmentEnsureIdentity(signal);
            projectDevelopmentRecordRun({ kind: category, command: `${packageManager} run ${scriptName}`, scriptName, success: Number(native?.exitCode) === 0, exitCode: native?.exitCode, durationMs: Date.now() - started, excerpt, failureSignature: normalizedFailure, environment });
          }
          return { package: packageRelativePath, packageManager, script: scriptName, declaredCommand: String(packageRecord.data.scripts[scriptName]).slice(0, 700), executed: true, exitCode: native?.exitCode ?? null, success: Number(native?.exitCode) === 0, durationMs: Date.now() - started, environment, stdout, stderr,
            outputTruncated: native?.outputTruncated === true || stdoutTruncated || stderrTruncated,
            outputLimits: { nativeCaptureCharactersPerStream: 512 * 1024, stdoutReturnedCharacters: stdout.length, stderrReturnedCharacters: stderr.length, stdoutOmittedCharacters: Math.max(0, rawStdout.length - stdout.length), stderrOmittedCharacters: Math.max(0, rawStderr.length - stderr.length), nativeCaptureTruncated: native?.outputTruncated === true, chatWindowOutputTruncated: stdoutTruncated || stderrTruncated },
            historyRecorded: category !== 'other' && !!projectDevelopmentIdentity?.key };
        }
        case 'project_session_memory': {
          const identity = await projectDevelopmentEnsureIdentity(signal);
          if (!identity?.available) throw new Error(identity?.reason || 'Select the native workspace before accessing cross-session project memory.');
          if (String(args.action || 'read') === 'read') return projectDevelopmentReadMemory();
          if (String(args.action || '') !== 'remember_decision') throw new Error('Unsupported project memory action.');
          const approved = await requireAgentApproval({ title: 'Remember this project decision?', subtitle: 'Local cross-session memory · no project file will be changed', detail: `Decision: ${String(args.title || '').slice(0, 160)}

${String(args.detail || '').slice(0, 900)}

This note is stored locally in the RunMind WebView profile for this workspace.`, risky: false, alwaysAsk: true }, signal);
          if (!approved) return { cancelled: true, saved: false };
          return projectDevelopmentRecordDecision(args.title, args.detail);
        }
        case 'project_agent_change_audit': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          const identity = await projectDevelopmentEnsureIdentity(signal);
          if (!identity?.available) throw new Error(identity?.reason || 'Select the native workspace before auditing Agent-owned changes.');
          const approved = await requireAgentApproval({ title: 'Inspect Git status for the Agent change audit?', subtitle: 'Git read-only · ownership verification', detail: 'Reads current changed paths to compare them with RunMind-owned change receipts. No Git state or source file is modified.', risky: false, permissionCategory: 'gitRead' }, signal);
          if (!approved) return { cancelled: true, message: 'Agent change audit was declined.' };
          const snapshot = await callAgentHost('git.run', { action: 'review_snapshot', contextId: workspaceContext.id }, signal, 60000);
          const report = projectDevelopmentBuildOwnedChangeAudit(snapshot);
          for (const item of (report.ownedChanges || []).slice(0, 30)) {
            try {
              let before = '';
              if (item.backupPath) { const source = await getFileAtPath(agentDirectoryHandle, item.backupPath); const file = await source.handle.getFile(); if (file.size <= 2 * 1024 * 1024) before = await file.text(); }
              let after = '', currentExists = true, currentFile = null;
              try { const current = await getFileAtPath(agentDirectoryHandle, item.path); currentFile = await current.handle.getFile(); if (currentFile.size <= 2 * 1024 * 1024) after = await currentFile.text(); }
              catch (error) { if (error?.name === 'NotFoundError') currentExists = false; else throw error; }
              const currentSha256 = currentExists && currentFile ? await projectDevelopmentHashBlob(currentFile).catch(() => '') : '';
              const textPath = /\.(?:[cm]?[jt]sx?|html?|css|svg|json|md|ya?ml|xml|txt|toml)$/i.test(item.path);
              const oldLines = before.split(/\r?\n/), newLines = after.split(/\r?\n/);
              let prefix = 0; while (prefix < Math.min(oldLines.length, newLines.length) && oldLines[prefix] === newLines[prefix]) prefix++;
              let suffix = 0; while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]) suffix++;
              item.currentExists = currentExists;
              item.currentSha256 = currentSha256 || null;
              item.hashMatchesRecordedWrite = !!currentSha256 && currentSha256 === item.recordedCurrentSha256;
              item.beforeAfter = textPath && (item.backupPath || item.operation === 'create') ? { firstChangedLine: prefix + 1, removed: oldLines.slice(prefix, Math.max(prefix, oldLines.length - suffix)).slice(0, 60), added: newLines.slice(prefix, Math.max(prefix, newLines.length - suffix)).slice(0, 60), truncated: oldLines.length - prefix - suffix > 60 || newLines.length - prefix - suffix > 60 } : null;
              item.writeStillMatchesRecordedHash = item.operation === 'delete' ? !currentExists : !!currentSha256 && currentSha256 === item.recordedCurrentSha256;
            } catch (error) { item.auditReadError = String(error?.message || error).slice(0, 200); }
          }
          return report;
        }
        case 'project_symbol_graph': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          return await getProjectSymbolGraph({ path: args.path || '', name: args.name || '', limit: args.limit || 200 });
        }
        case 'javascript_refactor': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          const path = String(args.path || '');
          const action = String(args.action || 'rename-symbol');
          if (action === 'rename-public-api') {
            if (!/\.(?:js|mjs|cjs|jsx|ts|tsx|mts|cts)$/i.test(path)) throw new Error('Public API refactoring supports JavaScript, JSX, TypeScript and TSX source files.');
            const index = await loadProjectIndex();
            if (!index) throw new Error('Build or refresh the project index before renaming a public API.');
            const targetRecord = index.files.find(item => item.path === path);
            if (!targetRecord) throw new Error(`'${path}' is not present in the current project index.`);
            const current = await readWorkspaceText(path, 2 * 1024 * 1024);
            if (current.source !== 'workspace' || !current.handle) throw new Error('Refactoring is restricted to existing workspace files.');
            const oldName = String(args.old_name || ''), newName = String(args.new_name || '');
            const bindings = (index.importGraph?.resolvedBindings || []).filter(item => item.to === path && item.imported === oldName);
            const byImporter = new Map();
            for (const binding of bindings) {
              const record = index.files.find(item => item.path === binding.from);
              const source = (record?.importBindings || []).find(item => item.local === binding.local && item.imported === oldName)?.source;
              if (!source) continue;
              const sources = byImporter.get(binding.from) || new Set(); sources.add(source); byImporter.set(binding.from, sources);
            }
            const consumers = [];
            for (const [consumerPath, sources] of byImporter) {
              const file = await readWorkspaceText(consumerPath, 2 * 1024 * 1024);
              if (file.source !== 'workspace' || !file.handle) throw new Error(`'${consumerPath}' is not an editable workspace file.`);
              consumers.push({ path: consumerPath, text: file.analysisSource || file.text, sources: [...sources] });
            }
            const result = projectIndexRefactorPublicApi(path, current.analysisSource || current.text, consumers, oldName, newName);
            if (args.apply !== true) return { ...result, applied: false, nextStep: 'Review every returned file preview. Apply only after explicit user approval.' };
            const files = result.changes.map(item => ({ path: item.path, content: item.content }));
            const applied = files.length === 1
              ? await executeAgentToolInternal('edit_file', files[0], signal, assistantMessage, taskContext)
              : await executeAgentToolInternal('edit_files', { files }, signal, assistantMessage, taskContext);
            return { ...result, applied: !applied?.cancelled, editResult: applied };
          }
          if (!/\.(?:js|mjs|cjs)$/i.test(path)) throw new Error('Single-file Acorn refactoring supports .js, .mjs and .cjs. Use rename-public-api for statically resolved exported symbols.');
          const current = await readWorkspaceText(path, 2 * 1024 * 1024);
          if (current.source !== 'workspace' || !current.handle) throw new Error('Refactoring is restricted to an existing file in the selected workspace.');
          const result = projectIndexRefactorJavaScript(current.analysisSource || current.text, { action, oldName: String(args.old_name || ''), newName: String(args.new_name || args.function_name || ''), declarationStart: args.declaration_start ?? args.selection_start, selectionEnd: args.selection_end });
          if (!result.changed) return { ...result, path };
          if (args.apply !== true) return { ...result, path, applied: false, nextStep: 'Review the returned content and diff. Call javascript_refactor again with apply=true only after the user approves the change.' };
          const applied = await executeAgentToolInternal('edit_file', { path, content: result.content }, signal, assistantMessage, taskContext);
          return { ...result, path, applied: !applied?.cancelled, editResult: applied };
        }
        case 'node_resolve_modules': {
          if (!agentDirectoryHandle) throw new Error('Select a project workspace first.');
          const path = String(args.path || '').replace(/\\/g, '/');
          const specifiers = Array.isArray(args.specifiers) ? args.specifiers.map(value => String(value)).filter(Boolean).slice(0, 100) : [];
          if (!path || path.startsWith('/') || path.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Provide a safe workspace-relative importer path.');
          if (!specifiers.length) throw new Error('Provide one or more module specifiers to resolve.');
          const script = `import { createRequire } from 'node:module'; import { pathToFileURL } from 'node:url'; import path from 'node:path'; import fs from 'node:fs'; const importer=path.resolve(process.cwd(),process.argv[1]); const root=process.cwd(); if(!importer.startsWith(root+path.sep)||!fs.statSync(importer).isFile()) throw new Error('Importer must be an existing file inside the selected workspace.'); const specs=JSON.parse(process.argv[2]); const requireFrom=createRequire(importer); const results=specs.map(specifier=>{let requireResult=null,requireError=null,importResult=null,importError=null;try{requireResult=requireFrom.resolve(specifier)}catch(error){requireError=String(error.message||error).slice(0,240)}try{importResult=import.meta.resolve(specifier,pathToFileURL(importer).href)}catch(error){importError=String(error.message||error).slice(0,240)}return {specifier,require:{resolved:requireResult,error:requireError},import:{resolved:importResult,error:importError}}}); console.log(JSON.stringify({node:process.version,importer,results}));`;
          const approved = await requireAgentApproval({ title: 'Resolve modules with the installed Node.js runtime?', subtitle: 'Native Node.js · read-only resolution', detail: `Importer: ${path}
Specifiers:
${specifiers.join('\n')}

RunMind will execute a fixed resolver script using Node's createRequire().resolve() and import.meta.resolve(). It will not import or execute the target modules.`, risky: true, alwaysAsk: true }, signal);
          if (!approved) return { cancelled: true, message: 'Node.js module resolution was declined.' };
          const result = await callAgentHost('process.run', { executable: 'node.exe', arguments: ['--input-type=module', '-e', script, path, JSON.stringify(specifiers)], working_directory: '', timeout_seconds: 30, contextId: workspaceContext.id }, signal, 45000);
          if (result?.exitCode !== 0) throw new Error(`Node.js resolver failed: ${result?.stderr || result?.stdout || 'unknown error'}`);
          if (result?.outputTruncated) throw new Error('Node.js resolver output was truncated; reduce the number of specifiers and retry.');
          try { return { ...JSON.parse(result.stdout), verifiedBy: 'Node.js runtime', executionNote: result.note || 'Executed as the current Windows user; approval is not a sandbox.', note: 'Resolution was performed by the installed Node.js runtime. Target modules were not imported or executed.' }; }
          catch (_) { return { ...result, verifiedBy: 'Node.js runtime', parseWarning: 'Node returned output that was not valid JSON.' }; }
        }
        case 'project_validate': {
          if (!agentDirectoryHandle) throw new Error('No task folder selected.');
          const index = await loadProjectIndex();
          if (!index) throw new Error('Build the project index before running project validation.');
          const maximum = Math.max(1, Math.min(50, Number(args.max_manifests) || 30));
          const checks = [], packageScripts = {}, frameworks = index.frameworks || [];
          for (const item of index.manifests.slice(0, maximum)) {
            if (signal?.aborted) throw new DOMException('Project validation cancelled.', 'AbortError');
            try {
              const source = await readWorkspaceText(item.path, 256 * 1024);
              const path = item.path.toLowerCase(), text = source.text;
              if (path.endsWith('.json')) {
                const data = JSON.parse(text);
                if (path === 'package.json' && data.scripts && typeof data.scripts === 'object') {
                  for (const key of Object.keys(data.scripts).slice(0, 30)) packageScripts[key] = String(data.scripts[key]).slice(0, 240);
                }
                checks.push({ path: item.path, status: 'valid', format: 'json' });
              } else if (path.endsWith('.xml') || path.endsWith('.csproj')) {
                const document = new DOMParser().parseFromString(text, 'application/xml');
                const parseError = document.getElementsByTagName('parsererror')[0];
                if (parseError) throw new Error(String(parseError.textContent || 'Malformed XML').replace(/\s+/g, ' ').slice(0, 300));
                const targetFramework = document.getElementsByTagName('TargetFramework')[0]?.textContent?.trim() || document.getElementsByTagName('TargetFrameworks')[0]?.textContent?.trim() || '';
                checks.push({ path: item.path, status: 'valid', format: 'xml', ...(targetFramework ? { targetFramework } : {}) });
              } else if (path.endsWith('.sln')) {
                const valid = /^Microsoft Visual Studio Solution File/m.test(text) && /Project\(/.test(text);
                checks.push({ path: item.path, status: valid ? 'valid' : 'warning', format: 'solution', message: valid ? 'Solution header and project entries found.' : 'Expected Visual Studio solution header or project entries were not found.' });
              } else {
                checks.push({ path: item.path, status: 'inspected', format: path.endsWith('.txt') ? 'text' : 'manifest', note: 'No full parser is available for this manifest format.' });
              }
            } catch (error) { checks.push({ path: item.path, status: 'invalid', error: String(error?.message || error).slice(0, 400) }); }
          }
          const testFiles = index.files.filter(file => ['javascript', 'typescript'].includes(file.language) && /(?:^|\/)(?:test|tests|spec|specs)(?:\/|$)|\.(?:test|spec)\.[^/]+$/i.test(file.path)).map(file => file.path).slice(0, 100);
          const toolchains = index.toolchains || { packageManager: null, packageManagerSource: 'not detected', lockfiles: [], ecosystems: [] };
          const manager = toolchains.packageManager;
          const scriptCommands = manager && ['npm','pnpm','yarn','bun'].includes(manager)
            ? Object.fromEntries(Object.keys(packageScripts).filter(key => ['build','test','lint','check','typecheck','audit'].includes(key)).map(key => [key, manager === 'npm' ? `npm run ${key}` : manager === 'yarn' ? `yarn ${key}` : `${manager} run ${key}`]))
            : {};
          const importGraph = index.importGraph || { localImportEdges: [], filesWithIncomingImports: [], note: 'No local import graph is available; refresh the project index.' };
          return { root: index.rootName, indexedAt: index.updatedAt, manifestsChecked: checks.length, valid: checks.filter(item => item.status === 'valid').length, invalid: checks.filter(item => item.status === 'invalid').length, warnings: checks.filter(item => item.status === 'warning').length, checks, frameworks, toolchains, packageScripts, scriptCommands, importGraph: { localImportEdges: importGraph.localImportEdges.length, mostImportedFiles: importGraph.filesWithIncomingImports, note: importGraph.note }, testFilesFound: testFiles.length, testFiles, executionPerformed: false, note: 'Static manifest checks, lockfile/toolchain detection, heuristic local import links, and test-file discovery only. Script commands are derived from the detected package manager and declared package.json scripts; they are suggestions, not executed. For actual build, lint, test, Playwright, or audit execution, use the native PowerShell tool after selecting a native workspace and obtaining fresh approval.' };
        }
        case 'list_developer_workflows': return { workflows: (await loadDeveloperWorkflows()).map(({id,name,description,builtIn})=>({id,name,description,builtIn})) };
        case 'start_developer_workflow': return await startDeveloperWorkflow(args.id, args.context || '');
        case 'validate_json': {
          const input = await readWorkspaceText(args.path); const value = JSON.parse(input.text);
          const type = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
          return { valid: true, path: args.path, source: input.source, topLevelType: type, keys: type === 'object' ? Object.keys(value).slice(0,100) : undefined, length: Array.isArray(value) || typeof value === 'string' ? value.length : undefined };
        }
        case 'validate_json_schema': {
          const dataSource = await readWorkspaceText(args.data_path, 2 * 1024 * 1024);
          let data; try { data = JSON.parse(dataSource.text); } catch (error) { throw new Error(`Data file '${args.data_path}' is not valid JSON: ${error.message}`); }
          if (!!args.schema_path === (args.schema !== undefined)) throw new Error('Provide exactly one of schema_path or schema.');
          let schema = args.schema;
          if (args.schema_path) { const schemaSource = await readWorkspaceText(args.schema_path, 1024 * 1024); try { schema = JSON.parse(schemaSource.text); } catch (error) { throw new Error(`Schema file '${args.schema_path}' is not valid JSON: ${error.message}`); } }
          if (typeof schema === 'string') { try { schema = JSON.parse(schema); } catch (error) { throw new Error(`Inline schema is not valid JSON: ${error.message}`); } }
          return { dataPath: args.data_path, dataSource: dataSource.source, schemaPath: args.schema_path || null, ...(await validateJsonSchemaData(data, schema, signal)) };
        }
        case 'read_pdf': return await readWorkspacePdf(args, signal);
        case 'inspect_archive': {
          const archive = await parseWorkspaceZip(args, signal);
          return { ...archive, entries: archive.entries.slice(0, 200).map(entry => ({ path: entry.path, directory: entry.directory, size: entry.size, compressedSize: entry.compressedSize, compression: entry.method === 0 ? 'stored' : entry.method === 8 ? 'deflate' : `unsupported-${entry.method}`, encrypted: entry.encrypted, crc32: entry.crc32 })), entriesTruncated: archive.entries.length > 200, note: 'ZIP64, multi-disk ZIPs, and symbolic links are not supported. Extraction verifies each entry CRC-32 before writing.' };
        }
        case 'extract_archive': {
          return await withWorkspaceFileMutationLock(args.destination, async () => {
          if (!agentDirectoryHandle) throw new Error('Select a task folder before extracting an attached ZIP; extraction writes into a new folder inside that workspace.');
          const archive = await parseWorkspaceZip(args, signal);
          if (!archive.entries.length) return { extracted: false, message: 'The archive contains no entries.' };
          for (const entry of archive.entries) { if (entry.encrypted) throw new Error(`Cannot extract encrypted entry '${entry.path}'.`); if (![0,8].includes(entry.method)) throw new Error(`Cannot extract '${entry.path}': compression method ${entry.method} is unsupported.`); }
          const destinationParts = safeRelativePath(args.destination); const destinationName = destinationParts.pop();
          const destinationParent = await getDirectoryAtPath(agentDirectoryHandle, destinationParts.join('/'));
          try { await destinationParent.getDirectoryHandle(destinationName); throw new Error(`Destination folder '${args.destination}' already exists; extraction never overwrites.`); } catch (error) { if (error?.name !== 'NotFoundError') throw error; }
          try { await destinationParent.getFileHandle(destinationName); throw new Error(`A file named '${args.destination}' already exists.`); } catch (error) { if (error?.name !== 'NotFoundError') throw error; }
          const approval = await requireAgentApproval({ title: 'Extract ZIP archive?', subtitle: 'Creates a new folder · no overwrite', detail: `${args.path}
→ ${args.destination}
${archive.entryCount} entries · ${(archive.totalUncompressedBytes / 1024 / 1024).toFixed(2)} MB expanded
Path traversal, symlinks, encrypted files and unsupported compression are rejected.`, risky: true }, signal);
          if (!approval) return { cancelled: true };
          try { await destinationParent.getDirectoryHandle(destinationName); throw new Error(`Destination folder '${args.destination}' was created by another operation; extraction was stopped.`); } catch (error) { if (error?.name !== 'NotFoundError') throw error; }
          try { await destinationParent.getFileHandle(destinationName); throw new Error(`Destination path '${args.destination}' is now occupied by a file.`); } catch (error) { if (error?.name !== 'NotFoundError') throw error; }
          const root = await destinationParent.getDirectoryHandle(destinationName, { create: true }); let filesWritten = 0; let directoriesCreated = 0;
          try {
            const archiveFile = await readTaskFile(args.path, 50 * 1024 * 1024); const archiveBytes = new Uint8Array(await archiveFile.file.arrayBuffer());
            for (const entry of archive.entries) {
              if (signal?.aborted) throw new DOMException('Task cancelled.', 'AbortError');
              let current = root; const parts = entry.path.split('/'); const leaf = entry.directory ? null : parts.pop();
              for (const part of parts) {
                try { current = await current.getDirectoryHandle(part); }
                catch (error) { if (error?.name !== 'NotFoundError') throw error; current = await current.getDirectoryHandle(part, { create: true }); directoriesCreated++; }
              }
              if (entry.directory) continue;
              const content = await decompressZipEntry(archiveBytes, entry, signal); const fileHandle = await current.getFileHandle(leaf, { create: true });
              const writable = await fileHandle.createWritable({ keepExistingData: false, overwrite: true });
              try { await writable.write(new Blob([content])); await writable.close(); } catch (error) { try { await writable.abort(); } catch (_) {} throw error; }
              filesWritten++;
            }
            return { extracted: true, archive: args.path, destination: args.destination, filesWritten, directoriesCreated, expandedBytes: archive.totalUncompressedBytes, crc32Verified: true };
          } catch (error) {
            try { await destinationParent.removeEntry(destinationName, { recursive: true }); } catch (_) {}
            throw new Error(`ZIP extraction failed and the partial destination was removed: ${error?.message || error}`);
          }
          });
        }
        case 'infer_dataset_schema': return await inferCsvSchema(args);
        case 'join_datasets': return await joinCsvDatasets(args, signal);
        case 'transform_json': {
          const { text } = await readWorkspaceText(args.path, 10 * 1024 * 1024);
          const value = JSON.parse(text);
          const transformedValue = transformJsonValue(value, args);
          const transformed = JSON.stringify(transformedValue, null, args.mode === 'pretty' || args.mode === 'sort_keys' ? 2 : args.mode === 'minify' ? 0 : 2);
          if (transformed.length > 10 * 1024 * 1024) throw new Error('Transformed JSON exceeds the 10 MB output limit.');
          if (args.destination) {
            const path = String(args.destination).trim();
            if (!path) throw new Error('Destination path cannot be empty.');
            return await saveGeneratedArtifact(path, new Blob([transformed], { type: 'application/json;charset=utf-8' }), 'json', 'Save transformed JSON?', `${args.path} → ${path}\n${transformed.length.toLocaleString()} characters`, signal);
          }
          return { path: args.path, mode: args.mode, content: transformed.slice(0, 100000), characters: transformed.length, truncated: transformed.length > 100000 };
        }
        case 'validate_dataset': return await validateDataset(args);
        case 'verify_artifact': return await verifyWorkspaceArtifact(args.path, args.format || 'auto', signal, args.delimiter || '', args.expected_sha256 || '');
        case 'analyze_csv': {
          const { text } = await readWorkspaceText(args.path, 10 * 1024 * 1024);
          const delimiter = resolveCsvDelimiter(args.path, args.delimiter, text);
          return summarizeCsv(args.path, text, delimiter);
        }
        case 'generate_statistics': {
          const { text } = await readWorkspaceText(args.path, 10 * 1024 * 1024);
          return summarizeCsv(args.path, text, resolveCsvDelimiter(args.path, args.delimiter, text));
        }
        case 'filter_dataset': {
          const { text } = await readWorkspaceText(args.path, 10 * 1024 * 1024);
          const delimiter = resolveCsvDelimiter(args.path, args.delimiter, text);
          const dataset = csvDataset(args.path, text, delimiter);
          const index = datasetColumnIndex(dataset.headers, args.column);
          const wanted = String(args.value ?? '').toLowerCase();
          const rows = dataset.rows.filter(row => {
            const actual = String(row[index] ?? ''); const lower = actual.toLowerCase();
            switch (args.operator) {
              case 'equals': return lower === wanted;
              case 'not_equals': return lower !== wanted;
              case 'contains': return lower.includes(wanted);
              case 'gt': return Number(actual) > Number(args.value);
              case 'gte': return Number(actual) >= Number(args.value);
              case 'lt': return Number(actual) < Number(args.value);
              case 'lte': return Number(actual) <= Number(args.value);
              case 'empty': return actual.trim() === '';
              case 'not_empty': return actual.trim() !== '';
              default: throw new Error('Unsupported filter operator.');
            }
          });
          const output = csvRowsToText([dataset.headers, ...rows], delimiter);
          const approved = await requireAgentApproval({ title: 'Save filtered dataset?', subtitle: 'Create new CSV · source remains unchanged', detail: `${args.path}
→ ${args.destination}
${rows.length} of ${dataset.rows.length} rows retained`, risky: true }, signal);
          if (!approved) return { cancelled: true };
          const written = await writeWorkspaceFile(args.destination, new Blob([output], { type: 'text/csv;charset=utf-8' }), false);
          return { source: args.path, saved: written.path, inputRows: dataset.rows.length, outputRows: rows.length };
        }
        case 'deduplicate_dataset': {
          const { text } = await readWorkspaceText(args.path, 10 * 1024 * 1024);
          const delimiter = resolveCsvDelimiter(args.path, args.delimiter, text);
          const dataset = csvDataset(args.path, text, delimiter);
          const indexes = Array.isArray(args.columns) && args.columns.length
            ? args.columns.map(column => datasetColumnIndex(dataset.headers, column))
            : dataset.headers.map((_, index) => index);
          const seen = new Set(); const rows = dataset.rows.filter(row => { const key = JSON.stringify(indexes.map(index => row[index] ?? '')); if (seen.has(key)) return false; seen.add(key); return true; });
          const approved = await requireAgentApproval({ title: 'Save deduplicated dataset?', subtitle: 'Create new CSV · source remains unchanged', detail: `${args.path}
→ ${args.destination}
${dataset.rows.length - rows.length} duplicate row(s) removed`, risky: true }, signal);
          if (!approved) return { cancelled: true };
          const written = await writeWorkspaceFile(args.destination, new Blob([csvRowsToText([dataset.headers, ...rows], delimiter)], { type: 'text/csv;charset=utf-8' }), false);
          return { source: args.path, saved: written.path, inputRows: dataset.rows.length, outputRows: rows.length, removed: dataset.rows.length - rows.length };
        }
        case 'merge_csv': {
          if (!Array.isArray(args.paths) || args.paths.length < 2 || args.paths.length > 20) throw new Error('Provide between 2 and 20 CSV paths.');
          let outputDelimiter = args.delimiter ? normalizeCsvDelimiter(args.delimiter) : ''; let headers = null; const allRows = []; let aggregateInputBytes = 0;
          for (const path of args.paths) {
            if (signal?.aborted) throw new DOMException('Task cancelled.', 'AbortError');
            const loaded = await readWorkspaceText(path, 10 * 1024 * 1024);
            aggregateInputBytes += loaded.file.size;
            if (aggregateInputBytes > CSV_AGGREGATE_INPUT_BYTES_LIMIT) throw new Error('Merged CSV inputs exceed the 50 MB aggregate input-size limit.');
            const delimiter = args.delimiter ? outputDelimiter : resolveCsvDelimiter(path, '', loaded.text);
            if (!outputDelimiter) outputDelimiter = delimiter;
            const data = csvDataset(path, loaded.text, delimiter);
            if (!headers) headers = data.headers; else if (JSON.stringify(headers) !== JSON.stringify(data.headers)) throw new Error(`CSV headers do not match in '${path}'.`);
            allRows.push(...data.rows);
            if (allRows.length > 200000) throw new Error('Merged dataset exceeds the 200,000-row safety limit.');
          }
          const content = csvRowsToText([headers, ...allRows], outputDelimiter, { maxBytes: CSV_OUTPUT_BYTES_LIMIT, signal });
          const approved = await requireAgentApproval({ title: 'Merge CSV datasets?', subtitle: 'Create new CSV · source files remain unchanged', detail: `${args.paths.join('\n')}\n→ ${args.destination}\n${allRows.length} data rows · ${new Blob([content]).size.toLocaleString()} output bytes`, risky: true }, signal);
          if (!approved) return { cancelled: true };
          const written = await writeWorkspaceFile(args.destination, new Blob([content], { type: 'text/csv;charset=utf-8' }), false);
          return { saved: written.path, sourceFiles: args.paths.length, inputBytes: aggregateInputBytes, rows: allRows.length, columns: headers.length, outputBytes: written.bytes };
        }
        case 'compare_datasets': {
          const leftText = await readWorkspaceText(args.path_a, 10 * 1024 * 1024); const rightText = await readWorkspaceText(args.path_b, 10 * 1024 * 1024);
          const delimiter = args.delimiter ? normalizeCsvDelimiter(args.delimiter) : resolveCsvDelimiter(args.path_a, '', leftText.text);
          const rightDelimiter = args.delimiter ? delimiter : resolveCsvDelimiter(args.path_b, '', rightText.text);
          const left = csvDataset(args.path_a, leftText.text, delimiter);
          const right = csvDataset(args.path_b, rightText.text, rightDelimiter);
          const leftSet = new Set(left.rows.map(row => JSON.stringify(row))); const rightSet = new Set(right.rows.map(row => JSON.stringify(row)));
          return { headersMatch: JSON.stringify(left.headers) === JSON.stringify(right.headers), leftRows: left.rows.length, rightRows: right.rows.length, onlyInA: [...leftSet].filter(row => !rightSet.has(row)).length, onlyInB: [...rightSet].filter(row => !leftSet.has(row)).length, headerA: left.headers, headerB: right.headers };
        }
        case 'find_duplicates': {
          const scan = await walkWorkspace(agentDirectoryHandle, { maxDepth: args.max_depth ?? 5, maxResults: Math.min(300, args.max_files ?? 300), maxFilesScanned: 5000 }, signal);
          const files = scan.results.filter(item => item.type === 'file').slice(0, 300);
          const bySize = new Map();
          let skippedByReadError = 0;
          for (const item of files) {
            if (signal?.aborted) throw new DOMException('Task cancelled.', 'AbortError');
            try {
              const { handle } = await getFileAtPath(agentDirectoryHandle, item.path); const file = await handle.getFile();
              if (!bySize.has(file.size)) bySize.set(file.size, []);
              bySize.get(file.size).push({ path: item.path, file });
            } catch (error) { if (error?.name === 'AbortError') throw error; skippedByReadError++; }
          }
          const candidateGroups = [...bySize.values()].filter(group => group.length > 1);
          const HASHING_BUDGET_BYTES = 500 * 1024 * 1024;
          let hashingBytes = 0, filesHashed = 0, skippedByBudget = 0, skippedByFileLimit = 0;
          const byHash = new Map();
          for (const group of candidateGroups) {
            for (const candidate of group) {
              if (signal?.aborted) throw new DOMException('Task cancelled.', 'AbortError');
              if (candidate.file.size > 100 * 1024 * 1024) { skippedByFileLimit++; continue; }
              if (hashingBytes + candidate.file.size > HASHING_BUDGET_BYTES) { skippedByBudget++; continue; }
              hashingBytes += candidate.file.size;
              try {
                const hash = await sha256File(candidate.file); filesHashed++;
                if (!byHash.has(hash)) byHash.set(hash, []);
                byHash.get(hash).push({ path: candidate.path, bytes: candidate.file.size });
              } catch (error) { if (error?.name === 'AbortError') throw error; skippedByReadError++; }
            }
          }
          return {
            filesScanned: files.length, workspaceFilesScanned: scan.filesScanned, directoryEntriesScanned: scan.directoryEntriesScanned,
            scanTruncated: scan.truncated, scanStopReason: scan.stopReason || undefined,
            filesHashed, candidateFiles: candidateGroups.reduce((total, group) => total + group.length, 0), hashingBytes,
            hashingBudgetBytes: HASHING_BUDGET_BYTES, skippedByBudget, skippedByFileLimit, skippedByReadError,
            resultsMayBeIncomplete: skippedByBudget > 0 || skippedByFileLimit > 0 || skippedByReadError > 0 || scan.truncated,
            duplicateGroups: [...byHash.entries()].filter(([, group]) => group.length > 1).map(([sha256, matches]) => ({ sha256, files: matches }))
          };
        }
        case 'compare_folders': {
          const a = await walkWorkspace(await getDirectoryAtPath(agentDirectoryHandle, args.folder_a), { maxDepth: args.max_depth ?? 5, maxResults: 500, maxFilesScanned: 5000 }, signal);
          const b = await walkWorkspace(await getDirectoryAtPath(agentDirectoryHandle, args.folder_b), { maxDepth: args.max_depth ?? 5, maxResults: 500, maxFilesScanned: 5000 }, signal);
          const left = new Map(a.results.filter(item => item.type === 'file').map(item => [item.path, item.size])); const right = new Map(b.results.filter(item => item.type === 'file').map(item => [item.path, item.size]));
          const onlyA = [...left.keys()].filter(path => !right.has(path)); const onlyB = [...right.keys()].filter(path => !left.has(path)); const sizeChanged = [...left.keys()].filter(path => right.has(path) && left.get(path) !== right.get(path)).map(path => ({ path, sizeA: left.get(path), sizeB: right.get(path) }));
          return { folderA: args.folder_a, folderB: args.folder_b, onlyInA: onlyA, onlyInB: onlyB, sizeChanged, scanTruncated: a.truncated || b.truncated, scan: { folderA: { filesScanned: a.filesScanned, directoryEntriesScanned: a.directoryEntriesScanned, stopReason: a.stopReason || null }, folderB: { filesScanned: b.filesScanned, directoryEntriesScanned: b.directoryEntriesScanned, stopReason: b.stopReason || null } }, note: 'Files with equal sizes are not guaranteed to have equal contents.' };
        }
        case 'create_markdown_report': {
          const content = reportMarkdown(args);
          if (content.length > 2 * 1024 * 1024) throw new Error('Report content exceeds 2 MB.');
          return await saveGeneratedArtifact(args.path, new Blob([content], { type: 'text/markdown;charset=utf-8' }), 'markdown', 'Create Markdown report?', `${content.length.toLocaleString()} characters`, signal);
        }
        case 'create_html_report': {
          const content = String(args.content || ''); if (content.length > 2 * 1024 * 1024) throw new Error('Report content exceeds 2 MB.');
          const title = String(args.title || 'Research report').slice(0, 200);
          let html = content;
          if (!/<!doctype html|<html[\s>]/i.test(content)) {
            const enriched = `${args.summary ? `> **Summary:** ${String(args.summary).slice(0, 1000)}\n\n` : ''}${content}`;
            const rendered = markdownReportHtml(enriched);
            html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>body{font:16px/1.65 system-ui,sans-serif;max-width:1040px;margin:40px auto;padding:0 26px;color:#202833}h1,h2,h3{line-height:1.25;margin-top:1.6em}pre{overflow:auto;background:#f3f5f8;padding:14px;border-radius:8px}code{font-family:ui-monospace,monospace;background:#f1f2f4;padding:2px 4px;border-radius:4px}pre code{background:none;padding:0}table{border-collapse:collapse;width:100%;display:block;overflow:auto}th,td{border:1px solid #d8dee7;padding:8px;text-align:left}th{background:#f1f4f8}.report-toc{background:#f5f7fa;padding:16px 22px;border-radius:10px}.report-toc ol{padding-left:22px}.report-toc .level-3{margin-left:14px}.report-toc .level-4{margin-left:28px}blockquote{border-left:3px solid #8295ad;margin-left:0;padding-left:16px;color:#536174}img{max-width:100%}a{color:#4056b8}footer{margin-top:48px;padding-top:16px;border-top:1px solid #d8dee7;color:#718096;font-size:12px}@media(prefers-color-scheme:dark){body{background:#202326;color:#e8ebef}pre,code,.report-toc{background:#2b3036}th{background:#303740}td,th{border-color:#4b5562}blockquote{color:#c0cad6}}</style></head><body><h1>${escapeHtml(title)}</h1>${args.include_toc ? rendered.toc : ''}${rendered.html}<footer>Generated by RunMind · ${new Date().toISOString()}</footer></body></html>`;
          }
          return await saveGeneratedArtifact(args.path, new Blob([html], { type: 'text/html;charset=utf-8' }), 'html', 'Create HTML report?', `${html.length.toLocaleString()} characters`, signal);
        }
        case 'create_docx': {
          let path = String(args.path || '').trim(); if (!path) throw new Error('A DOCX destination path is required.'); if (!/\.docx$/i.test(path)) path += '.docx';
          const bytes = window.RunMindArtifactTools.createDocx(args);
          return await saveGeneratedArtifact(path, new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), 'docx', 'Create Word document?', `${bytes.length.toLocaleString()} bytes · Markdown content`, signal);
        }
        case 'create_xlsx': {
          let path = String(args.path || '').trim(); if (!path) throw new Error('An XLSX destination path is required.'); if (!/\.xlsx$/i.test(path)) path += '.xlsx';
          const bytes = window.RunMindArtifactTools.createXlsx(args);
          return await saveGeneratedArtifact(path, new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'xlsx', 'Create Excel workbook?', `${args.sheets.length} worksheet(s) · ${bytes.length.toLocaleString()} bytes`, signal);
        }
        case 'create_pdf': {
          let path = String(args.path || '').trim(); if (!path) throw new Error('A PDF destination path is required.'); if (!/\.pdf$/i.test(path)) path += '.pdf';
          const result = window.RunMindArtifactTools.createPdf(args);
          const saved = await saveGeneratedArtifact(path, new Blob([result.bytes], { type: 'application/pdf' }), 'pdf', 'Create PDF document?', `${result.pages} page(s) · ${result.bytes.length.toLocaleString()} bytes`, signal);
          return { ...saved, pages: result.pages, unsupportedCharactersReplaced: result.replacements, ...(result.replacements ? { warning: `${result.replacements} unsupported character(s) were replaced because the lightweight PDF writer uses built-in fonts.` } : {}) };
        }
        case 'generate_qr_code': {
          let path = String(args.path || '').trim(); if (!path) throw new Error('A QR destination path is required.'); if (!/\.svg$/i.test(path)) path += '.svg';
          const result = window.RunMindArtifactTools.createQrSvg(args);
          const saved = await saveGeneratedArtifact(path, new Blob([result.svg], { type: 'image/svg+xml;charset=utf-8' }), 'svg', 'Create QR code?', `${result.bytes} payload bytes · QR version ${result.version}`, signal);
          return { ...saved, qrVersion: result.version, modules: result.modules, payloadBytes: result.bytes, errorCorrection: result.errorCorrection };
        }
        case 'create_image_gallery': {
          let path = String(args.path || '').trim(); if (!path) throw new Error('A gallery destination path is required.'); if (!/\.html?$/i.test(path)) path += '.html';
          const html = await buildImageGalleryHtml(args, path);
          return await saveGeneratedArtifact(path, new Blob([html], { type: 'text/html;charset=utf-8' }), 'html', 'Create image gallery?', `${args.images.length} image(s) · ${html.length.toLocaleString()} characters`, signal);
        }
        case 'create_chart': {
          let path = String(args.path || '').trim(); if (!path) throw new Error('An SVG destination path is required.'); if (!/\.svg$/i.test(path)) path += '.svg';
          const svg = buildChartSvg(args);
          return await saveGeneratedArtifact(path, new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), 'svg', 'Create chart?', `${svg.length.toLocaleString()} SVG characters`, signal);
        }
        case 'create_diagram': {
          let base = String(args.path || '').trim(); if (!base) throw new Error('A diagram destination path is required.');
          base = base.replace(/\.(?:svg|mmd)$/i, '');
          const format = ['svg','mermaid','both'].includes(String(args.format || 'both').toLowerCase()) ? String(args.format || 'both').toLowerCase() : 'both';
          const paths = format === 'svg' ? [`${base}.svg`] : format === 'mermaid' ? [`${base}.mmd`] : [`${base}.svg`, `${base}.mmd`];
          const svg = format === 'mermaid' ? '' : buildDiagramSvg(args);
          const mermaid = format === 'svg' ? '' : window.RunMindArtifactTools.buildMermaid(args);
          for (const path of paths) await assertNewWorkspacePath(path);
          const approved = await requireAgentApproval({ title: 'Create editable diagram?', subtitle: `New ${format === 'both' ? 'SVG and Mermaid' : format.toUpperCase()} file(s) · existing files will not be overwritten`, detail: paths.join('\n') + `\n${args.nodes.length} nodes · ${args.edges.length} connections`, risky: true }, signal);
          if (!approved) return { cancelled: true };
          const created = [];
          try {
            if (svg) { const written = await writeWorkspaceFile(paths[0], new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), false); created.push({ path: written.path, format: 'svg', verified: (await verifyWorkspaceArtifact(written.path, 'svg', signal)).valid }); }
            if (mermaid) { const path = paths[paths.length - 1]; const written = await writeWorkspaceFile(path, new Blob([mermaid], { type: 'text/plain;charset=utf-8' }), false); const verification = await verifyWorkspaceArtifact(written.path, 'mermaid', signal); created.push({ path: written.path, format: 'mermaid', editable: true, verified: verification.valid }); }
          } catch (error) {
            throw new Error(`Diagram creation partially completed (${created.map(item => item.path).join(', ')}). ${error?.message || error}`);
          }
          return { created, format, message: 'Mermaid source is editable; SVG is the rendered preview.' };
        }
        case 'image_metadata': return await transformWorkspaceImage(args, 'metadata', signal);
        case 'read_image': return await readWorkspaceImageForModel(args);
        case 'resize_image': return await transformWorkspaceImage(args, 'resize', signal);
        case 'convert_image': return await transformWorkspaceImage(args, 'convert', signal);
        case 'crop_image': return await transformWorkspaceImage(args, 'crop', signal);
        case 'generate_thumbnail': return await transformWorkspaceImage({ ...args, output_type: 'image/webp', max_width: 256, max_height: 256 }, 'thumbnail', signal);
        case 'download_webpage': {
          if (!agentDirectoryHandle) throw new Error('No folder is selected. Call request_folder_access first and wait for the user to choose one.');
          let target;
          try { target = new URL(String(args.url || '').trim()); } catch (_) { throw new Error('Provide a valid absolute URL.'); }
          if (!['http:', 'https:'].includes(target.protocol)) throw new Error('Only HTTP and HTTPS URLs can be downloaded.');
          const download = await makeWebpageDownload(target, signal, args.filename, name === 'download_webpage');
          const approved = await requireAgentApproval({ title: 'Save downloaded page?', subtitle: `File write · ${agentDirectoryHandle.name || 'selected folder'} · existing files will not be overwritten`, detail: `File: ${download.filename}\nSource: ${target.href}\nType: ${download.source}\nSize: ${download.bytes.toLocaleString()} bytes`, risky: true }, signal);
          if (!approved) return { cancelled: true, message: 'The page was fetched but was not saved because permission was declined.' };
          const written = await writeWorkspaceFile(download.filename, download.blob, false);
          return { saved: true, path: written.path, folder: agentDirectoryHandle.name || 'selected folder', bytes: written.bytes, source: target.href, format: download.source, message: `Downloaded page saved successfully as ${download.filename}.` };
        }
        default: throw new Error(`Tool '${name}' is not permitted.`);
      }
    }
    function jsonCanonical(value) {
      if (Array.isArray(value)) return `[${value.map(jsonCanonical).join(',')}]`;
      if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${jsonCanonical(value[key])}`).join(',')}}`;
      return JSON.stringify(value);
    }
    function jsonPointerTarget(root, reference) {
      if (typeof reference !== 'string' || !reference.startsWith('#/')) throw new Error(`Only local JSON Schema references are supported ('${reference}').`);
      let current = root;
      for (const part of reference.slice(2).split('/').map(value => value.replace(/~1/g, '/').replace(/~0/g, '~'))) {
        if (!current || typeof current !== 'object' || !Object.prototype.hasOwnProperty.call(current, part)) throw new Error(`JSON Schema reference '${reference}' could not be resolved.`);
        current = current[part];
      }
      return current;
    }
    async function validateJsonSchemaData(data, schema, signal) {
      if (typeof schema === 'boolean') return { valid: schema, errorCount: schema ? 0 : 1, errors: schema ? [] : [{ path: '$', keyword: 'falseSchema', message: 'The root false schema rejects every value.' }], truncated: false, schemaDialect: 'boolean schema', checks: 1, patternChecks: 0, warnings: [] };
      if (!schema || typeof schema !== 'object' || Array.isArray(schema)) throw new Error('The JSON Schema must be an object or boolean schema.');
      const errors = [];
      const warnings = new Set();
      const patternCache = new Map();
      let evaluations = 0;
      let patternChecks = 0;
      const maxErrors = 100;
      const maxEvaluations = 12000;
      const actualType = value => value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value;
      const add = (bucket, path, keyword, message, details = {}) => {
        if (bucket.length < maxErrors) bucket.push({ path, keyword, message, ...details });
      };
      const schemaPatternMatches = async (pattern, value) => {
        const key = `${pattern}\u0000${value}`;
        if (patternCache.has(key)) return patternCache.get(key);
        if (++patternChecks > 200) throw new Error('Schema contains too many regular-expression checks (limit: 200).');
        const result = await regexTestInWorker({ pattern: String(pattern), text: String(value), flags: '' }, signal);
        const matches = result.matchCount > 0;
        patternCache.set(key, matches);
        return matches;
      };
      const checkFormat = (format, value) => {
        const text = String(value);
        try {
          switch (format) {
            case 'date-time': return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(text) && Number.isFinite(Date.parse(text));
            case 'date': return /^\d{4}-\d{2}-\d{2}$/.test(text) && Number.isFinite(Date.parse(`${text}T00:00:00Z`));
            case 'time': return /^\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/.test(text);
            case 'email': return text.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text);
            case 'uri': case 'url': { const parsed = new URL(text); return !!parsed.protocol; }
            case 'uuid': return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(text);
            case 'ipv4': { const parts = text.split('.'); return parts.length === 4 && parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255); }
            case 'hostname': return text.length <= 253 && text.split('.').every(label => label.length > 0 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label));
            default: return null;
          }
        } catch (_) { return false; }
      };
      const validate = async (value, currentSchema, path, depth, bucket) => {
        if (signal?.aborted) throw new DOMException('Task cancelled.', 'AbortError');
        if (depth > 48) throw new Error(`JSON Schema evaluation exceeded the maximum depth at ${path}.`);
        if (++evaluations > maxEvaluations) throw new Error('JSON Schema evaluation limit reached (12,000 checks).');
        if (currentSchema === true) return;
        if (currentSchema === false) { add(bucket, path, 'falseSchema', 'This value is rejected by a false schema.'); return; }
        if (!currentSchema || typeof currentSchema !== 'object' || Array.isArray(currentSchema)) throw new Error(`Invalid JSON Schema at ${path}: expected an object or boolean schema.`);
        if (typeof currentSchema.$ref === 'string') await validate(value, jsonPointerTarget(schema, currentSchema.$ref), path, depth + 1, bucket);
        if (currentSchema.type !== undefined) {
          const types = Array.isArray(currentSchema.type) ? currentSchema.type : [currentSchema.type];
          const type = actualType(value);
          const matches = types.some(expected => expected === type || (expected === 'number' && type === 'integer'));
          if (!matches) { add(bucket, path, 'type', `Expected ${types.join(' or ')} but received ${type}.`, { expected: types, actual: type }); return; }
        }
        if (Object.prototype.hasOwnProperty.call(currentSchema, 'const') && jsonCanonical(value) !== jsonCanonical(currentSchema.const)) add(bucket, path, 'const', 'Value does not equal the required constant.', { expected: currentSchema.const });
        if (Array.isArray(currentSchema.enum) && !currentSchema.enum.some(item => jsonCanonical(value) === jsonCanonical(item))) add(bucket, path, 'enum', 'Value is not one of the allowed enum values.', { allowed: currentSchema.enum.slice(0, 30) });
        if (typeof value === 'number' && Number.isFinite(value)) {
          if (Number.isFinite(currentSchema.minimum) && value < currentSchema.minimum) add(bucket, path, 'minimum', `Value must be at least ${currentSchema.minimum}.`, { limit: currentSchema.minimum, actual: value });
          if (Number.isFinite(currentSchema.maximum) && value > currentSchema.maximum) add(bucket, path, 'maximum', `Value must be at most ${currentSchema.maximum}.`, { limit: currentSchema.maximum, actual: value });
          if (Number.isFinite(currentSchema.exclusiveMinimum) && value <= currentSchema.exclusiveMinimum) add(bucket, path, 'exclusiveMinimum', `Value must be greater than ${currentSchema.exclusiveMinimum}.`, { limit: currentSchema.exclusiveMinimum, actual: value });
          if (Number.isFinite(currentSchema.exclusiveMaximum) && value >= currentSchema.exclusiveMaximum) add(bucket, path, 'exclusiveMaximum', `Value must be less than ${currentSchema.exclusiveMaximum}.`, { limit: currentSchema.exclusiveMaximum, actual: value });
          if (Number.isFinite(currentSchema.multipleOf) && currentSchema.multipleOf > 0 && Math.abs(value / currentSchema.multipleOf - Math.round(value / currentSchema.multipleOf)) > 1e-10) add(bucket, path, 'multipleOf', `Value must be a multiple of ${currentSchema.multipleOf}.`);
        }
        if (typeof value === 'string') {
          const length = Array.from(value).length;
          if (Number.isInteger(currentSchema.minLength) && length < currentSchema.minLength) add(bucket, path, 'minLength', `String must contain at least ${currentSchema.minLength} characters.`, { actual: length });
          if (Number.isInteger(currentSchema.maxLength) && length > currentSchema.maxLength) add(bucket, path, 'maxLength', `String must contain at most ${currentSchema.maxLength} characters.`, { actual: length });
          if (typeof currentSchema.pattern === 'string' && !(await schemaPatternMatches(currentSchema.pattern, value))) add(bucket, path, 'pattern', `String does not match pattern '${currentSchema.pattern}'.`);
          if (typeof currentSchema.format === 'string') {
            const valid = checkFormat(currentSchema.format, value);
            if (valid === false) add(bucket, path, 'format', `String is not a valid ${currentSchema.format}.`);
            else if (valid === null) warnings.add(`Format '${currentSchema.format}' is treated as an annotation and is not asserted.`);
          }
        }
        if (Array.isArray(value)) {
          if (Number.isInteger(currentSchema.minItems) && value.length < currentSchema.minItems) add(bucket, path, 'minItems', `Array must contain at least ${currentSchema.minItems} items.`, { actual: value.length });
          if (Number.isInteger(currentSchema.maxItems) && value.length > currentSchema.maxItems) add(bucket, path, 'maxItems', `Array must contain at most ${currentSchema.maxItems} items.`, { actual: value.length });
          if (currentSchema.uniqueItems === true) {
            const seen = new Set();
            for (let index = 0; index < value.length; index++) { const key = jsonCanonical(value[index]); if (seen.has(key)) { add(bucket, `${path}[${index}]`, 'uniqueItems', 'Array item duplicates an earlier item.'); break; } seen.add(key); }
          }
          if (Array.isArray(currentSchema.prefixItems)) for (let index = 0; index < Math.min(value.length, currentSchema.prefixItems.length); index++) await validate(value[index], currentSchema.prefixItems[index], `${path}[${index}]`, depth + 1, bucket);
          if (currentSchema.items !== undefined) {
            const start = Array.isArray(currentSchema.prefixItems) ? currentSchema.prefixItems.length : 0;
            for (let index = start; index < value.length; index++) await validate(value[index], currentSchema.items, `${path}[${index}]`, depth + 1, bucket);
          }
          if (currentSchema.contains !== undefined) {
            let matches = 0;
            for (let index = 0; index < value.length; index++) { const local = []; await validate(value[index], currentSchema.contains, `${path}[${index}]`, depth + 1, local); if (!local.length) matches++; }
            const min = Number.isInteger(currentSchema.minContains) ? currentSchema.minContains : 1;
            if (matches < min) add(bucket, path, 'contains', `Array has ${matches} matching items; at least ${min} required.`, { matches, minimum: min });
            if (Number.isInteger(currentSchema.maxContains) && matches > currentSchema.maxContains) add(bucket, path, 'maxContains', `Array has ${matches} matching items; at most ${currentSchema.maxContains} allowed.`, { matches, maximum: currentSchema.maxContains });
          }
        }
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          const keys = Object.keys(value);
          if (Number.isInteger(currentSchema.minProperties) && keys.length < currentSchema.minProperties) add(bucket, path, 'minProperties', `Object must contain at least ${currentSchema.minProperties} properties.`);
          if (Number.isInteger(currentSchema.maxProperties) && keys.length > currentSchema.maxProperties) add(bucket, path, 'maxProperties', `Object must contain at most ${currentSchema.maxProperties} properties.`);
          for (const required of Array.isArray(currentSchema.required) ? currentSchema.required : []) if (!Object.prototype.hasOwnProperty.call(value, required)) add(bucket, path, 'required', `Required property '${required}' is missing.`, { property: required });
          const properties = currentSchema.properties && typeof currentSchema.properties === 'object' ? currentSchema.properties : {};
          const patterns = currentSchema.patternProperties && typeof currentSchema.patternProperties === 'object' ? Object.entries(currentSchema.patternProperties) : [];
          for (const [key, item] of Object.entries(value)) {
            let matched = false;
            if (Object.prototype.hasOwnProperty.call(properties, key)) { matched = true; await validate(item, properties[key], `${path}.${key}`, depth + 1, bucket); }
            for (const [pattern, childSchema] of patterns) if (await schemaPatternMatches(pattern, key)) { matched = true; await validate(item, childSchema, `${path}.${key}`, depth + 1, bucket); }
            if (!matched && currentSchema.additionalProperties !== undefined) await validate(item, currentSchema.additionalProperties, `${path}.${key}`, depth + 1, bucket);
          }
          if (currentSchema.propertyNames !== undefined) for (const key of keys) await validate(key, currentSchema.propertyNames, `${path}.[property:${key}]`, depth + 1, bucket);
          if (currentSchema.dependentRequired && typeof currentSchema.dependentRequired === 'object') for (const [key, required] of Object.entries(currentSchema.dependentRequired)) if (Object.prototype.hasOwnProperty.call(value, key) && Array.isArray(required)) for (const dependency of required) if (!Object.prototype.hasOwnProperty.call(value, dependency)) add(bucket, path, 'dependentRequired', `Property '${key}' requires property '${dependency}'.`);
          if (currentSchema.dependentSchemas && typeof currentSchema.dependentSchemas === 'object') for (const [key, childSchema] of Object.entries(currentSchema.dependentSchemas)) if (Object.prototype.hasOwnProperty.call(value, key)) await validate(value, childSchema, path, depth + 1, bucket);
          if (currentSchema.dependencies && typeof currentSchema.dependencies === 'object') for (const [key, dependency] of Object.entries(currentSchema.dependencies)) if (Object.prototype.hasOwnProperty.call(value, key)) { if (Array.isArray(dependency)) { for (const required of dependency) if (!Object.prototype.hasOwnProperty.call(value, required)) add(bucket, path, 'dependencies', `Property '${key}' requires property '${required}'.`); } else if (dependency && typeof dependency === 'object') await validate(value, dependency, path, depth + 1, bucket); }
        }
        if (Array.isArray(currentSchema.allOf)) for (const child of currentSchema.allOf) await validate(value, child, path, depth + 1, bucket);
        if (Array.isArray(currentSchema.anyOf)) {
          let passed = 0; for (const child of currentSchema.anyOf) { const local = []; await validate(value, child, path, depth + 1, local); if (!local.length) passed++; }
          if (!passed) add(bucket, path, 'anyOf', 'Value does not satisfy any anyOf branch.', { branches: currentSchema.anyOf.length });
        }
        if (Array.isArray(currentSchema.oneOf)) {
          let passed = 0; for (const child of currentSchema.oneOf) { const local = []; await validate(value, child, path, depth + 1, local); if (!local.length) passed++; }
          if (passed !== 1) add(bucket, path, 'oneOf', `Value must satisfy exactly one oneOf branch; matched ${passed}.`, { matched: passed });
        }
        if (currentSchema.not !== undefined) { const local = []; await validate(value, currentSchema.not, path, depth + 1, local); if (!local.length) add(bucket, path, 'not', 'Value matches a schema that must not match.'); }
        if (currentSchema.if !== undefined) { const local = []; await validate(value, currentSchema.if, path, depth + 1, local); const branch = local.length ? currentSchema.else : currentSchema.then; if (branch !== undefined) await validate(value, branch, path, depth + 1, bucket); }
        for (const keyword of ['unevaluatedItems','unevaluatedProperties','$dynamicRef','$recursiveRef','contentSchema','contentEncoding','contentMediaType']) if (Object.prototype.hasOwnProperty.call(currentSchema, keyword)) warnings.add(`Keyword '${keyword}' is not enforced by RunMind's bounded validator.`);
      };
      await validate(data, schema, '$', 0, errors);
      return { valid: errors.length === 0, errorCount: errors.length, errors, truncated: errors.length >= maxErrors, schemaDialect: schema.$schema || 'unspecified', checks: evaluations, patternChecks, warnings: [...warnings] };
    }
