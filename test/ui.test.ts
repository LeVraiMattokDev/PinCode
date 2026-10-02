import assert from "node:assert/strict";
import { test } from "node:test";
import { editInput, editorState, rememberPrompt } from "../src/ui-editor.js";
import { cleanTerminalText, messagesToLines, pageRows, promptHistory, transcriptRows, wrapSpans } from "../src/ui-transcript.js";

test("un collage multiligne entre les marqueurs ne soumet jamais la demande", () => {
  let state = editorState("Bonjour ");
  for (const [text, key] of [["[200~", {}], ["première\r\ndeuxième", {}], ["\r", { return: true }], ["troisième", {}], ["[201~", {}]] as const) {
    const result = editInput(state, text, key, [], 1000);
    assert.equal(result.submit, undefined);
    state = result.state;
  }
  assert.equal(state.value, "Bonjour première\ndeuxième\ntroisième");
  assert.equal(state.pasting, false);
  assert.equal(editInput(state, "\r", { return: true }, [], 1100).submit, state.value);
});

test("un collage sans marqueurs conserve les retours fragmentés dans le brouillon", () => {
  const pasted = editInput(editorState(), "a\r\nb", {}, [], 1000);
  const trailing = editInput(pasted.state, "\r", { return: true }, [], 1010);
  assert.equal(trailing.submit, undefined);
  assert.equal(trailing.state.value, "a\nb\n");
  assert.equal(editInput(trailing.state, "\r", { return: true }, [], 1200).submit, "a\nb\n");
});

test("les raccourcis multiligne et le curseur préservent le contenu", () => {
  let state = editorState("ab");
  state = editInput(state, "", { leftArrow: true }, []).state;
  state = editInput(state, "\r", { return: true, shift: true }, []).state;
  assert.equal(state.value, "a\nb");
  assert.equal(state.cursor, 2);
  state = editInput(state, "", { upArrow: true }, ["ancienne"]).state;
  assert.equal(state.cursor, 0);
  state = editInput(state, "", { downArrow: true }, ["ancienne"]).state;
  assert.equal(state.cursor, 2);
  const emoji = editInput(editorState("a😀"), "", { backspace: true }, []).state;
  assert.equal(emoji.value, "a");
  const continuation = editInput(editorState("ligne\\"), "\r", { return: true }, []);
  assert.equal(continuation.state.value, "ligne\n");
  assert.equal(continuation.submit, undefined);
});

test("le rappel restitue le brouillon après les demandes précédentes", () => {
  let state = editorState("brouillon");
  state = editInput(state, "", { upArrow: true }, ["première", "deuxième"]).state;
  assert.equal(state.value, "deuxième");
  state = editInput(state, "", { upArrow: true }, ["première", "deuxième"]).state;
  assert.equal(state.value, "première");
  state = editInput(state, "", { downArrow: true }, ["première", "deuxième"]).state;
  state = editInput(state, "", { downArrow: true }, ["première", "deuxième"]).state;
  assert.equal(state.value, "brouillon");
  assert.deepEqual(rememberPrompt(["première", "deuxième"], "première"), ["deuxième", "première"]);
});

test("la reprise rend les réponses et actions sans exposer le JSON du protocole", () => {
  const messages = [
    { role: "user" as const, content: "Crée le fichier" },
    { role: "assistant" as const, content: JSON.stringify({ type: "tool", tool: "write_file", arguments: { path: "src/main.ts", content: "body" } }) },
    { role: "user" as const, content: "Résultat de l'outil write_file :\nÉcrit" },
    { role: "user" as const, content: "Réponse invalide : recommence" },
    { role: "assistant" as const, content: JSON.stringify({ type: "final", message: "**Terminé**\n`src/main.ts`" }) },
  ];
  const lines = messagesToLines(messages);
  assert.deepEqual(lines.map((line) => line.kind), ["user", "action", "action", "assistant"]);
  assert.equal(lines[1]?.text, "write_file · src/main.ts");
  assert.equal(lines[3]?.text, "**Terminé**\n`src/main.ts`");
  assert.deepEqual(promptHistory(messages), ["Crée le fichier"]);
});

test("le défilement permet de retrouver chaque ligne même dans une longue réponse", () => {
  const rows = transcriptRows([{ kind: "assistant", text: Array.from({ length: 150 }, (_, index) => `Ligne ${index}`).join("\n") }], 80);
  const end = pageRows(rows, 0, 10);
  assert.equal(end.end, rows.length);
  const start = pageRows(rows, 10000, 10);
  assert.equal(start.start, 0);
  assert.match(start.rows[0]!.spans.map((span) => span.text).join(""), /Ligne 0/);
  assert.equal(pageRows(rows, -10, 10).offset, 0);
  assert.deepEqual(wrapSpans([{ text: "你好abc" }], 4).map((row) => row.spans.map((span) => span.text).join("")), ["你好", "abc"]);
});

test("le Markdown et les diffs ont un style lisible et les contrôles terminaux sont retirés", () => {
  const rows = transcriptRows([{ kind: "assistant", text: "## Résultat\n**gras** et `code`\n```diff\n-old\n+new\n```" }], 80);
  assert.ok(rows.flatMap((row) => row.spans).some((span) => span.text === "gras" && span.bold));
  assert.ok(rows.flatMap((row) => row.spans).some((span) => span.text === "+new" && span.color === "green"));
  assert.ok(rows.flatMap((row) => row.spans).some((span) => span.text === "-old" && span.color === "red"));
  assert.equal(cleanTerminalText("safe\u001b[2J\u001b]0;danger\u0007text"), "safetext");
});


test("les erreurs des outils OpenCode ne deviennent pas des consignes dans le rappel", () => {
  const messages = [
    { role: "user" as const, content: "Corrige le projet" },
    { role: "user" as const, content: "Échec de l'outil run_command :\nAccès refusé" },
  ];
  assert.deepEqual(promptHistory(messages), ["Corrige le projet"]);
  assert.equal(messagesToLines(messages)[1]?.kind, "error");
});
