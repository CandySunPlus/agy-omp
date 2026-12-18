export interface DetectedSecret {
  kind: string;
  raw: string;
  start: number;
  end: number;
  length: number;
  head: string;
  tail: string;
}

interface CandidateMatch {
  kind: string;
  raw: string;
  start: number;
  end: number;
  priority: number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PLACEHOLDER_RE =
  /(?:example|changeme|placeholder|your[_-]?|dummy|sample|fake|redacted|_here$|\$\{|<[^>]+>)/i;
const REPEATED_CHAR_RE = /^(.)\1{5,}$/;
const MASK_ONLY_RE = /^[xX*._-]+$/;

function isPlausiblePlaceholder(value: string): boolean {
  if (UUID_RE.test(value)) return true;
  if (PLACEHOLDER_RE.test(value)) return true;
  if (REPEATED_CHAR_RE.test(value)) return true;
  if (MASK_ONLY_RE.test(value)) return true;
  return false;
}

function makePreviewEdges(raw: string): { head: string; tail: string } {
  const edge = raw.length >= 12 ? 4 : raw.length >= 6 ? 2 : 1;
  return {
    head: raw.slice(0, edge),
    tail: raw.slice(-edge),
  };
}

/**
 * Scans pasted text for high-confidence credentials, private keys, and URL passwords.
 */
export function detectSecretsInText(text: string): DetectedSecret[] {
  if (!text) return [];
  const candidates: CandidateMatch[] = [];

  const pushRegexMatches = (re: RegExp, kind: string, priority: number): void => {
    re.lastIndex = 0;
    for (const match of text.matchAll(re)) {
      const raw = match[0];
      const start = match.index ?? -1;
      if (!raw || start < 0) continue;
      candidates.push({
        kind,
        raw,
        start,
        end: start + raw.length,
        priority,
      });
    }
  };

  // 1. PEM private keys
  pushRegexMatches(
    /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----[\s\S]+?-----END (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/g,
    "Private key",
    1,
  );

  // 2. Well-known provider API tokens
  pushRegexMatches(/\bsk-(?:proj-|ant-api\d+-)?[A-Za-z0-9_-]{20,}\b/g, "API key", 2);
  pushRegexMatches(/\bAIza[0-9A-Za-z_-]{35}\b/g, "Google API key", 2);
  pushRegexMatches(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{22,})\b/g, "GitHub token", 2);
  pushRegexMatches(/\bglpat-[A-Za-z0-9_-]{20,}\b/g, "GitLab token", 2);
  pushRegexMatches(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "AWS access key", 2);
  pushRegexMatches(/\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g, "Slack token", 2);
  pushRegexMatches(/\bhf_[A-Za-z0-9]{20,}\b/g, "Hugging Face token", 2);
  pushRegexMatches(/\bnpm_[A-Za-z0-9]{20,}\b/g, "npm token", 2);
  pushRegexMatches(/\bpypi-[A-Za-z0-9_-]{20,}\b/g, "PyPI token", 2);
  pushRegexMatches(/\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{20,}\b/g, "Stripe key", 2);

  // 3. JWT tokens
  pushRegexMatches(/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "JWT token", 3);

  // 4. URLs with embedded userinfo password (`scheme://user:password@host`)
  const urlRe = /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:([^/\s@]{6,})@/gi;
  for (const match of text.matchAll(urlRe)) {
    const full = match[0];
    const pass = match[1];
    const baseIdx = match.index ?? -1;
    if (!full || !pass || baseIdx < 0 || isPlausiblePlaceholder(pass)) continue;
    const schemeIdx = full.indexOf("://");
    const colonIdx = full.indexOf(":", schemeIdx + 3);
    if (colonIdx === -1) continue;
    const start = baseIdx + colonIdx + 1;
    candidates.push({
      kind: "URL password",
      raw: pass,
      start,
      end: start + pass.length,
      priority: 4,
    });
  }

  // 5. Key/value credential assignments
  const assignRe =
    /(?:^|[\s,{;])(?:export\s+)?[A-Za-z0-9_.-]*(?:api[_-]?key|secret|token|password|passwd|private[_-]?key)[A-Za-z0-9_.-]*\s*[:=]\s*(["']?)([A-Za-z0-9_/+=-]{16,})\1/gi;
  for (const match of text.matchAll(assignRe)) {
    const full = match[0];
    const quote = match[1] ?? "";
    const val = match[2];
    const baseIdx = match.index ?? -1;
    if (!full || !val || baseIdx < 0 || isPlausiblePlaceholder(val)) continue;
    const suffix = quote ? `${val}${quote}` : val;
    const relOffset = full.lastIndexOf(suffix);
    if (relOffset === -1) continue;
    const start = baseIdx + relOffset;
    candidates.push({
      kind: "Credential",
      raw: val,
      start,
      end: start + val.length,
      priority: 5,
    });
  }

  candidates.sort(
    (a, b) =>
      a.start - b.start ||
      b.end - b.start - (a.end - a.start) ||
      a.priority - b.priority,
  );

  const resolved: DetectedSecret[] = [];
  let cursorEnd = 0;
  for (const cand of candidates) {
    if (cand.start < cursorEnd) continue;
    const { head, tail } = makePreviewEdges(cand.raw);
    resolved.push({
      kind: cand.kind,
      raw: cand.raw,
      start: cand.start,
      end: cand.end,
      length: cand.raw.length,
      head,
      tail,
    });
    cursorEnd = cand.end;
  }

  return resolved;
}

/**
 * Replaces detected secret spans with `[REDACTED:<kind-slug>]` placeholders from right to left.
 */
export function redactSecretsInText(text: string, secrets: readonly DetectedSecret[]): string {
  if (!text || secrets.length === 0) return text;
  const sorted = [...secrets].sort((a, b) => b.start - a.start || b.end - a.end);
  let out = text;
  let lastReplacedStart = Number.POSITIVE_INFINITY;
  for (const secret of sorted) {
    if (secret.end > lastReplacedStart) continue;
    const slug = secret.kind
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    out = `${out.slice(0, secret.start)}[REDACTED:${slug || "secret"}]${out.slice(secret.end)}`;
    lastReplacedStart = secret.start;
  }
  return out;
}

/**
 * Returns a redacted preview keeping only short leading and trailing characters.
 */
export function maskSecretPreview(secret: DetectedSecret): string {
  const hiddenCount = Math.min(
    10,
    Math.max(4, secret.length - secret.head.length - secret.tail.length),
  );
  return `${secret.head}${"•".repeat(hiddenCount)}${secret.tail}`;
}
