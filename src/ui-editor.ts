export type EditorState = { value: string; cursor: number; pasting: boolean; historyIndex: number | null; recalledDraft: string; pasteUntil: number };
export type EditorKey = Partial<Record<"upArrow" | "downArrow" | "leftArrow" | "rightArrow" | "home" | "end" | "return" | "escape" | "ctrl" | "shift" | "tab" | "backspace" | "delete" | "meta", boolean>>;
export const editorState = (value = ""): EditorState => ({ value, cursor: value.length, pasting: false, historyIndex: null, recalledDraft: "", pasteUntil: 0 });

export function normalizePaste(value: string) {
  return value.replace(/\r\n?/g, "\n").replace(/\t/g, "  ")
    // eslint-disable-next-line no-control-regex -- Strip actual terminal control bytes from pasted content.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

function previousPosition(value: string, cursor: number) {
  return cursor - ([...value.slice(0, cursor)].at(-1)?.length ?? 0);
}
function nextPosition(value: string, cursor: number) {
  return cursor + ([...value.slice(cursor)][0]?.length ?? 0);
}
function insert(state: EditorState, value: string): EditorState {
  return { ...state, value: state.value.slice(0, state.cursor) + value + state.value.slice(state.cursor), cursor: state.cursor + value.length, historyIndex: null };
}

/** Pure editor transitions make pasted newlines impossible to treat as submits. */
export function editInput(state: EditorState, input: string, key: EditorKey, history: string[], now = Date.now()): { state: EditorState; submit?: string } {
  const marker = input.startsWith("\u001b") ? input.slice(1) : input;
  if (marker === "[200~") return { state: { ...state, pasting: true } };
  if (marker === "[201~") return { state: { ...state, pasting: false, pasteUntil: 0 } };
  if (state.pasting) {
    const text = key.return ? "\n" : key.tab ? "  " : input;
    return { state: insert(state, normalizePaste(text)) };
  }
  if (key.return) {
    if (key.shift || key.meta || now < state.pasteUntil) return { state: insert(state, "\n") };
    // A trailing backslash is a portable continuation key on older terminals.
    if (state.cursor === state.value.length && state.value.endsWith("\\")) {
      return { state: insert({ ...state, value: state.value.slice(0, -1), cursor: state.cursor - 1 }, "\n") };
    }
    return { state, submit: state.value };
  }
  if (key.ctrl && input === "j" || input === "\n") return { state: insert(state, "\n") };
  if (key.leftArrow) return { state: { ...state, cursor: previousPosition(state.value, state.cursor) } };
  if (key.rightArrow) return { state: { ...state, cursor: nextPosition(state.value, state.cursor) } };
  const lineStart = state.value.lastIndexOf("\n", state.cursor - 1) + 1;
  const nextNewline = state.value.indexOf("\n", state.cursor);
  const lineEnd = nextNewline < 0 ? state.value.length : nextNewline;
  if (key.home || key.ctrl && input === "a") return { state: { ...state, cursor: lineStart } };
  if (key.end || key.ctrl && input === "e") return { state: { ...state, cursor: lineEnd } };
  if (key.ctrl && input === "u") return { state: { ...state, value: state.value.slice(0, lineStart) + state.value.slice(state.cursor), cursor: lineStart, historyIndex: null } };
  if (key.ctrl && input === "k") return { state: { ...state, value: state.value.slice(0, state.cursor) + state.value.slice(lineEnd), historyIndex: null } };
  if (key.ctrl && input === "d") return { state: { ...state, value: state.value.slice(0, state.cursor) + state.value.slice(nextPosition(state.value, state.cursor)), historyIndex: null } };
  if (key.backspace || (key.delete && (input === "\u007f" || !input))) {
    const before = previousPosition(state.value, state.cursor);
    return { state: { ...state, value: state.value.slice(0, before) + state.value.slice(state.cursor), cursor: before, historyIndex: null } };
  }
  if (key.delete) return { state: { ...state, value: state.value.slice(0, state.cursor) + state.value.slice(nextPosition(state.value, state.cursor)), historyIndex: null } };
  if (key.upArrow || key.downArrow) {
    const step = key.upArrow ? -1 : 1;
    // Move within multiline text before moving into prompt history.
    if (state.historyIndex === null && !key.ctrl && (step < 0 ? lineStart > 0 : lineEnd < state.value.length)) {
      const column = state.cursor - lineStart;
      const targetStart = step < 0 ? state.value.lastIndexOf("\n", lineStart - 2) + 1 : lineEnd + 1;
      const targetBreak = state.value.indexOf("\n", targetStart);
      return { state: { ...state, cursor: Math.min(targetStart + column, targetBreak < 0 ? state.value.length : targetBreak) } };
    }
    if (!history.length) return { state };
    const index = Math.max(0, Math.min(history.length, (state.historyIndex ?? history.length) + step));
    const recalledDraft = state.historyIndex === null ? state.value : state.recalledDraft;
    const value = index === history.length ? recalledDraft : history[index]!;
    return { state: { ...state, value, cursor: value.length, historyIndex: index === history.length ? null : index, recalledDraft } };
  }
  if (key.ctrl || key.escape || key.meta) return { state };
  if (key.tab) return { state: insert(state, "  ") };
  const text = normalizePaste(input);
  return { state: { ...insert(state, text), pasteUntil: text.length > 1 ? now + 80 : state.pasteUntil } };
}

export function rememberPrompt(history: string[], prompt: string) {
  return [...history.filter((previous) => previous !== prompt), prompt].slice(-200);
}
