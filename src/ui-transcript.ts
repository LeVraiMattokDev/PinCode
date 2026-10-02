import type { AgentMessage } from "./client.js";

export type TranscriptLine = { kind: "user" | "assistant" | "status" | "error" | "action"; text: string };
export type StyledSpan = { text: string; color?: string; bold?: boolean; dim?: boolean; inverse?: boolean };
export type RenderRow = { spans: StyledSpan[] };

export function cleanTerminalText(text: string) {
  // Model/tool output must never be allowed to send terminal control sequences.
  /* eslint-disable no-control-regex -- Deliberately match ANSI and terminal control bytes to remove them. */
  return text.replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "")
    .replace(/\r\n?/g, "\n").replace(/\t/g, "  ");
  /* eslint-enable no-control-regex */
}

export function messagesToLines(messages: AgentMessage[]): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  for (const message of messages) {
    if (message.role === "assistant") {
      let envelope: { type?: string; message?: string; tool?: string; arguments?: Record<string, unknown> } | null = null;
      try { envelope = JSON.parse(message.content); } catch { /* Older plain-text assistant responses remain readable. */ }
      if (envelope?.type === "final" && typeof envelope.message === "string") lines.push({ kind: "assistant", text: envelope.message });
      else if (envelope?.type === "tool" && typeof envelope.tool === "string") {
        const args = envelope.arguments ?? {};
        const target = [args.path, args.command, args.query, args.pattern].find((value) => typeof value === "string");
        lines.push({ kind: "action", text: `${envelope.tool}${target ? ` · ${String(target)}` : ""}` });
      } else lines.push({ kind: "assistant", text: message.content });
    } else if (/^(?:Résultat de l'outil |Échec de l'outil |L'outil .+ a échoué)/.test(message.content)) {
      lines.push({ kind: /a échoué|^Échec/.test(message.content.split("\n")[0] ?? "") ? "error" : "action", text: message.content });
    } else if (!/^(?:Réponse invalide :|Demande initiale de la session :|Vérification requise :|Rappel PinCode :)/.test(message.content)) {
      lines.push({ kind: "user", text: message.content });
    }
  }
  return lines;
}

export function promptHistory(messages: AgentMessage[]) {
  return messagesToLines(messages).filter((line) => line.kind === "user").map((line) => line.text).slice(-200);
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
function cellWidth(value: string) {
  const point = value.codePointAt(0) ?? 0;
  if (/^(?:\p{Mark}|\u200d|\ufe0f)+$/u.test(value)) return 0;
  return /\p{Extended_Pictographic}/u.test(value) || point >= 0x1100 && (point <= 0x115f || point >= 0x2329 && point <= 0x232a
    || point >= 0x2e80 && point <= 0xa4cf || point >= 0xac00 && point <= 0xd7a3 || point >= 0xf900 && point <= 0xfaff
    || point >= 0xfe10 && point <= 0xfe6f || point >= 0xff01 && point <= 0xff60 || point >= 0xffe0 && point <= 0xffe6
    || point >= 0x20000 && point <= 0x3fffd) ? 2 : 1;
}

export function wrapSpans(spans: StyledSpan[], columns: number): RenderRow[] {
  const width = Math.max(1, columns);
  const rows: RenderRow[] = [{ spans: [] }];
  let used = 0;
  for (const span of spans) {
    let run = "";
    const flush = () => { if (run) rows.at(-1)!.spans.push({ ...span, text: run }); run = ""; };
    for (const { segment } of segmenter.segment(span.text)) {
      const cells = cellWidth(segment);
      if (segment === "\n" || used + cells > width) {
        flush(); rows.push({ spans: [] }); used = 0;
        if (segment === "\n") continue;
      }
      run += segment; used += cells;
    }
    flush();
  }
  return rows;
}

function inlineMarkdown(text: string, base: StyledSpan): StyledSpan[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)]+\))/g);
  return parts.filter(Boolean).map((part) => {
    if (part.startsWith("**") && part.endsWith("**")) return { ...base, text: part.slice(2, -2), bold: true };
    if (part.startsWith("`") && part.endsWith("`")) return { ...base, text: part.slice(1, -1), color: "cyan" };
    return { ...base, text: part.replace(/^\[([^\]]+)\]\(([^)]+)\)$/, "$1 ($2)") };
  });
}

function codeSpans(text: string): StyledSpan[] {
  return text.split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\/\/.*$|#.*$|\b(?:const|let|function|return|if|else|async|await|export|import|from|class|def|true|false|null|None)\b|\b\d+(?:\.\d+)?\b)/g)
    .filter(Boolean).map((text) => ({ text, color: /^(?:["'])/.test(text) ? "green" : /^(?:\/\/|#)/.test(text) ? "gray" : /^(?:const|let|function|return|if|else|async|await|export|import|from|class|def|true|false|null|None|\d)/.test(text) ? "magenta" : undefined }));
}

export function transcriptRows(lines: TranscriptLine[], columns: number): RenderRow[] {
  const rows: RenderRow[] = [];
  for (const line of lines) {
    const base: StyledSpan = { text: "", color: line.kind === "error" ? "red" : line.kind === "status" ? "yellow" : line.kind === "user" ? "cyan" : undefined, dim: line.kind === "action" };
    let fenced = false;
    const contents = cleanTerminalText(line.text).split("\n");
    for (let index = 0; index < contents.length; index += 1) {
      let content = contents[index]!;
      const fence = content.match(/^\s*```(.*)$/);
      let spans: StyledSpan[];
      if (fence) {
        fenced = !fenced;
        spans = [{ ...base, text: fenced ? `┌ ${fence[1] || "code"}` : "└", color: "gray" }];
      } else if (fenced) {
        const color = content.startsWith("+") ? "green" : content.startsWith("-") ? "red" : content.startsWith("@@") ? "cyan" : undefined;
        spans = [{ text: "│ ", color: "gray" }, ...(color ? [{ text: content, color }] : codeSpans(content))];
      } else {
        const heading = line.kind === "assistant" && /^#{1,6}\s+/.test(content);
        if (heading) content = content.replace(/^#{1,6}\s+/, "");
        const diff = line.kind !== "user" && /^(?:\+\+\+|---|@@|diff --git)/.test(content);
        spans = line.kind === "assistant" ? inlineMarkdown(content, { ...base, bold: heading, color: diff ? "cyan" : base.color }) : [{ ...base, text: content }];
      }
      if (index === 0) spans.unshift({ text: line.kind === "user" ? "Vous › " : line.kind === "assistant" ? "PinCode › " : line.kind === "action" ? "↳ " : line.kind === "error" ? "✗ " : "• ", bold: true, color: base.color, dim: base.dim });
      rows.push(...wrapSpans(spans, columns));
    }
    if (line.kind === "user" || line.kind === "assistant") rows.push({ spans: [] });
  }
  return rows;
}

export function pageRows(rows: RenderRow[], offset: number, height: number) {
  const safeHeight = Math.max(1, height);
  const safeOffset = Math.max(0, Math.min(offset, Math.max(0, rows.length - safeHeight)));
  const end = rows.length - safeOffset;
  const start = Math.max(0, end - safeHeight);
  return { rows: rows.slice(start, end), start, end, offset: safeOffset, total: rows.length };
}
