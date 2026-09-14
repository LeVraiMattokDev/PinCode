export type PermissionMode = "read-only" | "workspace" | "autonomous";

const DESTRUCTIVE = [
  /\brm\b[^\r\n]*(?:\s-[a-z]*r[a-z]*\b|--recursive\b)/i, /\bdel\s+\/s\b/i, /\bRemove-Item\b.*-Recurse/i,
  /\bgit\s+(?:reset\s+--hard|clean\s+-[^\r\n]*f)\b/i,
  /\b(?:sudo|su)\b/i, /\b(?:npm|pnpm|yarn)\s+publish\b/i,
  /\b(?:terraform\s+apply|kubectl\s+delete|docker\s+system\s+prune)\b/i,
  /(?:^|\s)(?:env|printenv)(?:\s|$)/i, /Get-ChildItem\s+Env:/i,
  /(?:cat|type|Get-Content)[^\r\n]*(?:\.env|\.pem|\.key|id_rsa|id_ed25519)/i,
];

const ALWAYS_CONFIRM = [
  /\bgit\b[^\r\n;&|]*\s(?:commit|push|reset|clean|restore|checkout|switch|rebase|merge|revert|tag|config|remote|worktree)\b/i,
  /\bgit\s+branch\s+.*(?:-[dDmM]|--delete|--move)\b/,
  /\b(?:npm|pnpm|yarn|bun|pip3?|uv|cargo|gem|brew|winget|choco)\b[^\r\n;&|]*\s(?:install|add|remove|uninstall|update|upgrade|publish|login|logout)\b/i,
  /\b(?:rm|rmdir|del|erase|Remove-Item|Move-Item|mv|chmod|chown|icacls|sudo|su|ssh|scp|sftp|curl|wget|Invoke-WebRequest|Invoke-RestMethod)\b/i,
  /\b(?:deploy|publish|terraform|kubectl|docker|az|aws|gcloud)\b/i,
  /(?:\.env(?:\b|\.)|\.git[\\/]|\.ssh[\\/]|credentials|id_rsa|id_ed25519|\.(?:pem|key|p12|pfx)\b)/i,
  /(?:\b(?:powershell|pwsh)\b.*-(?:e|enc|encodedcommand)\b|\b(?:eval|Invoke-Expression|iex)\b)/i,
];

const SAFE_COMMANDS = [
  /^git\s+(?:status|diff|log|show|branch)(?:\s|$)/i,
  /^(?:npm|pnpm|yarn)\s+(?:test|run\s+(?:test|lint|typecheck|build))(?:\s|$)/i,
  /^(?:npx\s+)?(?:tsc|eslint|vitest|jest|pytest|cargo)(?:\s|$)/i,
  /^rg(?:\s|$)/i,
];

export function isDestructiveCommand(command: string) {
  return DESTRUCTIVE.some((pattern) => pattern.test(command));
}

export function commandNeedsApproval(command: string, mode: PermissionMode) {
  if (isDestructiveCommand(command)) return true;
  if (ALWAYS_CONFIRM.some((pattern) => pattern.test(command))) return true;
  if (mode === "read-only") return !commandAllowedReadOnly(command);
  if (mode === "autonomous") return false;
  if (/[;&|><`$\r\n]/.test(command)) return true;
  return !SAFE_COMMANDS.some((pattern) => pattern.test(command.trim()));
}

export function commandAllowedReadOnly(command: string) {
  if (/[;&|><`$\r\n]/.test(command) || /--(?:output|ext-diff|textconv|exec|pre|pre-glob|search-zip|open-files-in-pager|config)|(?:^|\s)-(?:c|P|z)\s|--no-index|:(?:\()/i.test(command)) return false;
  if (isDestructiveCommand(command) || ALWAYS_CONFIRM.some((pattern) => pattern.test(command))) return false;
  const tokens = command.match(/"[^"\r\n]*"|'[^'\r\n]*'|[^\s"']+/g)?.map((token) => /^['"]/.test(token) ? token.slice(1, -1) : token) ?? [];
  const executable = tokens.shift()?.toLowerCase();
  if (executable === "git") {
    if (!["status", "diff", "log", "show"].includes(tokens.shift() ?? "")) return false;
    return tokens.every((token) => !token.startsWith("-") || /^(?:--|--(?:short|porcelain(?:=v[12])?|stat|numstat|name-only|name-status|oneline|graph|decorate(?:=\w+)?|all|cached|staged|no-color|no-ext-diff|no-textconv)|-[pUsb]|-\d+|--(?:max-count|since|until|author|grep|format|pretty|unified)=.+)$/.test(token));
  }
  return false;
}

export const permissionDescriptions: Record<PermissionMode, string> = {
  "read-only": "Lecture des fichiers et inspection git/recherche ; aucune écriture ni script de projet.",
  workspace: "Écritures de fichiers vérifiées dans le projet ; commandes usuelles de vérification autorisées, autres commandes sur confirmation.",
  autonomous: "Écritures de fichiers vérifiées et commandes ordinaires sans confirmation répétée ; commandes sensibles toujours sur confirmation, commandes destructives interdites.",
};
