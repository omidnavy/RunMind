(function (root) {
  'use strict';

  const VERSION = 1;
  const MAX_FINDINGS = 50;
  const MAX_EVIDENCE = 12;
  const MAX_TEXT = 2400;
  function safeText(value, maximum = MAX_TEXT) {
    return String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').slice(0, maximum);
  }

  function normalizeProjectPath(value) {
    const path = String(value || '').replace(/\\/g, '/').replace(/^\.\//, '').trim();
    if (!path || path.startsWith('/') || /^[a-z]:/i.test(path) || path.split('/').some(part => part === '..')) return '';
    return path.split('/').filter(part => part && part !== '.').join('/');
  }

  function projectRecords(index) {
    const rows = new Map();
    for (const file of Array.isArray(index?.files) ? index.files : []) {
      const path = normalizeProjectPath(file?.path);
      if (path) rows.set(path.toLowerCase(), { ...file, path });
    }
    for (const manifest of Array.isArray(index?.manifests) ? index.manifests : []) {
      const path = normalizeProjectPath(manifest?.path);
      if (!path) continue;
      const key = path.toLowerCase();
      const existing = rows.get(key);
      if (!existing) rows.set(key, { ...manifest, path, language: 'manifest' });
      else rows.set(key, {
        ...manifest, ...existing, path,
        text: existing.text || manifest.text || '',
        analysisSource: existing.analysisSource || manifest.analysisSource || '',
        textTruncated: existing.textTruncated === true || manifest.textTruncated === true,
        analysisSourceTruncated: existing.analysisSourceTruncated === true || manifest.analysisSourceTruncated === true,
        manifestTruncated: existing.manifestTruncated === true || manifest.manifestTruncated === true
      });
    }
    return rows;
  }

  function isPartialIndex(index) {
    return index?.stats?.truncated === true
      || (Array.isArray(index?.files) && index.files.some(file => file?.textTruncated || file?.analysisSourceTruncated || file?.manifestTruncated))
      || (Array.isArray(index?.manifests) && index.manifests.some(item => item?.textTruncated || item?.manifestTruncated));
  }

  function packageManifestRows(index) {
    return (Array.isArray(index?.manifests) ? index.manifests : []).filter(item => /(^|\/)package\.json$/i.test(String(item?.path || '')));
  }

  function parsedPackageRows(index) {
    return packageManifestRows(index).map(item => {
      let data = null;
      let error = '';
      try {
        if (item.textTruncated || item.manifestTruncated) throw new Error('Manifest text is truncated.');
        data = JSON.parse(String(item.text || ''));
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('package.json must contain a JSON object.');
      } catch (failure) { error = safeText(failure?.message || failure, 300); }
      return { path: normalizeProjectPath(item.path), data, error, truncated: item.textTruncated === true || item.manifestTruncated === true };
    });
  }

  function lockfileSignals(index) {
    const rows = Array.isArray(index?.toolchains?.lockfiles) ? index.toolchains.lockfiles : [];
    return rows.map(item => ({ manager: String(item?.manager || '').toLowerCase(), file: normalizeProjectPath(item?.file || '') })).filter(item => item.manager && item.file);
  }

  function ruleResult(observed, detail, evidencePaths = [], options = {}) {
    const uniqueEvidencePaths = [...new Set(evidencePaths.map(normalizeProjectPath).filter(Boolean))];
    return {
      observed, detail: safeText(detail, 600),
      evidencePaths: uniqueEvidencePaths.slice(0, MAX_EVIDENCE),
      evidencePathCount: uniqueEvidencePaths.length,
      evidenceOmitted: Math.max(0, uniqueEvidencePaths.length - MAX_EVIDENCE),
      complete: options.complete !== false, scope: options.scope || 'indexed-project'
    };
  }

  function evaluateRule(index, ruleId) {
    const files = Array.isArray(index?.files) ? index.files : [];
    const manifests = Array.isArray(index?.manifests) ? index.manifests : [];
    const packages = parsedPackageRows(index);
    const validPackages = packages.filter(item => item.data);
    const packagePaths = packages.map(item => item.path).filter(Boolean);
    const rootPackage = validPackages.find(item => item.path === 'package.json') || null;
    const lockfiles = lockfileSignals(index);
    const partial = isPartialIndex(index);
    const scripts = rootPackage?.data?.scripts && typeof rootPackage.data.scripts === 'object' && !Array.isArray(rootPackage.data.scripts) ? rootPackage.data.scripts : {};
    const tests = files.filter(file => ['javascript', 'typescript'].includes(file.language) && /(?:^|\/)(?:test|tests|spec|specs)(?:\/|$)|\.(?:test|spec)\.[^/]+$/i.test(file.path));
    const parseErrors = files.filter(file => file.parseError);
    const unresolved = Array.isArray(index?.importGraph?.unresolvedBindings) ? index.importGraph.unresolvedBindings : [];
    const cycles = Array.isArray(index?.importGraph?.circularDependencies) ? index.importGraph.circularDependencies : [];
    const configPaths = files.map(file => file.path).filter(path => /(?:^|\/)(?:tsconfig(?:\.[^/]+)?\.json|eslint\.config\.[^/]+|\.eslintrc(?:\.[^/]+)?|biome\.jsonc?|stylelint\.config\.[^/]+|playwright\.config\.[^/]+|vite\.config\.[^/]+|webpack\.config\.[^/]+)$/i.test(path));

    switch (ruleId) {
      case 'invalid-json-manifest': {
        const jsonFiles = manifests.filter(item => /\.json$/i.test(String(item?.path || '')) && !/(^|\/)package\.json$/i.test(String(item?.path || '')));
        const invalid = [];
        let truncated = false;
        for (const item of jsonFiles) {
          if (item.textTruncated || item.manifestTruncated) { truncated = true; continue; }
          try { JSON.parse(String(item.text || '')); } catch (_) { invalid.push(normalizeProjectPath(item.path)); }
        }
        if (invalid.length) return ruleResult(true, `Independent JSON parsing failed for ${invalid.length} indexed JSON manifest(s).`, invalid);
        if (truncated) return ruleResult(null, 'At least one JSON manifest is truncated and cannot be independently parsed.', jsonFiles.filter(item => item.textTruncated || item.manifestTruncated).map(item => item.path), { complete: false });
        return ruleResult(false, 'All indexed non-package JSON manifests parsed successfully.', jsonFiles.map(item => item.path), { complete: !partial });
      }
      case 'invalid-package-json': {
        const invalid = packages.filter(item => item.error && !item.truncated);
        if (invalid.length) return ruleResult(true, `Independent JSON parsing failed for ${invalid.length} indexed package manifest(s).`, invalid.map(item => item.path));
        if (packages.some(item => item.truncated)) return ruleResult(null, 'At least one package manifest is truncated and cannot be independently parsed.', packages.filter(item => item.truncated).map(item => item.path), { complete: false });
        return ruleResult(false, 'All indexed package.json manifests parsed as JSON objects.', packagePaths, { complete: !partial });
      }
      case 'invalid-package-scripts': {
        const invalid = validPackages.filter(item => item.data.scripts !== undefined && (!item.data.scripts || typeof item.data.scripts !== 'object' || Array.isArray(item.data.scripts)));
        return ruleResult(invalid.length > 0 ? true : packages.some(item => item.error) ? null : false, invalid.length ? 'A package.json scripts value is not an object.' : 'No malformed scripts object was reproduced.', invalid.map(item => item.path), { complete: !partial && !packages.some(item => item.error) });
      }
      case 'invalid-package-script': {
        const invalid = [];
        for (const item of validPackages) if (item.data.scripts && typeof item.data.scripts === 'object' && !Array.isArray(item.data.scripts)) {
          for (const [name, value] of Object.entries(item.data.scripts)) if (typeof value !== 'string') invalid.push(`${item.path}#scripts.${name}`);
        }
        return ruleResult(invalid.length > 0 ? true : packages.some(item => item.error) ? null : false, invalid.length ? `Non-string script values found: ${invalid.slice(0, 8).join(', ')}.` : 'No non-string script values were reproduced.', invalid.map(item => item.split('#')[0]), { complete: !partial && !packages.some(item => item.error) });
      }
      case 'invalid-package-dependencies': {
        const fields = ['dependencies','devDependencies','peerDependencies','optionalDependencies'];
        const invalid = [];
        for (const item of validPackages) for (const field of fields) if (item.data[field] !== undefined && (!item.data[field] || typeof item.data[field] !== 'object' || Array.isArray(item.data[field]))) invalid.push(item.path);
        return ruleResult(invalid.length > 0 ? true : packages.some(item => item.error) ? null : false, invalid.length ? 'A dependency field is not an object.' : 'No malformed dependency objects were reproduced.', invalid, { complete: !partial && !packages.some(item => item.error) });
      }
      case 'package-lock-name-mismatch':
      case 'package-lock-version-mismatch': {
        const packageLock = manifests.find(item => normalizeProjectPath(item.path).toLowerCase() === 'package-lock.json');
        if (!rootPackage || !packageLock) return ruleResult(null, 'Root package.json or package-lock.json is not available in the indexed manifest set.', [], { complete: false });
        if (packageLock.textTruncated || packageLock.manifestTruncated) return ruleResult(null, 'package-lock.json text is truncated.', ['package.json','package-lock.json'], { complete: false });
        try {
          const lock = JSON.parse(String(packageLock.text || ''));
          const lockRoot = lock.packages?.[''] || lock;
          const field = ruleId.endsWith('name-mismatch') ? 'name' : 'version';
          const expected = rootPackage.data[field], actual = lockRoot[field];
          if (expected && actual) return ruleResult(String(expected) !== String(actual), `${field} in package.json is '${expected}' and package-lock.json is '${actual}'.`, ['package.json','package-lock.json'], { complete: true });
          return ruleResult(null, `The ${field} comparison is unavailable because one manifest does not declare it.`, ['package.json','package-lock.json'], { complete: false });
        } catch (_) { return ruleResult(null, 'package-lock.json could not be parsed independently.', ['package.json','package-lock.json'], { complete: false }); }
      }
      case 'multiple-lockfile-managers': {
        const managers = [...new Set(lockfiles.map(item => item.manager))];
        return ruleResult(managers.length > 1, managers.length > 1 ? `Multiple managers are represented by indexed lockfiles: ${managers.join(', ')}.` : 'No multiple-manager lockfile condition was reproduced.', lockfiles.map(item => item.file), { complete: !partial });
      }
      case 'package-manager-conflict': {
        const declaredValue = String(rootPackage?.data?.packageManager || '').split('@')[0].toLowerCase();
        const declared = ['npm','pnpm','yarn','bun'].includes(declaredValue) ? declaredValue : '';
        if (!declared || !lockfiles.length) return ruleResult(null, 'The recognized package-manager declaration or lockfile signals required for comparison are unavailable.', packagePaths.concat(lockfiles.map(item => item.file)), { complete: false });
        const conflicts = lockfiles.filter(item => item.manager !== declared);
        return ruleResult(conflicts.length > 0, conflicts.length ? `Declared manager '${declared}' conflicts with lockfiles for ${[...new Set(conflicts.map(item => item.manager))].join(', ')}.` : `Declared manager '${declared}' agrees with indexed lockfile managers.`, packagePaths.concat(lockfiles.map(item => item.file)), { complete: !partial });
      }
      case 'package-manager-ambiguous': {
        if (!packages.length) return ruleResult(null, 'No package.json manifest is indexed.', [], { complete: false });
        const declaredValue = String(rootPackage?.data?.packageManager || '').split('@')[0].toLowerCase();
        const declared = ['npm','pnpm','yarn','bun'].includes(declaredValue) ? declaredValue : '';
        const managers = [...new Set(lockfiles.map(item => item.manager))];
        if (!rootPackage) return ruleResult(null, 'The root package manifest could not be independently parsed.', packagePaths, { complete: false });
        const ambiguous = !declared && managers.length !== 1;
        return ruleResult(ambiguous, ambiguous ? 'No packageManager declaration or unique lockfile manager identifies the package manager.' : 'A declared manager or unique lockfile manager is available.', packagePaths.concat(lockfiles.map(item => item.file)), { complete: !partial });
      }
      case 'lockfile-missing': {
        if (!packages.length) return ruleResult(null, 'No package manifest is available for this check.', [], { complete: false });
        if (lockfiles.length) return ruleResult(false, 'At least one supported lockfile is indexed.', lockfiles.map(item => item.file));
        return ruleResult(partial ? null : true, partial ? 'No lockfile was found, but the project index is partial.' : 'A package.json is indexed and no supported lockfile was found in the complete indexed scope.', packagePaths, { complete: !partial });
      }
      case 'package-scripts-missing': {
        if (!rootPackage) return ruleResult(null, 'Root package.json is unavailable or invalid.', packagePaths, { complete: false });
        const missing = !rootPackage.data.scripts || typeof rootPackage.data.scripts !== 'object' || Array.isArray(rootPackage.data.scripts) || !Object.keys(rootPackage.data.scripts).length;
        return ruleResult(missing ? (partial ? null : true) : false, missing ? 'The indexed root package.json has no non-empty scripts object.' : 'A non-empty scripts object exists in the root package.json.', ['package.json'], { complete: !partial });
      }
      case 'script-build':
      case 'script-test': {
        if (!rootPackage) return ruleResult(null, 'Root package.json is unavailable or invalid.', packagePaths, { complete: false });
        const name = ruleId === 'script-build' ? 'build' : 'test';
        const exists = Object.hasOwn(scripts, name);
        return ruleResult(exists, exists ? `The root package.json declares a '${name}' script.` : `The root package.json does not declare a string '${name}' script.`, ['package.json'], { complete: !partial });
      }
      case 'tests-not-discovered':
      case 'tests-discovered': {
        const exists = tests.length > 0;
        const expected = ruleId === 'tests-discovered';
        return ruleResult(exists === expected ? true : partial ? null : false, exists ? `${tests.length} JavaScript/TypeScript test file(s) match the discovery convention.` : 'No JavaScript/TypeScript test files match the discovery convention.', tests.slice(0, MAX_EVIDENCE).map(item => item.path), { complete: !partial });
      }
      case 'source-parse-errors':
        return ruleResult(parseErrors.length > 0, `${parseErrors.length} indexed source file(s) have parser errors.`, parseErrors.slice(0, MAX_EVIDENCE).map(item => item.path), { complete: !partial });
      case 'unresolved-imports':
        return ruleResult(unresolved.length > 0, `${unresolved.length} unresolved import binding(s) are present in the indexed graph.`, unresolved.slice(0, MAX_EVIDENCE).map(item => item.from), { complete: !partial });
      case 'circular-dependencies':
        return ruleResult(cycles.length > 0, `${cycles.length} circular dependency group(s) are present in the indexed graph.`, cycles.slice(0, MAX_EVIDENCE).flat(), { complete: !partial });
      case 'index-truncated': {
        const truncatedPaths = [...new Set([
          ...files.filter(file => file.textTruncated || file.analysisSourceTruncated || file.manifestTruncated).map(file => normalizeProjectPath(file.path)),
          ...manifests.filter(item => item.textTruncated || item.manifestTruncated).map(item => normalizeProjectPath(item.path))
        ].filter(Boolean))];
        return ruleResult(partial, partial ? 'The index or one or more indexed source records report truncation.' : 'The indexed project does not report truncation.', truncatedPaths, { complete: true });
      }
      case 'tooling-configurations':
        return ruleResult(configPaths.length > 0, `${configPaths.length} recognized tooling configuration file(s) are indexed.`, configPaths.slice(0, MAX_EVIDENCE), { complete: !partial });
      case 'typescript-config-missing': {
        const hasTs = files.some(file => file.language === 'typescript');
        const hasConfig = configPaths.some(path => /(?:^|\/)tsconfig(?:\.[^/]+)?\.json$/i.test(path));
        if (!hasTs) return ruleResult(null, 'No indexed TypeScript source is available to assess this rule.', [], { complete: false });
        return ruleResult(!hasConfig ? (partial ? null : true) : false, hasConfig ? 'A tsconfig file is indexed.' : 'TypeScript files are indexed but no tsconfig file was found.', configPaths, { complete: !partial });
      }
      case 'node-engine-declared': {
        const declared = validPackages.filter(item => typeof item.data.engines?.node === 'string' && !!item.data.engines.node);
        return ruleResult(declared.length > 0, declared.length ? `Node.js engine declarations exist in ${declared.length} package manifest(s).` : 'No Node.js engine declaration was reproduced.', declared.map(item => item.path), { complete: !partial && !packages.some(item => item.error) });
      }
      case 'unsupported-package-manager-declaration': {
        const invalid = validPackages.filter(item => item.data.packageManager && !/^(?:npm|pnpm|yarn|bun)@/i.test(String(item.data.packageManager)));
        return ruleResult(invalid.length > 0, invalid.length ? 'An unrecognized packageManager declaration was found.' : 'No unrecognized packageManager declaration was reproduced.', invalid.map(item => item.path), { complete: !partial && !packages.some(item => item.error) });
      }
      default:
        return null;
    }
  }

  function auditEvidence(index, evidence = []) {
    const records = projectRecords(index);
    const submitted = Array.isArray(evidence) ? evidence : [];
    const rows = submitted.slice(0, MAX_EVIDENCE).map(item => {
      const record = typeof item === 'string' ? { path: item } : (item && typeof item === 'object' ? item : {});
      const path = normalizeProjectPath(record.path);
      if (!path) return { path: safeText(record.path, 300), status: 'invalid-path', pathVerified: false, claimVerified: false, message: 'Evidence path is empty, absolute, or contains traversal.' };
      const file = records.get(path.toLowerCase());
      if (!file) return { path, status: 'not-found-in-index', pathVerified: false, claimVerified: false, message: 'The path is not present in the current project index. This may indicate stale or incomplete evidence.' };
      const content = String(file.text || file.analysisSource || '');
      const lineCount = content ? content.split(/\r?\n/).length : null;
      const start = record.lineStart == null ? null : Number(record.lineStart);
      const end = record.lineEnd == null ? start : Number(record.lineEnd);
      let status = 'path-confirmed';
      let message = 'The evidence path exists in the current project index. This alone does not verify the finding.';
      let quoteVerified = null;
      let rangeVerified = null;
      if (start != null || end != null) {
        rangeVerified = Number.isInteger(start) && Number.isInteger(end) && start >= 1 && end >= start && lineCount !== null && end <= lineCount;
        if (!rangeVerified) { status = file.textTruncated ? 'range-unverified-truncated' : 'invalid-line-range'; message = 'The supplied line range could not be validated against indexed text.'; }
        else { status = 'path-and-range-confirmed'; message = 'The path and line range exist. This does not verify the finding semantics.'; }
      }
      const quote = safeText(record.quote, 1000);
      if (quote) {
        quoteVerified = !!content && content.includes(quote);
        if (quoteVerified) { status = 'exact-quote-confirmed'; message = 'The exact quote appears in indexed source. This verifies quotation integrity, not the associated claim.'; }
        else if (file.textTruncated || file.analysisSourceTruncated) { status = 'quote-unverified-truncated'; message = 'The quote was not found in the bounded indexed text, which is marked truncated.'; }
        else { status = 'quote-not-found'; message = 'The exact quote was not found in indexed text.'; }
      }
      return { path, status, pathVerified: true, rangeVerified, quoteVerified, lineCount, message, sourceTruncated: file.textTruncated === true || file.analysisSourceTruncated === true };
    });
    return { inputCount: submitted.length, checked: rows.length, omitted: Math.max(0, submitted.length - rows.length), truncated: submitted.length > rows.length, validPaths: rows.filter(item => item.pathVerified).length, exactQuotes: rows.filter(item => item.quoteVerified === true).length, results: rows };
  }

  function mergeEvidenceReferences(rulePaths, suppliedEvidence) {
    const byPath = new Map();
    const invalid = [];
    for (const item of [...(rulePaths || []).map(path => ({ path })), ...(Array.isArray(suppliedEvidence) ? suppliedEvidence : [])]) {
      const rawPath = typeof item === 'string' ? item : item?.path;
      const normalized = normalizeProjectPath(rawPath);
      if (!normalized) { invalid.push(item); continue; }
      const key = normalized.toLowerCase();
      const prior = byPath.get(key) || {};
      byPath.set(key, { ...prior, ...(typeof item === 'string' ? { path: rawPath } : item), path: rawPath });
    }
    return [...byPath.values(), ...invalid];
  }

  function assessFinding(index, finding, { diagnostic = false } = {}) {
    const ruleId = safeText(finding?.id || finding?.rule_id || '', 100);
    const title = safeText(finding?.title || finding?.message || 'Untitled finding', 240);
    const claim = safeText(finding?.claim || finding?.message || title, 1200);
    const evidence = auditEvidence(index, finding?.evidence || []);
    const evidenceInputCount = Number.isInteger(finding?.evidenceInputCount)
      ? Math.max(evidence.inputCount, finding.evidenceInputCount)
      : evidence.inputCount;
    const evidenceOmitted = Math.max(0, evidenceInputCount - evidence.inputCount);
    const initialEvidenceReport = {
      ...evidence, inputCount: evidenceInputCount,
      omitted: evidence.omitted + evidenceOmitted,
      truncated: evidence.truncated || evidenceOmitted > 0
    };
    const rule = evaluateRule(index, ruleId);
    if (!rule) {
      return {
        id: ruleId || 'unclassified', title, claim,
        status: 'unverified', confidence: 'low', method: 'evidence-integrity-only',
        evidence: initialEvidenceReport, conclusion: 'The evidence references were checked, but no deterministic verifier exists for this claim type.',
        claimVerified: false,
        limitations: ['Path/line/quote validation does not establish that the finding is true.', 'This claim type requires a dedicated deterministic or independently validated analysis.']
      };
    }
    const suppliedEvidence = Array.isArray(finding?.evidence) ? finding.evidence : [];
    const suppliedEvidenceInputCount = Number.isInteger(finding?.evidenceInputCount)
      ? Math.max(suppliedEvidence.length, finding.evidenceInputCount)
      : suppliedEvidence.length;
    const suppliedEvidenceOmitted = Math.max(0, suppliedEvidenceInputCount - suppliedEvidence.length);
    const audited = auditEvidence(index, mergeEvidenceReferences(rule.evidencePaths, suppliedEvidence));
    const ruleEvidenceOmitted = Number(rule.evidenceOmitted) || 0;
    const evidenceReport = {
      ...audited,
      inputCount: audited.inputCount + ruleEvidenceOmitted + suppliedEvidenceOmitted,
      omitted: audited.omitted + ruleEvidenceOmitted + suppliedEvidenceOmitted,
      truncated: audited.truncated || ruleEvidenceOmitted > 0 || suppliedEvidenceOmitted > 0,
      ruleEvidenceInputCount: Number(rule.evidencePathCount) || 0,
      ruleEvidenceOmitted,
      suppliedEvidenceInputCount,
      suppliedEvidenceOmitted
    };
    const evidenceIncomplete = evidenceReport.truncated || audited.results.some(item =>
      !item.pathVerified || item.rangeVerified === false || item.quoteVerified === false || (item.sourceTruncated === true && ruleId !== 'index-truncated')
    );
    const partial = isPartialIndex(index) || rule.complete === false;
    let status = rule.observed === true ? 'verified' : rule.observed === false ? 'rejected' : 'unverified';
    // Never reject an absence-based conclusion when the index or rule scope is incomplete.
    if (status === 'rejected' && rule.complete === false) status = 'unverified';
    if (status === 'verified' && (evidenceIncomplete || !rule.complete)) status = 'partially-verified';
    const confidence = status === 'verified' ? 'high' : status === 'partially-verified' ? 'medium' : status === 'rejected' && rule.complete ? 'high' : 'low';
    return {
      id: ruleId, title, claim, status, confidence,
      method: 'deterministic-index-fact-recheck',
      canonicalRule: ruleId,
      conclusion: rule.detail,
      claimVerified: diagnostic === true && status === 'verified',
      evidence: evidenceReport,
      limitations: [
        'This verifies the registered static rule against the current indexed snapshot; it does not establish runtime behavior.',
        ...(partial ? ['The project index is partial, so absence-based conclusions may remain inconclusive.'] : []),
        ...(evidenceIncomplete ? ['One or more evidence references were omitted or are missing, malformed, mismatched, or based on truncated source text.'] : [])
      ]
    };
  }

  function summarize(results) {
    const counts = { verified: 0, partiallyVerified: 0, rejected: 0, unverified: 0 };
    for (const item of results) {
      if (item.status === 'verified') counts.verified++;
      else if (item.status === 'partially-verified') counts.partiallyVerified++;
      else if (item.status === 'rejected') counts.rejected++;
      else counts.unverified++;
    }
    return { total: results.length, ...counts };
  }

  function verifyProjectDiagnostics(index, report) {
    if (!report || !Array.isArray(report.checks)) return report;
    const checks = report.checks.map(check => {
      const result = assessFinding(index, { id: check.id, title: check.id, message: check.message }, { diagnostic: true });
      return { ...check, verification: {
        status: result.status, confidence: result.confidence, method: result.method,
        conclusion: result.conclusion, evidence: result.evidence,
        limitations: result.limitations
      } };
    });
    const verification = summarize(checks.map(item => item.verification));
    return {
      ...report, checks, verification: {
        version: VERSION,
        project: { root: safeText(index?.rootName, 180), indexUpdatedAt: safeText(index?.updatedAt, 64), indexVersion: Number(index?.version) || null, partial: isPartialIndex(index) },
        summary: verification,
        method: 'Deterministic re-evaluation of supported static diagnostic conditions against Phase 1 indexed project facts; no second source parser or import resolver is run.',
        policy: 'Verified means the registered static condition was reproduced. Rejected means it was not reproduced within a complete supported scope. Unverified means the rule is unsupported or the indexed scope is insufficient. Partially verified means the condition was reproduced but evidence/coverage is incomplete.',
        notCovered: checks.filter(item => item.verification.status === 'unverified').map(item => item.id),
        partiallyCovered: checks.filter(item => item.verification.status === 'partially-verified').map(item => item.id),
        limitations: ['Verification is limited to the supported deterministic static rules.', 'No compiler, test runner, runtime, operating-system state, remote service, or external dependency audit is executed by this verification stage.', 'A verified static diagnostic is not a security certification or proof of exploitability.']
      }
    };
  }

  function verifySubmittedFindings(index, findings = []) {
    const submittedFindings = Array.isArray(findings) ? findings : [];
    const source = submittedFindings.slice(0, MAX_FINDINGS);
    const results = source.map(item => {
      const normalized = {
        id: safeText(item?.rule_id || '', 100),
        title: safeText(item?.title || 'Agent finding', 240),
        claim: safeText(item?.claim || '', 1200),
        evidenceInputCount: Array.isArray(item?.evidence) ? item.evidence.length : 0,
        evidence: Array.isArray(item?.evidence) ? item.evidence.slice(0, MAX_EVIDENCE).map(row => ({
          path: safeText(row?.path, 500), lineStart: row?.line_start ?? null, lineEnd: row?.line_end ?? null, quote: safeText(row?.quote, 1000)
        })) : []
      };
      const result = assessFinding(index, normalized, { diagnostic: false });
      return {
        title: normalized.title,
        submittedClaim: normalized.claim,
        ruleAssessment: result.status === 'unverified' && !normalized.id ? null : {
          ruleId: result.canonicalRule || normalized.id || null,
          status: result.status,
          confidence: result.confidence,
          conclusion: result.conclusion
        },
        evidenceAssessment: result.evidence,
        claimStatus: 'unverified',
        note: 'The submitted natural-language claim is not independently proven by matching its path, line range, or quotation. Only a supported rule_id is evaluated by a deterministic static re-check.'
      };
    });
    return {
      available: true,
      verificationVersion: VERSION,
      project: { root: safeText(index?.rootName, 180), indexUpdatedAt: safeText(index?.updatedAt, 64), indexVersion: Number(index?.version) || null, partial: isPartialIndex(index) },
      inputCount: submittedFindings.length,
      total: results.length,
      omittedFindings: Math.max(0, submittedFindings.length - results.length),
      truncated: submittedFindings.length > results.length,
      summary: {
        ruleVerified: results.filter(item => item.ruleAssessment?.status === 'verified').length,
        rulePartiallyVerified: results.filter(item => item.ruleAssessment?.status === 'partially-verified').length,
        ruleRejected: results.filter(item => item.ruleAssessment?.status === 'rejected').length,
        ruleUnverified: results.filter(item => item.ruleAssessment?.status === 'unverified').length,
        evidenceOnly: results.filter(item => !item.ruleAssessment).length,
        claimsVerified: 0, claimsUnverified: results.length
      },
      results,
      limitations: ['Natural-language claims remain unverified unless a future claim-specific verifier is implemented.', 'A supported rule result applies only to the exact semantics of that rule ID; it does not verify a broader or differently worded claim.', 'Evidence path/line/quote checks establish reference integrity, not causation, runtime behavior, vulnerability exploitability, or correctness.']
    };
  }

  root.RunMindVerification = Object.freeze({ version: VERSION, supportedRules: Object.freeze([
    'invalid-package-json','invalid-json-manifest','invalid-package-scripts','invalid-package-script','invalid-package-dependencies',
    'package-lock-name-mismatch','package-lock-version-mismatch','multiple-lockfile-managers','package-manager-conflict',
    'package-manager-ambiguous','lockfile-missing','package-scripts-missing','script-build','script-test',
    'tests-not-discovered','tests-discovered','source-parse-errors','unresolved-imports','circular-dependencies',
    'index-truncated','tooling-configurations','typescript-config-missing','node-engine-declared','unsupported-package-manager-declaration'
  ]), auditEvidence, assessFinding, verifyProjectDiagnostics, verifySubmittedFindings });
})(globalThis);
