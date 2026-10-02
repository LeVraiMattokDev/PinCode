import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Text, useApp, useInput, useStdout } from "ink";
import type { PinAiClient, PinAiModel } from "./client.js";
import { runAgent } from "./opencode/agent.js";
import { taskDetails, taskReportDetails, type AgentProgress } from "./opencode/progress.js";
import { withAbort } from "./deadline.js";
import { VERSION } from "./version.js";
import { basename } from "node:path";
import { commandCompletions, commandHelp, completionDescription, effortLabels, effortSelection, modelSelection, modelsText } from "./commands.js";
import type { PermissionMode } from "./permissions.js";
import { forkSession, listSessions, loadSession, resetSession, resumeSession, saveSession, sessionTitle, SessionConflictError, type Session } from "./session.js";
import { runProcess } from "./process.js";
import { gitSecretExclusions } from "./workspace.js";
import { previewChanges, undoChanges } from "./changes.js";
import { editInput, editorState, rememberPrompt, type EditorState } from "./ui-editor.js";
import { cleanTerminalText, messagesToLines, pageRows, promptHistory, transcriptRows, wrapSpans, type RenderRow, type TranscriptLine } from "./ui-transcript.js";

const defaultStorage = { forkSession, listSessions, loadSession, resetSession, resumeSession, saveSession };
type Props = { client: PinAiClient; workspace: string; initialMode: PermissionMode; onMcp?: () => Promise<string>; storage?: typeof defaultStorage; diagnosticsEnabled?: boolean; agent?: typeof runAgent };
type Confirmation = { question: string; resolve: (answer: boolean) => void };

