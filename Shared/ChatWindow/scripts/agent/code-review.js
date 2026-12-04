(function (root) {
  'use strict';

  const VERSION = 2;
  const MAX_FINDINGS = 50;
  const MAX_EVIDENCE = 12;
  const MAX_REVIEWS = 20;
  const SEVERITY_ORDER = Object.freeze({ critical: 0, high: 1, medium: 2, low: 3, info: 4 });

  function safeText(value, maximum = 2400) {
    return String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').slice(0, maximum);
  }

  function normalizePath(value) {
    const path = String(value || '').replace(/\\/g, '/').replace(/^\.\//, '').trim();
    if (!path || path.startsWith('/') || /^[a-z]:/i.test(path) || path.split('/').some(part => part === '..')) return '';
    return path.split('/').filter(part => part && part !== '.').join('/');
  }

  function normalizeEvidence(value) {
    const path = normalizePath(value?.path);
    if (!path) return null;
    const start = Number(value?.line_start ?? value?.lineStart);
    const end = Number(value?.line_end ?? value?.lineEnd);
    return {
      path,
      lineStart: Number.isInteger(start) && start > 0 ? start : null,
      lineEnd: Number.isInteger(end) && end > 0 ? Math.max(start || end, end) : null,
      quote: safeText(value?.quote, 1000)
    };
  }

  function normalizeFinding(value, index = 0) {
    const severity = String(value?.severity || 'medium').toLowerCase();
    const evidence = (Array.isArray(value?.evidence) ? value.evidence : []).slice(0, MAX_EVIDENCE).map(normalizeEvidence).filter(Boolean);
    const primaryPath = normalizePath(value?.path) || evidence[0]?.path || '';
    const start = Number(value?.line_start ?? value?.lineStart);
    const end = Number(value?.line_end ?? value?.lineEnd);
    return {
      id: safeText(value?.id || `finding-${index + 1}`, 100),
      severity: Object.prototype.hasOwnProperty.call(SEVERITY_ORDER, severity) ? severity : 'medium',
      category: safeText(value?.category || 'correctness', 80).toLowerCase(),
      title: safeText(value?.title || 'Untitled finding', 240),
      claim: safeText(value?.claim || value?.description || '', 1200),
      impact: safeText(value?.impact || '', 1000),
      recommendation: safeText(value?.recommendation || '', 1200),
      path: primaryPath,
      lineStart: Number.isInteger(start) && start > 0 ? start : evidence[0]?.lineStart || null,
      lineEnd: Number.isInteger(end) && end > 0 ? Math.max(start || end, end) : evidence[0]?.lineEnd || null,
      ruleId: safeText(value?.rule_id || value?.ruleId || '', 100),
      confidence: ['high', 'medium', 'low'].includes(String(value?.confidence || '').toLowerCase()) ? String(value.confidence).toLowerCase() : 'medium',
      evidence,
      duplicateCount: 1,
      verification: {
        claimStatus: 'unverified',
        ruleStatus: 'unverified',
        evidenceStatus: 'not-assessed',
        note: 'Awaiting independent evidence assessment.'
      }
    };
  }

  function findingKey(item) {
    return [String(item.path || '').toLowerCase(), item.lineStart || '', item.lineEnd || '', String(item.title || '').toLowerCase().replace(/\W+/g, ' ').trim()].join('|');
  }

  function deduplicateFindings(items) {
    const rows = new Map();
    for (const item of items) {
      const key = findingKey(item);
      const existing = rows.get(key);
      if (!existing) { rows.set(key, { ...item, evidence: [...item.evidence] }); continue; }
      existing.duplicateCount++;
      if (SEVERITY_ORDER[item.severity] < SEVERITY_ORDER[existing.severity]) existing.severity = item.severity;
      if (item.impact && !existing.impact.includes(item.impact)) existing.impact = safeText(`${existing.impact}\n${item.impact}`, 1600);
      if (item.recommendation && !existing.recommendation.includes(item.recommendation)) existing.recommendation = safeText(`${existing.recommendation}\n${item.recommendation}`, 1800);
      for (const evidence of item.evidence) {
        const evidenceKey = `${evidence.path}|${evidence.lineStart}|${evidence.lineEnd}|${evidence.quote}`;
        if (!existing.evidence.some(row => `${row.path}|${row.lineStart}|${row.lineEnd}|${row.quote}` === evidenceKey) && existing.evidence.length < MAX_EVIDENCE) existing.evidence.push(evidence);
      }
      const confidenceRank = { low: 0, medium: 1, high: 2 };
      if (confidenceRank[item.confidence] > confidenceRank[existing.confidence]) existing.confidence = item.confidence;
    }
    return [...rows.values()].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]
      || String(a.path).localeCompare(String(b.path)) || (a.lineStart || 0) - (b.lineStart || 0) || a.title.localeCompare(b.title));
  }


  async function sha256Json(value) {
    if (!globalThis.crypto?.subtle) throw new Error('SHA-256 is unavailable in this runtime; review snapshot resumability cannot be established.');
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map(item => item.toString(16).padStart(2, '0')).join('');
  }

  async function hashSnapshot({ gitSnapshot, index, changedFileHashes = null, changedPaths = [], remoteSource = null } = {}) {
    const remote = globalThis.RunMindReviewIntegrations?.normalizeRemoteSource(remoteSource);
    if (remote) {
      const headSha = safeText(remoteSource?.headSha || '', 100);
      if (!headSha) return { complete: false, status: 'unavailable', reason: 'remote-head-sha-missing', fingerprint: null };
      const indexRevision = { version: Number(index?.version) || null, updatedAt: safeText(index?.updatedAt || '', 40) };
      const fingerprint = await sha256Json({ sourceType: 'remote', provider: remote.provider, host: remote.host, repository: remote.repository, number: remote.number, headSha, indexRevision });
      return { complete: true, status: 'complete', algorithm: 'SHA-256', fingerprint, sourceType: 'remote', headSha, indexRevision };
    }
    const files = Array.isArray(gitSnapshot?.changedFiles) ? gitSnapshot.changedFiles : [];
    const paths = [...new Set([...(Array.isArray(changedPaths) ? changedPaths : []), ...files.map(item => item?.path)].map(normalizePath).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const hashRows = Array.isArray(changedFileHashes?.files) ? changedFileHashes.files : [];
    const hashByPath = new Map(hashRows.map(item => [normalizePath(item.path), item]));
    const missing = paths.filter(path => hashByPath.get(path)?.complete !== true || !/^[a-f0-9]{64}$/i.test(hashByPath.get(path)?.sha256 || ''));
    const complete = changedFileHashes?.complete === true && missing.length === 0 && paths.length <= 12;
    const payload = {
      sourceType: 'local', branch: safeText(gitSnapshot?.branch || '', 160),
      stagedDiff: safeText(gitSnapshot?.stagedDiff || gitSnapshot?.diffs?.staged || '', 200000),
      unstagedDiff: safeText(gitSnapshot?.unstagedDiff || gitSnapshot?.diffs?.unstaged || '', 200000),
      changedPaths: paths,
      statuses: files.map(item => ({ path: normalizePath(item?.path), originalPath: normalizePath(item?.originalPath), indexStatus: safeText(item?.indexStatus || '', 8), worktreeStatus: safeText(item?.worktreeStatus || '', 8), staged: item?.staged === true, unstaged: item?.unstaged === true, untracked: item?.untracked === true, conflicted: item?.conflicted === true })).sort((a, b) => String(a.path).localeCompare(String(b.path))),
      fileHashes: paths.map(path => ({ path, sha256: hashByPath.get(path)?.sha256 || null, status: hashByPath.get(path)?.hashStatus || 'missing' })),
      index: { version: Number(index?.version) || null, updatedAt: safeText(index?.updatedAt || '', 40) }
    };
    const fingerprint = await sha256Json(payload);
    return { complete, status: complete ? 'complete' : 'partial', algorithm: 'SHA-256', fingerprint, missingPaths: missing.slice(0, 20), requestedFiles: paths.length, hashedFiles: hashRows.filter(item => item.complete === true).length, reason: paths.length > 12 ? 'changed-file-hash-limit' : complete ? null : 'incomplete-file-hash' };
  }

  function evidenceStatus(result) {
    const audit = result?.evidenceAssessment;
    if (!audit) return 'not-assessed';
    if (audit.truncated || (Number(audit.omitted) || 0) > 0) return 'partial';
    const refs = Array.isArray(audit.results) ? audit.results : [];
    if (!refs.length) return 'missing';
    if (refs.every(item => item.pathVerified && item.rangeVerified !== false && item.quoteVerified !== false)) return 'matched';
    if (refs.some(item => item.pathVerified)) return 'partial';
    return 'mismatch';
  }

  function buildReviewRecord({ session, summary = '', assessment = 'concerns', findings = [], verification = null, recommendations = [], omittedFindings = 0 } = {}) {
    const normalized = deduplicateFindings((Array.isArray(findings) ? findings : []).slice(0, MAX_FINDINGS).map(normalizeFinding));
    const verifiedRows = Array.isArray(verification?.results) ? verification.results : [];
    normalized.forEach((finding, index) => {
      const verified = verifiedRows[index] || null;
      const remoteSource = session?.sourceType === 'remote';
      const ruleStatus = remoteSource ? 'unverified' : (verified?.ruleAssessment?.status || 'unverified');
      finding.verification = {
        claimStatus: 'unverified',
        ruleStatus,
        ruleId: remoteSource ? finding.ruleId || null : (verified?.ruleAssessment?.ruleId || finding.ruleId || null),
        evidenceStatus: remoteSource ? 'not-assessed' : evidenceStatus(verified),
        evidenceAssessment: remoteSource ? null : (verified?.evidenceAssessment || null),
        note: remoteSource ? 'Remote source content is not independently available to the local workspace verifier. The finding remains unverified; remote diff evidence was not checked against the local checkout.' : (verified?.note || 'Evidence integrity is not proof of the natural-language finding.')
      };
    });
    const severityCounts = Object.fromEntries(Object.keys(SEVERITY_ORDER).map(key => [key, normalized.filter(item => item.severity === key).length]));
    const verificationCounts = {
      claimsVerified: 0,
      claimsUnverified: normalized.length,
      evidenceMatched: normalized.filter(item => item.verification.evidenceStatus === 'matched').length,
      evidencePartial: normalized.filter(item => item.verification.evidenceStatus === 'partial').length,
      evidenceMismatch: normalized.filter(item => item.verification.evidenceStatus === 'mismatch').length,
      supportedRulesVerified: normalized.filter(item => item.verification.ruleStatus === 'verified').length,
      supportedRulesRejected: normalized.filter(item => item.verification.ruleStatus === 'rejected').length
    };
    return {
      schemaVersion: VERSION,
      id: safeText(session?.reviewId || '', 100),
      createdAt: safeText(session?.createdAt || new Date().toISOString(), 40),
      workspace: safeText(session?.workspace || 'workspace', 180),
      branch: safeText(session?.branch || session?.remoteSource?.headRef || 'unknown', 160),
      sourceType: session?.sourceType === 'remote' ? 'remote' : 'local',
      remoteSource: session?.sourceType === 'remote' && globalThis.RunMindReviewIntegrations
        ? globalThis.RunMindReviewIntegrations.normalizeRemoteSource(session.remoteSource) : null,
      snapshotFingerprint: safeText(session?.snapshotFingerprint?.fingerprint || '', 80),
      snapshotHashStatus: safeText(session?.snapshotFingerprint?.status || 'unavailable', 40),
      lifecycle: {
        attempts: Math.max(1, Number(session?.attempts) || 1),
        completedAt: new Date().toISOString(),
        stages: (Array.isArray(session?.progressEvents) ? session.progressEvents : []).slice(-30).map(item => ({ stage: safeText(item.stage, 40), progress: Math.max(0, Math.min(100, Number(item.progress) || 0)), message: safeText(item.message, 300), at: safeText(item.at, 40) }))
      },
      publication: session?.publication && typeof session.publication === 'object' ? session.publication : null,
      indexUpdatedAt: safeText(session?.indexUpdatedAt || '', 40),
      indexVersion: Number(session?.indexVersion) || null,
      indexPartial: session?.indexPartial === true,
      gitSnapshotTruncated: session?.gitSnapshotTruncated === true,
      diffTruncated: session?.diffTruncated === true,
      changedFiles: (Array.isArray(session?.changedFiles) ? session.changedFiles : []).slice(0, 300).map(item => ({
        path: normalizePath(item?.path), originalPath: normalizePath(item?.originalPath) || null,
        staged: item?.staged === true, unstaged: item?.unstaged === true, untracked: item?.untracked === true,
        conflicted: item?.conflicted === true, status: safeText(item?.status || '', 40)
      })).filter(item => item.path),
      diffSummary: session?.diffSummary && typeof session.diffSummary === 'object' ? {
        files: Number(session.diffSummary.files) || 0, addedLines: Number(session.diffSummary.addedLines) || 0,
        removedLines: Number(session.diffSummary.removedLines) || 0, binaryFiles: (Array.isArray(session.diffSummary.binaryFiles) ? session.diffSummary.binaryFiles : []).slice(0, 50)
      } : { files: 0, addedLines: 0, removedLines: 0, binaryFiles: [] },
      summary: safeText(summary, 3000),
      assessment: ['safe', 'concerns', 'blocked', 'incomplete'].includes(assessment) ? assessment : 'concerns',
      findings: normalized,
      severityCounts,
      verificationCounts,
      testRecommendations: (Array.isArray(session?.testRecommendations) ? session.testRecommendations : []).slice(0, 30),
      recommendations: (Array.isArray(recommendations) ? recommendations : []).slice(0, 20).map(item => safeText(item, 500)).filter(Boolean),
      verification: {
        version: Number(verification?.verificationVersion) || null,
        total: normalized.length,
        omitted: Math.max(0, Number(verification?.omittedFindings) || 0) + Math.max(0, Number(omittedFindings) || 0),
        truncated: verification?.truncated === true || Number(omittedFindings) > 0,
        policy: 'Natural-language review claims remain unverified. Only supported deterministic rule IDs may receive a separate rule assessment; path, line and quote matches establish evidence integrity only.'
      },
      limitations: [
        ...(session?.sourceType === 'remote' ? [
          'This review uses the fetched remote pull/merge request patch as the authoritative change set; the selected local checkout may not match the remote head SHA.',
          'Remote review retrieves bounded provider metadata and patches only. Binary files, very large files, omitted patches and remote CI results are not inferred.',
          'Only GitHub.com and GitLab.com are supported by the initial adapters; self-hosted instances are not enabled.'
        ] : [
          'This review analyzes the captured local Git working-tree snapshot and bounded project index, not every possible runtime behavior.',
          'Untracked files are read from the selected project index; ignored or unindexed content is not reviewed.'
        ]),
        'Natural-language findings are AI-generated hypotheses. Evidence matching does not prove correctness, vulnerability, exploitability or causation.',
        ...(session?.gitSnapshotTruncated ? ['The native Git snapshot was truncated; this review is incomplete.'] : []),
        ...(session?.diffTruncated ? ['The diff payload was truncated to the configured review budget.'] : []),
        ...(session?.indexPartial ? ['The project index is partial; the review may miss related files and dependencies.'] : []),
        ...(Number(omittedFindings) > 0 ? [`${Number(omittedFindings)} submitted finding(s) exceeded the accepted review limit and were omitted.`] : [])
      ]
    };
  }

  function toMarkdown(review) {
    if (!review || typeof review !== 'object') throw new Error('A saved Code Review record is required.');
    const lines = [
      '# RunMind Code Review', '',
      `- Review: ${review.id || 'unknown'}`,
      `- Date: ${review.createdAt || 'unknown'}`,
      `- Project: ${review.workspace || 'workspace'}`,
      `- Branch: ${review.branch || 'unknown'}`,
      ...(review.remoteSource?.url ? [`- Remote request: ${review.remoteSource.url}`] : []),
      `- Source: ${review.sourceType || 'local'}`,
      `- Files changed: ${review.changedFiles?.length || 0}`,
      `- Assessment: ${review.assessment || 'concerns'}`, '',
      '## Summary', '', review.summary || 'No summary supplied.', '',
      '## Findings', ''
    ];
    if (!(review.findings || []).length) lines.push('No findings were submitted for this review.', '');
    for (const finding of review.findings || []) {
      lines.push(`### [${String(finding.severity || 'medium').toUpperCase()}] ${finding.title || 'Untitled finding'}`, '');
      lines.push(`- Location: ${finding.path || 'not supplied'}${finding.lineStart ? `:${finding.lineStart}${finding.lineEnd && finding.lineEnd !== finding.lineStart ? `-${finding.lineEnd}` : ''}` : ''}`);
      lines.push(`- Category: ${finding.category || 'other'}`);
      lines.push(`- AI claim status: ${finding.verification?.claimStatus || 'unverified'}`);
      lines.push(`- Supported rule assessment: ${finding.verification?.ruleStatus || 'unverified'}`);
      lines.push(`- Evidence integrity: ${finding.verification?.evidenceStatus || 'not assessed'}`);
      lines.push('', finding.claim || '', '');
      if (finding.impact) lines.push(`**Impact:** ${finding.impact}`, '');
      if (finding.recommendation) lines.push(`**Recommendation:** ${finding.recommendation}`, '');
      for (const evidence of finding.evidence || []) lines.push(`- Evidence: \`${evidence.path}${evidence.lineStart ? `:${evidence.lineStart}${evidence.lineEnd && evidence.lineEnd !== evidence.lineStart ? `-${evidence.lineEnd}` : ''}` : ''}\`${evidence.quote ? ` — “${evidence.quote.replace(/”/g, '\\”')}”` : ''}`);
      lines.push('');
    }
    lines.push('## Validation boundaries', '', ...(review.limitations || []), '', 'This report is an aid to review, not a security certification or proof that no defects exist.', '');
    return lines.join('\n');
  }

  root.RunMindCodeReview = Object.freeze({ version: VERSION, maxFindings: MAX_FINDINGS, maxEvidence: MAX_EVIDENCE, maxReviews: MAX_REVIEWS,
    normalizePath, normalizeFinding, deduplicateFindings, hashSnapshot, buildReviewRecord, toMarkdown });
})(globalThis);
