(function (root) {
  'use strict';

  function parseReference(value) {
    let url;
    try { url = new URL(String(value || '').trim()); } catch (_) { return { valid: false, error: 'Enter a valid pull-request or merge-request URL.' }; }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.port) return { valid: false, error: 'Remote review URLs must use HTTPS and cannot contain credentials, query parameters, fragments or custom ports.' };
    const host = url.hostname.toLowerCase();
    const segments = url.pathname.split('/').filter(Boolean).map(part => {
      try { return decodeURIComponent(part); } catch (_) { return ''; }
    });
    if (segments.some(part => !part || part === '.' || part === '..' || part.includes('/') || part.includes('\\') || /[\u0000-\u001f]/.test(part))) return { valid: false, error: 'The remote review path contains an invalid segment.' };
    if (host === 'github.com') {
      if (segments.length !== 4 || segments[2].toLowerCase() !== 'pull' || !/^\d+$/.test(segments[3]) || !Number.isSafeInteger(Number(segments[3])) || Number(segments[3]) < 1 || !segments[0] || !segments[1]) return { valid: false, error: 'GitHub URLs must use https://github.com/owner/repository/pull/number.' };
      return { valid: true, provider: 'github', host, repository: `${segments[0]}/${segments[1].replace(/\.git$/i, '')}`, number: Number(segments[3]), url: url.href };
    }
    if (host === 'gitlab.com') {
      const marker = segments.indexOf('-');
      if (marker < 2 || marker !== segments.length - 3 || segments[marker + 1].toLowerCase() !== 'merge_requests' || !/^\d+$/.test(segments[marker + 2]) || !Number.isSafeInteger(Number(segments[marker + 2])) || Number(segments[marker + 2]) < 1) return { valid: false, error: 'GitLab URLs must use https://gitlab.com/group/project/-/merge_requests/number.' };
      return { valid: true, provider: 'gitlab', host, repository: segments.slice(0, marker).join('/'), number: Number(segments[marker + 2]), url: url.href };
    }
    return { valid: false, error: 'The first remote review adapters support GitHub.com and GitLab.com.' };
  }

  function normalizeRemoteSource(value) {
    const parsed = parseReference(value?.url || '');
    if (!parsed.valid) return null;
    return {
      provider: parsed.provider,
      host: parsed.host,
      repository: parsed.repository.slice(0, 400),
      number: parsed.number,
      url: parsed.url,
      title: String(value?.title || '').slice(0, 500),
      author: String(value?.author || '').slice(0, 120),
      state: String(value?.state || '').slice(0, 60),
      baseRef: String(value?.baseRef || '').slice(0, 240),
      headRef: String(value?.headRef || '').slice(0, 240),
      baseSha: String(value?.baseSha || '').slice(0, 100),
      headSha: String(value?.headSha || '').slice(0, 100)
    };
  }

  root.RunMindReviewIntegrations = Object.freeze({ parseReference, normalizeRemoteSource });
})(globalThis);