export function App({ client, workspace, initialMode, onMcp, storage = defaultStorage, diagnosticsEnabled = true, agent = runAgent }: Props) {
  const { forkSession, listSessions, loadSession, resetSession, resumeSession, saveSession } = storage;
  const { exit } = useApp();
  const { stdout } = useStdout();
  const [size, setSize] = useState({ columns: stdout.columns || 90, rows: stdout.rows || 32 });
  const [session, setSession] = useState<Session | null>(null);
  const sessionRef = useRef<Session | null>(null);
  const [lines, setLines] = useState<TranscriptLine[]>([]);
  const [editor, setEditor] = useState(() => editorState());
  const editorRef = useRef(editor);
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [busy, setBusyState] = useState(false);
  const busyRef = useRef(false);
  const [mode, setMode] = useState(initialMode);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const confirmationRef = useRef<Confirmation | null>(null);
  const controller = useRef<AbortController | null>(null);
  const [modelsCache, setModelsCache] = useState<PinAiModel[]>([]);
  const [completionIndex, setCompletionIndex] = useState(0);
  const [progress, setProgress] = useState<AgentProgress | null>(null);
  const paletteDraft = useRef<string | null>(null);
  const [activity, setActivity] = useState("");
  const [activityTick, setActivityTick] = useState(0);
  const [remainingPercent, setRemainingPercent] = useState<number | null>(null);
  const [scrollOffset, setScrollOffset] = useState(0);
  const pendingPrompt = useRef("");
  const recoveredSessions = useRef(new WeakMap<Session, Promise<Session>>());
  const completions = commandCompletions(editor.value, modelsCache);
  const completionStart = Math.max(0, completionIndex - 3);
  const visibleCompletions = completions.slice(completionStart, completionStart + 4);
  const columns = Math.max(12, size.columns - 4);
  const inputRows = useMemo(() => editorRows(editor, columns - 4), [editor, columns]);
  const conversation = useMemo(() => transcriptRows(lines, columns), [lines, columns]);
  const visibleTask = progress?.task ?? session?.activeTask ?? session?.savedPlan?.task ?? session?.lastTask?.task;
  const taskPanel = Boolean(visibleTask && size.rows >= 24);
  const pageHeight = Math.max(3, size.rows - (busy ? 1 : Math.min(inputRows.rows.length, 5)) - 12 - (busy ? 1 : 0) - (taskPanel ? 2 : 0) - (!busy && visibleCompletions.length ? visibleCompletions.length + 3 : 0));
  const page = pageRows(conversation, scrollOffset, pageHeight);

  const append = useCallback((kind: TranscriptLine["kind"], text: string) => setLines((current) => [...current, { kind, text }]), []);
  const setBusy = (value: boolean) => { busyRef.current = value; setBusyState(value); };
  const clearDraftTimer = () => { if (draftTimer.current) clearTimeout(draftTimer.current); draftTimer.current = null; };

  function installSession(next: Session, notice?: string) {
    clearDraftTimer(); sessionRef.current = next; setSession(next); setProgress(null); paletteDraft.current = null;
    const editor = editorState(typeof next.draft === "string" ? next.draft : "");
    editorRef.current = editor; setEditor(editor);
    setLines([...messagesToLines(next.messages), ...taskStatusLines(next), ...(notice ? [{ kind: "status" as const, text: notice }] : []), { kind: "status", text: diagnosticsEnabled ? "Diagnostics activés : consignes et erreurs filtrées transmises à PinAI. Réglage : pincode privacy." : "Diagnostics détaillés désactivés. Réglage : pincode privacy." }]);
    setScrollOffset(0);
  }

  async function persist(current: Session): Promise<Session> {
    const replacement = recoveredSessions.current.get(current);
    if (replacement) return replacement;
    try { await saveSession(current); return current; }
    catch (error) {
      if (!(error instanceof SessionConflictError)) throw error;
      let recovery = recoveredSessions.current.get(current);
      if (!recovery) {
        recovery = forkSession(current).then(async (fork) => {
          // Keystrokes/settings may have arrived while the first archive write was pending.
          const recovered = { ...structuredClone(current), id: fork.id, revision: fork.revision, createdAt: fork.createdAt, updatedAt: fork.updatedAt, title: fork.title };
          if (sessionRef.current === current) { recovered.draft = editorRef.current.value; sessionRef.current = recovered; setSession(recovered); }
          await saveSession(recovered);
          append("status", `Une autre fenêtre a modifié la session. Votre travail et votre brouillon sont conservés dans la copie ${recovered.id.slice(0, 8)}. L'autre version reste disponible avec /sessions.`);
          return recovered;
        }).catch((failure) => { recoveredSessions.current.delete(current); throw failure; });
        recoveredSessions.current.set(current, recovery);
      }
      return recovery;
    }
  }

  function changeEditor(next: EditorState, autosave = true) {
    const changed = editorRef.current.value !== next.value;
    editorRef.current = next; setEditor(next);
    if (!changed) return;
    setCompletionIndex(0);
    const current = sessionRef.current;
    if (current) current.draft = paletteDraft.current ?? next.value;
    clearDraftTimer();
    if (autosave && current && !busyRef.current) draftTimer.current = setTimeout(() => {
      draftTimer.current = null;
      void persist(current).catch((error) => append("error", errorText(error)));
    }, 500);
  }

  useEffect(() => {
    let mounted = true;
    void loadSession(workspace).then((next) => {
      if (mounted) installSession(next, next.messages.length ? `Session reprise · ${sessionTitle(next)} · ${next.id.slice(0, 8)}` : undefined);
    }).catch((error) => { if (mounted) append("error", `${errorText(error)} Utilisez /new pour commencer une nouvelle session.`); });
    return () => {
      mounted = false; clearDraftTimer();
      controller.current?.abort(new Error("Interface fermée."));
      confirmationRef.current?.resolve(false); confirmationRef.current = null;
    };
  }, [workspace]);
  useEffect(() => {
    const resize = () => setSize({ columns: stdout.columns || 90, rows: stdout.rows || 32 });
    stdout.on("resize", resize);
    if (stdout.isTTY) stdout.write("\u001b[?2004h");
    return () => { stdout.off("resize", resize); if (stdout.isTTY) stdout.write("\u001b[?2004l"); };
  }, [stdout]);
  useEffect(() => {
    if (!busy) return;
    const startedAt = Date.now(); setActivityTick(0);
    const timer = setInterval(() => setActivityTick(Date.now() - startedAt), 150);
    return () => clearInterval(timer);
  }, [busy]);
  useEffect(() => {
    let mounted = true;
    const abort = new AbortController();
    void client.models(abort.signal).then((models) => { if (mounted) setModelsCache(models); })
      .catch((error) => { if (mounted) append("error", errorText(error)); });
    return () => { mounted = false; abort.abort(new Error("Interface fermée.")); };
  }, [client, append]);

  const confirm = useCallback((question: string) => new Promise<boolean>((resolve) => {
    append("status", `Confirmation requise\n${question}`);
    const next = { question, resolve }; confirmationRef.current = next; setConfirmation(next);
  }), [append]);
  function answerConfirmation(answer: boolean) {
    confirmationRef.current?.resolve(answer); confirmationRef.current = null; setConfirmation(null);
  }

  async function quit() {
    if (busyRef.current) return;
    setBusy(true); clearDraftTimer();
    try { if (sessionRef.current) await persist(sessionRef.current); exit(); }
    catch (error) { append("error", `Brouillon non sauvegardé : ${errorText(error)}`); setBusy(false); }
  }

  useInput((input, key) => {
    if (key.eventType === "release") return;
    if (["[200~", "[201~", "\u001b[200~", "\u001b[201~"].includes(input) || editorRef.current.pasting) {
      const next = editInput(editorRef.current, input, key, []).state;
      // Pasted content must never answer an approval or stop a running task.
      changeEditor(busyRef.current || confirmationRef.current ? { ...editorRef.current, pasting: next.pasting } : next);
      return;
    }
    if (key.ctrl && input === "c") {
      if (busyRef.current) { answerConfirmation(false); controller.current?.abort(); setActivity("Arrêt demandé…"); }
      else void quit();
      return;
    }
    if (key.pageUp || key.pageDown) {
      setScrollOffset((offset) => Math.max(0, Math.min(Math.max(0, conversation.length - pageHeight), offset + (key.pageUp ? pageHeight - 1 : -pageHeight + 1))));
      return;
    }
    if (key.ctrl && key.home) { setScrollOffset(Math.max(0, conversation.length - pageHeight)); return; }
    if (key.ctrl && key.end) { setScrollOffset(0); return; }
    if (confirmationRef.current) {
      if (["y", "o"].includes(input.toLowerCase())) answerConfirmation(true);
      else if (input.toLowerCase() === "n" || key.return || key.escape) answerConfirmation(false);
      return;
    }
    if (key.escape && busyRef.current) { controller.current?.abort(new Error("Arrêt demandé.")); setActivity("Arrêt demandé…"); return; }
    if (busyRef.current) return;
    if (key.ctrl && input === "p") {
      if (paletteDraft.current === null) { paletteDraft.current = editorRef.current.value; changeEditor(editorState("/")); }
      else { changeEditor(editorState(paletteDraft.current)); paletteDraft.current = null; }
      return;
    }
    if (key.escape && paletteDraft.current !== null) { changeEditor(editorState(paletteDraft.current)); paletteDraft.current = null; return; }
    if ((key.upArrow || key.downArrow) && visibleCompletions.length > 0) {
      setCompletionIndex((current) => (current + (key.downArrow ? 1 : -1) + completions.length) % completions.length); return;
    }
    if (key.tab && visibleCompletions.length > 0) { changeEditor(editorState(completions[completionIndex] ?? completions[0] ?? editorRef.current.value)); return; }
    if (key.return && !key.shift && !key.meta && Date.now() >= editorRef.current.pasteUntil && visibleCompletions.length > 0) {
      const chosen = completions[completionIndex] ?? completions[0]!;
      if (chosen.trim() !== editorRef.current.value.trim()) {
        if (["/plan ", "/resume ", "/rename ", "/mode ", "/effort "].includes(chosen)) changeEditor(editorState(chosen));
        else void submit(chosen.trim());
        return;
      }
    }
    const result = editInput(editorRef.current, input, key, sessionRef.current?.promptHistory ?? promptHistory(sessionRef.current?.messages ?? []));
    changeEditor(result.state);
    if (result.submit !== undefined) void submit(result.submit);
  });

  async function submit(value: string) {
    const prompt = value.trim();
    if (!prompt || busyRef.current) return;
    setScrollOffset(0);
    if (prompt === "/quit" || prompt === "/exit") { if (paletteDraft.current !== null) changeEditor(editorState(paletteDraft.current), false); await quit(); return; }
    let current = sessionRef.current;
    if (!current && prompt !== "/new") { append("status", "La session n'est pas disponible. Utilisez /new pour commencer."); return; }
    const planning = prompt.startsWith("/plan ");
    const continuing = prompt === "/continue" || prompt.startsWith("/continue ");
    const building = prompt === "/build" || prompt.startsWith("/build ");
    const agentPrompt = !prompt.startsWith("/") || planning || continuing || building;
    if (building && current?.activeTask?.kind === "plan") { append("status", "Le plan est encore en préparation. Utilisez /continue pour le terminer avant /build."); return; }
    if (building && !current?.savedPlan) { append("status", "Aucun plan prêt. Utilisez /plan <demande> pour en préparer un."); return; }
    if (building && mode === "read-only") { append("status", "Le mode read-only interdit l'exécution du plan. Choisissez /mode workspace, puis /build."); return; }
    if (continuing && !current?.activeTask) { append("status", "Aucune tâche interrompue à reprendre. Consultez /task ou envoyez une nouvelle demande."); return; }
    if (agentPrompt && !current?.assistantId) {
      pendingPrompt.current = value;
      append("status", "Choisissez votre modèle avec /model <nom ou numéro>. Votre demande est conservée dans la saisie."); return;
    }
    const returnDraft = paletteDraft.current;
    clearDraftTimer(); setBusy(true); setScrollOffset(0); paletteDraft.current = null;
    const abort = new AbortController(); controller.current = abort;
    const invoke = <T,>(operation: Promise<T>) => withAbort(operation, abort.signal);
    if (current) current.promptHistory = rememberPrompt(current.promptHistory ?? promptHistory(current.messages), value);
    changeEditor(editorState(), false);
    if (!agentPrompt && current && returnDraft !== null) current.draft = returnDraft;
    try {
      if (prompt === "/new") {
        if (current) await persist(current);
        const next = await resetSession(workspace);
        if (current) { next.assistantId = current.assistantId; next.assistantName = current.assistantName; next.effort = current.effort; }
        await saveSession(next); installSession(next, "Nouvelle session."); return;
      }
      if (!current) return;
      if (prompt === "/clear") { clearTerminal(); setLines([]); return; }
      if (prompt === "/history") { setLines([...messagesToLines(current.messages), ...taskStatusLines(current)]); return; }
      if (prompt === "/help" || prompt === "/commands") { append("assistant", commandHelp); return; }
      if (prompt === "/plan") {
        append("status", current.activeTask?.kind === "plan" ? `${taskDetails(current.activeTask)}\n\n/continue pour terminer la préparation.`
          : current.savedPlan ? `${taskReportDetails(current.savedPlan)}\n\n/build pour exécuter ce plan avec les permissions actuelles.` : "Aucun plan prêt. Utilisez /plan <demande>."); return;
      }
      if (prompt === "/task") {
        append("status", current.activeTask ? taskDetails(current.activeTask) : current.lastTask ? taskReportDetails(current.lastTask) : progress ? taskDetails(progress.task) : "Aucune tâche enregistrée dans cette session."); return;
      }
      if (prompt === "/status") {
        append("status", `Projet : ${workspace}\nSession : ${sessionTitle(current)} · ${current.id.slice(0, 8)}\nModèle : ${current.assistantName ?? "À sélectionner avec /model"}\nEffort : ${effortLabels[current.effort ?? "medium"]}\nMode : ${mode}${current.activeTask ? `\nTâche en cours : ${current.activeTask.objective}` : ""}`); return;
      }
      if (prompt === "/sessions" || prompt.startsWith("/sessions ")) {
        current = await persist(current);
        const sessions = await listSessions(workspace, prompt.slice(9));
        append("assistant", (sessions.length ? sessions.map((entry) => `${entry.id.slice(0, 8)} · ${entry.updatedAt.slice(0, 16)} · ${sessionTitle(entry)}${entry.id === current!.id ? " ✓" : ""}`).join("\n") : "Aucune session correspondante.") + "\n/resume <identifiant> pour reprendre."); return;
      }
      if (prompt.startsWith("/resume ")) {
        await persist(current);
        const next = await resumeSession(workspace, prompt.slice(8).trim());
        installSession(next, `Session reprise · ${sessionTitle(next)} · ${next.assistantName ?? "choisissez un modèle avec /model"}`); return;
      }
      if (prompt === "/rename" || prompt.startsWith("/rename ")) {
        const title = cleanTerminalText(prompt.slice(7)).replace(/\s+/g, " ").trim();
        if (!title || title.length > 100) throw new Error("Utilisez /rename <nom de 1 à 100 caractères>.");
        current.title = title; await persist(current); append("status", `Session renommée : ${title}`); return;
      }
      if (prompt === "/diff") {
        setActivity("Lecture des changements Git");
        const result = await runProcess("git", ["--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false", "diff", "--no-ext-diff", "--no-textconv", "HEAD", "--", ".", ...gitSecretExclusions], { cwd: workspace, timeoutMs: 15_000, signal: abort.signal });
        append(result.code === 0 ? "assistant" : "error", result.code === 0 ? result.stdout ? `\`\`\`diff\n${result.stdout}\n\`\`\`` : "Aucune modification suivie par Git." : result.stderr); return;
      }
      if (/^\/(?:changes|undo)(?:\s|$)/.test(prompt)) {
        const undo = prompt.startsWith("/undo");
        if (undo && mode === "read-only") throw new Error("Le mode read-only interdit de restaurer les fichiers. Choisissez /mode workspace pour annuler des changements.");
        const taskId = prompt.split(/\s+/)[1] ?? current.lastTaskId;
        if (!taskId) throw new Error("Aucun changement de tâche disponible dans cette session.");
        const changes = await previewChanges(workspace, taskId);
        append("assistant", changes.length ? changes.map((change) => `${change.path} · ${change.kind === "created" ? "créé" : "modifié"} · ${change.status === "conflict" ? "modifié depuis la tâche" : change.status === "undone" ? "déjà restauré" : "restauration possible"}\n\`\`\`diff\n${change.diff}\n\`\`\``).join("\n") : "Aucun fichier enregistré pour cette tâche.");
        if (undo && changes.some((change) => change.status === "ready")) {
          const result = await undoChanges(workspace, taskId, confirm);
          append("status", `${result.restored.length} fichier(s) restauré(s).${result.restored.length ? `\n${result.restored.join("\n")}` : ""}${result.conflicts.length ? `\nChangements plus récents conservés : ${result.conflicts.join(", ")}` : ""}${result.skipped.length ? `\nIgnorés : ${result.skipped.join(", ")}` : ""}`);
        }
        return;
      }
      if (prompt === "/usage") {
        setActivity("Lecture de l'utilisation"); const usage = await invoke(client.usage(abort.signal)); setRemainingPercent(usage.remainingPercent);
        append("status", `Utilisation restante : ${usage.remainingPercent === null ? "indisponible" : `${usage.remainingPercent}%`}${usage.resetAt ? `\nProchaine remise à zéro : ${usage.resetAt}` : ""}`); return;
      }
      if (prompt === "/mcp") {
        setActivity("Lecture des outils MCP"); append("assistant", onMcp ? await invoke(onMcp()) : "Aucun accès MCP configuré dans cette interface."); return;
      }
      if (prompt === "/whoami") {
        setActivity("Lecture du compte PinAI"); const profile = await invoke(client.profile(abort.signal)); append("status", `Connecté : ${profile.name || profile.email} <${profile.email}>`); return;
      }
      if (prompt === "/model" || prompt.startsWith("/model ")) {
        setActivity("Chargement des modèles disponibles"); const models = await invoke(client.models(abort.signal)); setModelsCache(models);
        if (!models.length) throw new Error("Aucun modèle n'est actuellement disponible avec votre forfait.");
        const query = prompt.slice(6).trim();
        if (!query) append("assistant", modelsText(models, current.assistantId ?? null));
        else {
          const selected = modelSelection(models, query);
          if (!selected) throw new Error("Modèle introuvable ou indisponible avec votre forfait. Lancez /model pour voir la liste.");
          current.assistantId = selected.id; current.assistantName = selected.name;
          await persist(current); append("status", `Modèle : ${selected.name}`);
          if (pendingPrompt.current) { changeEditor(editorState(pendingPrompt.current), false); pendingPrompt.current = ""; }
        }
        return;
      }
      if (prompt === "/effort" || prompt.startsWith("/effort ")) {
        const query = prompt.slice(7).trim();
        if (!query) { append("assistant", `Effort actuel : ${effortLabels[current.effort ?? "medium"]}\nChoix : rapide, équilibré, approfondi ou auto.`); return; }
        const effort = effortSelection(query);
        if (!effort) throw new Error("Effort inconnu. Choix : rapide, équilibré, approfondi ou auto.");
        current.effort = effort; await persist(current); append("status", `Effort : ${effortLabels[effort]}`); return;
      }
      if (prompt.startsWith("/mode ")) {
        const next = prompt.slice(6) as PermissionMode;
        if (!["read-only", "workspace", "autonomous"].includes(next)) throw new Error("Modes : read-only, workspace, autonomous");
        setMode(next); append("status", `Mode : ${next}`); return;
      }
      if (!agentPrompt) throw new Error("Commande inconnue ou incomplète. Consultez /help.");
      current = await persist(current);
      abort.signal.throwIfAborted();
      setProgress(null); setActivity("PinCode analyse la demande"); append("user", prompt);
      const instruction = planning ? prompt.slice(6).trim()
        : building ? `Exécute le plan préparé, actualise ses étapes et vérifie les changements.${prompt.slice(6).trim() ? ` Instruction supplémentaire : ${prompt.slice(6).trim()}` : ""}`
        : continuing ? `Reprends la tâche interrompue à partir de son état enregistré, vérifie ce qui reste et conserve le travail existant.${prompt.slice(9).trim() ? ` Nouvelle instruction : ${prompt.slice(9).trim()}` : ""}` : prompt;
      const result = await agent(client, current, instruction, workspace, planning || continuing && current.activeTask?.kind === "plan" ? "read-only" : mode, {
        confirm, activity: setActivity,
        progress: (next) => { setProgress(next); setRemainingPercent(next.remainingPercent); },
        message: (text) => append("assistant", text),
        event: (text) => append(/^Action|^Outil/.test(text) ? "action" : "status", text),
      }, abort.signal, { resume: continuing, planning, build: building });
      append("assistant", result.message); setRemainingPercent(result.remainingPercent);
      const labels: Record<string, string> = { completed: "Terminé", warning: "À vérifier", blocked: "Bloqué" };
      if (current.savedPlan?.task.id === result.taskId && result.status === "completed") append("status", "Plan enregistré. /plan pour le revoir ; /build pour le réaliser explicitement.");
      if (result.status) append("status", `${labels[result.status] ?? result.status}${result.taskId ? ` · tâche ${result.taskId}` : ""}${result.verification?.length ? `\n${result.verification.join("\n")}` : ""}`);
    } catch (error) {
      if (abort.signal.aborted) append("status", agentPrompt ? "Travail arrêté et conservé. /continue reprend la tâche ; /task montre le plan et /changes les modifications." : "Commande annulée. Vous pouvez continuer à utiliser PinCode.");
      else if (error instanceof SessionConflictError && current) { await persist(current).catch((failure) => append("error", errorText(failure))); append("status", "La tâche a été interrompue pour conserver les versions de chaque fenêtre."); }
      else append("error", errorText(error));
    } finally {
      answerConfirmation(false); setBusy(false); controller.current = null; setActivity("");
      const next = sessionRef.current;
      if (!agentPrompt && returnDraft !== null && next === current && !editorRef.current.value) changeEditor(editorState(returnDraft), false);
      if (next) setSession({ ...next });
      // Commands also persist cleared input and recall history, including restored drafts.
      if (next && !agentPrompt) void persist(next).catch((error) => append("error", errorText(error)));
    }
  }

  return (
    <Box flexDirection="column" paddingX={1}>
      <Box borderStyle="round" borderColor="#dc6645" paddingX={1} justifyContent="space-between">
        <Text bold color="#dc6645">PinCode {VERSION} </Text><Text wrap="truncate-end" dimColor>{singleLine(session?.assistantName ?? "Choisir avec /model")} · {effortLabels[session?.effort ?? "medium"]} · {mode}{remainingPercent === null ? "" : ` · ${remainingPercent}%`}</Text>
      </Box>
      <Text dimColor wrap="truncate-end">{singleLine(basename(workspace))} · {singleLine(session ? sessionTitle(session) : "Chargement de la session…")}</Text>
      <Box flexDirection="column" height={pageHeight} overflow="hidden">
        {session && lines.length <= 1 && !busy && !session?.activeTask ? <Box flexDirection="column" marginBottom={1}>
          <Text bold>Que souhaitez-vous construire ?</Text>
          <Text dimColor>{session?.assistantId ? "Décrivez une modification ou utilisez /plan pour préparer le travail." : "Choisissez un modèle avec /model, puis décrivez votre demande."}</Text>
          <Text dimColor>Ctrl+P ouvre les commandes · /sessions retrouve vos conversations</Text>
        </Box> : null}
        {page.rows.map((row, index) => <Row key={page.start + index} row={row} />)}
      </Box>
      <Text dimColor>{page.total ? `${page.start + 1}–${page.end}/${page.total} lignes · ` : ""}Page↑/Page↓ parcourir{page.offset ? " · Ctrl+Fin revenir au présent" : ""}</Text>
      {taskPanel && visibleTask ? <Box flexDirection="column">
        <Text wrap="truncate-end" color="cyan">{progress ? `${progress.actions} actions · ${progress.requests}/${progress.maxRequests} appels modèle · ` : ""}{visibleTask.changedFiles.length} fichiers · {visibleTask.checks.filter((check) => check.startsWith("OK :")).length} commandes réussies{visibleTask.checks.some((check) => check.startsWith("ÉCHEC :")) ? " · échec à corriger" : ""}</Text>
        <Text dimColor wrap="truncate-end">{session?.savedPlan && !session.activeTask ? "Plan prêt · /plan pour consulter · /build pour réaliser" : visibleTask.remaining.length ? `À suivre : ${singleLine(visibleTask.remaining[0]!)}` : busy ? "Plan et vérifications en cours · /task pour les détails" : session?.activeTask ? "Tâche à reprendre : /continue · détails : /task" : "Détails : /task · modifications : /changes"}</Text>
      </Box> : null}
      {confirmation ? <Box borderStyle="round" borderColor="yellow" paddingX={1}><Text>Autoriser l'action décrite ci-dessus ? <Text bold>[o/N]</Text></Text></Box> : (
        <>
          <Box borderStyle="round" borderColor={busy ? "yellow" : "gray"} paddingX={1} flexDirection="column">
            {busy ? <Text dimColor>PinCode travaille… Échap ou Ctrl+C pour arrêter</Text> : inputRows.rows.slice(inputRows.start, inputRows.start + 5).map((row, index) => <Box key={index}><Text color="#dc6645">{index === 0 ? "› " : "  "}</Text><Row row={row} /></Box>)}
          </Box>
          {busy ? <Text color="yellow" wrap="truncate-end">{["·", "•", "●", "•"][Math.floor(activityTick / 150) % 4]} {singleLine(activity || "PinCode travaille")} · {formatDuration(activityTick)}</Text> : null}
          {!busy && visibleCompletions.length > 0 ? <Box flexDirection="column" borderStyle="round" borderColor="gray" paddingX={1}>
            {visibleCompletions.map((completion, index) => <Text key={completion} wrap="truncate-end" color={index + completionStart === completionIndex ? "cyan" : undefined}>{index + completionStart === completionIndex ? "› " : "  "}<Text bold={index + completionStart === completionIndex}>{completion.trim()}</Text><Text dimColor>  {completionDescription(completion)}</Text></Text>)}
            <Text dimColor>↑↓ choisir · Tab compléter · Entrée exécuter</Text>
          </Box> : null}
        </>
      )}
      <Text dimColor wrap="truncate-end">Entrée envoyer · Alt+Entrée nouvelle ligne · Ctrl+P commandes · /help</Text>
    </Box>
  );
}

