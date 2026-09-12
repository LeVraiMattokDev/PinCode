import React, { useCallback, useEffect, useState } from "react";
import { Box, Text, useApp, useInput } from "ink";
import TextInput from "ink-text-input";
import type { PinAiClient, PinAiModel } from "./client.js";
import { runAgent } from "./agent.js";
import { commandCompletions, commandHelp, completionDescription, effortLabels, effortSelection, modelSelection, modelsText } from "./commands.js";
import type { PermissionMode } from "./permissions.js";
import { listSessions, loadSession, resetSession, resumeSession, saveSession, type Session } from "./session.js";
import { runProcess } from "./process.js";

type Props = { client: PinAiClient; workspace: string; initialMode: PermissionMode };
type Line = { kind: "user" | "assistant" | "status" | "error"; text: string };

export function App({ client, workspace, initialMode }: Props) {
  const { exit } = useApp();
  const [session, setSession] = useState<Session | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState(initialMode);
  const [confirmation, setConfirmation] = useState<{ question: string; resolve: (answer: boolean) => void } | null>(null);
  const [controller, setController] = useState<AbortController | null>(null);
  const [modelsCache, setModelsCache] = useState<PinAiModel[]>([]);
  const [completionIndex, setCompletionIndex] = useState(0);
  const [activity, setActivity] = useState("");
  const [activityTick, setActivityTick] = useState(0);
  const completions = commandCompletions(input, modelsCache);
  const completionStart = Math.max(0, completionIndex - 5);
  const visibleCompletions = completions.slice(completionStart, completionStart + 6);

  useEffect(() => { void loadSession(workspace).then(setSession); }, [workspace]);
  useEffect(() => { setCompletionIndex(0); }, [input]);
  useEffect(() => {
    if (!busy) return;
    const startedAt = Date.now();
    setActivityTick(0);
    const timer = setInterval(() => setActivityTick(Date.now() - startedAt), 120);
    return () => clearInterval(timer);
  }, [busy]);
  useEffect(() => {
    let active = true;
    void client.models()
      .then((models) => {
        if (!active) return;
        setModelsCache(models);
      })
      .catch((error) => {
        if (!active) return;
        const message = error instanceof Error ? error.message : "Impossible de charger les modèles.";
        setLines((current) => current.some((line) => line.kind === "error" && line.text === message)
          ? current
          : [...current, { kind: "error", text: message }]);
      });
    return () => { active = false; };
  }, [client]);

  useInput((key, info) => {
    if ((info.downArrow || info.upArrow) && !busy && !confirmation && visibleCompletions.length > 0) {
      setCompletionIndex((current) => (current + (info.downArrow ? 1 : -1) + completions.length) % completions.length);
      return;
    }
    if (info.tab && !busy && !confirmation && visibleCompletions.length > 0) {
      setInput(completions[completionIndex] ?? completions[0] ?? input);
      return;
    }
    if (info.ctrl && key === "c") {
      if (busy) {
        confirmation?.resolve(false);
        setConfirmation(null);
        controller?.abort();
        setActivity("");
        setLines((current) => [...current.filter((line) => line.kind !== "status"), { kind: "status", text: "Génération arrêtée." }]);
      }
      else exit();
    }
    if (confirmation && ["y", "o"].includes(key.toLowerCase())) { confirmation.resolve(true); setConfirmation(null); }
    if (confirmation && ["n"].includes(key.toLowerCase())) { confirmation.resolve(false); setConfirmation(null); }
    if (confirmation && info.return) { confirmation.resolve(false); setConfirmation(null); }
  });

  const confirm = useCallback((question: string) => new Promise<boolean>((resolve) => setConfirmation({ question, resolve })), []);

  async function submit(value: string) {
    const prompt = value.trim();
    if (!prompt || busy || !session) return;
    setInput("");
    if (prompt === "/quit" || prompt === "/exit") return exit();
    if (prompt === "/new") {
      await saveSession(session);
      const next = { ...await resetSession(workspace), assistantId: session.assistantId, assistantName: session.assistantName, effort: session.effort };
      await saveSession(next); setSession(next); setLines([]); return;
    }
    if (prompt === "/sessions" || prompt.startsWith("/resume ") || prompt === "/diff") {
      setBusy(true);
      try {
        if (prompt === "/diff") {
          const result = await runProcess("git", ["diff", "--no-ext-diff", "--no-textconv", "HEAD", "--", ".", ":(exclude).env*", ":(exclude)*.pem", ":(exclude)*.key"], { cwd: workspace, timeoutMs: 15_000 });
          setLines((current) => [...current, { kind: "assistant", text: result.code === 0 ? result.stdout || "Aucune modification suivie par Git." : result.stderr }]);
        } else if (prompt === "/sessions") {
          await saveSession(session);
          const sessions = await listSessions(workspace);
          setLines((current) => [...current, { kind: "assistant", text: sessions.slice(0, 30).map((entry) => `${entry.id.slice(0, 8)} · ${entry.updatedAt.slice(0, 16)} · ${entry.messages.find((message) => message.role === "user")?.content.replace(/\s+/g, " ").slice(0, 80) || "Nouvelle session"}`).join("\n") + "\n/resume <identifiant> pour reprendre." }]);
        } else {
          await saveSession(session);
          const next = await resumeSession(workspace, prompt.slice(8).trim());
          setSession(next);
          setLines([{ kind: "status", text: `Session reprise · ${next.messages.length} messages · ${next.assistantName ?? "choisissez un modèle avec /model"}` }]);
        }
      } catch (error) { setLines((current) => [...current, { kind: "error", text: error instanceof Error ? error.message : "Action impossible." }]); }
      finally { setBusy(false); }
      return;
    }
    if (prompt === "/help" || prompt === "/commands") { setLines((current) => [...current, { kind: "assistant", text: commandHelp }]); return; }
    if (prompt === "/clear") { clearTerminal(); setLines([]); return; }
    if (prompt === "/status") {
      setLines((current) => [...current, { kind: "status", text: `Projet : ${workspace}\nModèle : ${session.assistantName ?? "À sélectionner avec /model"}\nEffort : ${effortLabels[session.effort ?? "medium"]}\nMode : ${mode}` }]);
      return;
    }
    if (prompt === "/whoami") {
      setActivity("Lecture du compte PinAI"); setBusy(true);
      try {
        const profile = await client.profile();
        setLines((current) => [...current, { kind: "status", text: `Connecté : ${profile.name || profile.email} <${profile.email}>` }]);
      } catch (error) {
        setLines((current) => [...current, { kind: "error", text: error instanceof Error ? error.message : "Compte PinAI inaccessible." }]);
      } finally { setBusy(false); setActivity(""); }
      return;
    }
    if (prompt === "/model" || prompt.startsWith("/model ")) {
      setActivity("Chargement des modèles disponibles"); setBusy(true);
      try {
        const models = await client.models();
        setModelsCache(models);
        if (!models.length) throw new Error("Aucun modèle n'est actuellement disponible avec votre forfait.");
        const query = prompt.slice("/model".length).trim();
        if (!query) {
          setLines((current) => [...current, { kind: "assistant", text: modelsText(models, session.assistantId ?? null) }]);
        } else {
          const selected = modelSelection(models, query);
          if (selected === undefined) throw new Error("Modèle introuvable ou indisponible avec votre forfait. Lancez /model pour voir la liste.");
          const next = { ...session, assistantId: selected.id, assistantName: selected.name };
          await saveSession(next);
          setSession(next);
          setLines((current) => [...current, { kind: "status", text: `Modèle : ${selected.name}` }]);
        }
      } catch (error) {
        setLines((current) => [...current, { kind: "error", text: error instanceof Error ? error.message : "Impossible de charger les modèles." }]);
      } finally { setBusy(false); setActivity(""); }
      return;
    }
    if (prompt === "/effort" || prompt.startsWith("/effort ")) {
      const query = prompt.slice("/effort".length).trim();
      if (!query) {
        setLines((current) => [...current, { kind: "assistant", text: `Effort actuel : ${effortLabels[session.effort ?? "medium"]}\nChoix : rapide, équilibré, approfondi ou auto.` }]);
        return;
      }
      const effort = effortSelection(query);
      if (!effort) { setLines((current) => [...current, { kind: "error", text: "Effort inconnu. Choix : rapide, équilibré, approfondi ou auto." }]); return; }
      const next = { ...session, effort };
      await saveSession(next);
      setSession(next);
      setLines((current) => [...current, { kind: "status", text: `Effort : ${effortLabels[effort]}` }]);
      return;
    }
    if (prompt.startsWith("/mode ")) {
      const next = prompt.slice(6) as PermissionMode;
      if (["read-only", "workspace", "autonomous"].includes(next)) { setMode(next); setLines((current) => [...current, { kind: "status", text: `Mode : ${next}` }]); }
      else setLines((current) => [...current, { kind: "error", text: "Modes : read-only, workspace, autonomous" }]);
      return;
    }
    const planning = prompt.startsWith("/plan ");
    if (prompt.startsWith("/") && !planning) {
      setLines((current) => [...current, { kind: "error", text: "Commande inconnue ou incomplète. Consultez /help." }]); return;
    }
    if (!session.assistantId) {
      setInput(prompt);
      setLines((current) => [...current, { kind: "status", text: "Choisissez votre modèle avec /model <nom ou numéro>. Votre demande est conservée dans la saisie." }]); return;
    }
    const abort = new AbortController();
    setController(abort); setActivity("PinCode analyse la demande"); setBusy(true); setLines((current) => [...current, { kind: "user", text: prompt }]);
    try {
      const result = await runAgent(client, session, planning ? `Prépare un plan pour cette demande, sans modifier de fichier ni exécuter de commande de modification : ${prompt.slice(6)}` : prompt, workspace, planning ? "read-only" : mode, {
        confirm,
        activity: setActivity,
        event: (text) => setLines((current) => [...current, { kind: "status", text }]),
      }, abort.signal);
      setLines((current) => [...current, { kind: "assistant", text: result.message }]);
    } catch (error) {
      if (abort.signal.aborted) return;
      setLines((current) => [...current.filter((line) => line.kind !== "status"), { kind: "error", text: error instanceof Error ? error.message : "Une erreur est survenue." }]);
    } finally { setBusy(false); setController(null); setActivity(""); }
  }

  function submitOrComplete(value: string) {
    if (["/model", "/effort"].includes(value.trim())) { void submit(value); return; }
    const selected = completions[completionIndex] ?? completions[0];
    if (selected && value.trim() !== selected.trim()) {
      setInput(selected);
      return;
    }
    void submit(value);
  }

  return (
    <Box flexDirection="column" paddingX={1}>
      <Box borderStyle="round" borderColor="#dc6645" paddingX={1} justifyContent="space-between">
        <Text bold color="#dc6645">PinCode</Text><Text dimColor>{session?.assistantName ?? "Choisir avec /model"} · {effortLabels[session?.effort ?? "medium"]} · {mode}</Text>
      </Box>
      <Box flexDirection="column" marginY={1}>
        {lines.slice(-30).map((line, index) => <Text key={`${index}-${line.kind}`} color={line.kind === "error" ? "red" : line.kind === "status" ? "yellow" : line.kind === "user" ? "cyan" : undefined}><Text bold>{line.kind === "user" ? "Vous › " : line.kind === "assistant" ? "PinCode › " : ""}</Text>{line.text}</Text>)}
      </Box>
      {confirmation ? <Box borderStyle="round" borderColor="yellow" paddingX={1}><Text>{confirmation.question} </Text><Text bold>[o/N]</Text></Box> : (
        <>
          <Box borderStyle="round" borderColor={busy ? "yellow" : "gray"} paddingX={1}>
            <Text color="#dc6645">› </Text><TextInput value={input} onChange={setInput} onSubmit={submitOrComplete} focus={!busy} placeholder={busy ? "PinCode travaille… Ctrl+C pour arrêter" : "Demandez une modification…"} />
          </Box>
          {busy ? <Text color="yellow">{["·", "•", "●", "•"][Math.floor(activityTick / 120) % 4]} {activity || "PinCode travaille"} · {formatDuration(activityTick)}</Text> : null}
          {!busy && visibleCompletions.length > 0 ? (
            <Box flexDirection="column" borderStyle="round" borderColor="gray" paddingX={1}>
              {visibleCompletions.map((completion, index) => (
                <Text key={completion} color={index + completionStart === completionIndex ? "cyan" : undefined}>
                  {index + completionStart === completionIndex ? "› " : "  "}<Text bold={index + completionStart === completionIndex}>{completion.trim()}</Text><Text dimColor>  {completionDescription(completion)}</Text>
                </Text>
              ))}
              <Text dimColor>↑↓ choisir · Tab compléter · Entrée exécuter</Text>
            </Box>
          ) : null}
        </>
      )}
      <Text dimColor>/model choisir · /effort régler · /help commandes · /new nouvelle session · Ctrl+C arrêter</Text>
    </Box>
  );
}

function formatDuration(milliseconds: number) {
  const seconds = Math.floor(milliseconds / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function clearTerminal() {
  if (process.stdout.isTTY) process.stdout.write("\u001B[2J\u001B[3J\u001B[H");
}
