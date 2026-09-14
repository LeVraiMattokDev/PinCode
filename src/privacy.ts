/** Best-effort redaction, applied before diagnostic data leaves this computer.
 * It is not a guarantee that arbitrary free text contains no personal data. */
export function redactDiagnostic(text: string, limit = 10_000): string {
  return text
    .replace(/```[\s\S]*?(?:```|$)/g, "[bloc de code masqué]")
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g, "[clé privée masquée]")
    .replace(/\b(?:sk-|rpa_|pinai_|gh[pousr]_|github_pat_)[\w-]{8,}/gi, "[clé masquée]")
    .replace(/\bBearer\s+[\w.+/=-]+/gi, "Bearer [masqué]")
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[jeton masqué]")
    .replace(/((?:api[_-]?key|password|passwd|secret|access[_-]?token|refresh[_-]?token|authorization)\s*[=:]\s*)["']?[^\s,"';}]+/gi, "$1[masqué]")
    .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1[masqué]@")
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[e-mail masqué]")
    .replace(/(?:[A-Z]:\\Users\\|\/Users\/|\/home\/)[^\s/\\]+/gi, "[dossier personnel]")
    .slice(0, limit);
}
