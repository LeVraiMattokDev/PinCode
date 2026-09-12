export type PermissionMode = "read-only" | "workspace" | "autonomous";

const DESTRUCTIVE = [
  /\brm\b[^\r\n]*(?:\s-[a-z]*r[a-z]*\b|--recursive\b)/i, /\bdel\s+\/s\b/i, /\bRemove-Item\b.*-Recurse/i,
  /\bgit\s+(?:reset\s+--hard|clean\s+-[^\r\n]*f)\b/i,
  /\b(?:sudo|su)\b/i, /\b(?:npm|pnpm|yarn)\s+publish\b/i,
  /\b(?:terraform\s+apply|kubectl\s+delete|docker\s+system\s+prune)\b/i,
  /(?:^|\s)(?:env|printenv)(?:\s|$)/i, /Get-ChildItem\s+Env:/i,
  /(?:cat|type|Get-Content)[^\r\n]*(?:\.env|\.pem|\.key|id_rsa|id_ed25519)/i,
];

const ALWAYS_CONFIRM = [/\bgit\s+(?:commit|push)\b/i, /\b(?:npm|pnpm|yarn)\s+install\b/i];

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
  if (/[;&|><`\r\n]/.test(command)) return true;
  if (ALWAYS_CONFIRM.some((pattern) => pattern.test(command))) return true;
  if (mode === "read-only") return true;
  return !SAFE_COMMANDS.some((pattern) => pattern.test(command.trim()));
}

export function commandAllowedReadOnly(command: string) {
  if (/[;&|><`$\r\n]/.test(command) || /--(?:output|ext-diff|textconv|exec)|-c\s/i.test(command)) return false;
  return [/^git\s+(?:status|diff|log|show)(?:\s|$)/i, /^rg(?:\s|$)/i].some((pattern) => pattern.test(command.trim()));
}
