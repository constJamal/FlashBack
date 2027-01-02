/** Best-effort removal of common credential patterns from short memory excerpts. */
export function memoryExcerpt(text: string, limit = 240): string {
  return text.replace(/-----BEGIN [\s\S]*?-----END [^-]*-----/g, '[redacted]')
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|AIza)[A-Za-z0-9_-]{12,}/g, '[redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, '[redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted]')
    .replace(/\b(?:password|passwd|secret|api[ _-]?key|access[ _-]?token|authorization)\s*[:=]\s*[^\s,;]+/gi, '[redacted]')
    .replace(/https?:\/\/[^\s/@]+:[^\s/@]+@/gi, 'https://[redacted]@')
    .replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, limit)
}