function Row({ row }: { row: RenderRow }) {
  return <Text>{row.spans.length ? row.spans.map((span, index) => <Text key={index} color={span.color} bold={span.bold} dimColor={span.dim} inverse={span.inverse}>{span.text}</Text>) : " "}</Text>;
}

function editorRows(editor: EditorState, columns: number) {
  const before = cleanTerminalText(editor.value.slice(0, editor.cursor));
  const after = cleanTerminalText(editor.value.slice(editor.cursor));
  const cursorCharacter = after.startsWith("\n") || !after ? " " : [...after][0]!;
  const rows = wrapSpans(editor.value ? [{ text: before }, { text: cursorCharacter, inverse: true }, { text: after.startsWith("\n") ? after : after.slice(cursorCharacter === " " && !after ? 0 : cursorCharacter.length) }] : [{ text: " ", inverse: true }, { text: "Demandez une modification…", dim: true }], columns);
  const cursorRow = rows.findIndex((row) => row.spans.some((span) => span.inverse));
  return { rows, start: Math.max(0, cursorRow - 4) };
}
function singleLine(text: string) { return cleanTerminalText(text).replace(/\s+/g, " "); }
function errorText(error: unknown) { return error instanceof Error ? error.message : "Une erreur est survenue."; }
function taskStatusLines(session: Session): TranscriptLine[] {
  const task = session.activeTask;
  return task ? [{ kind: "status", text: `Tâche à poursuivre ou vérifier : ${task.objective}${task.remaining.length ? `\nReste à faire : ${task.remaining.join(" ; ")}` : ""}${task.checks.length ? `\n${task.checks.join("\n")}` : task.changedFiles.length ? "\nDes fichiers ont été modifiés sans vérification enregistrée." : ""}` }] : session.savedPlan ? [{ kind: "status", text: "Plan prêt à réaliser : /plan pour consulter, /build pour exécuter." }] : session.lastTask ? [{ kind: "status", text: "Dernière tâche conservée : /task pour revoir le résultat et les vérifications." }] : [];
}
function formatDuration(milliseconds: number) {
  const seconds = Math.floor(milliseconds / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
export function clearTerminal() {
  if (process.stdout.isTTY) process.stdout.write("\u001B[2J\u001B[3J\u001B[H");
}
