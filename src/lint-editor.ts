import {
    LINT_DEFAULT_RULES, LINT_MAX_DIAGNOSTICS, LINT_MAX_SOURCE_LENGTH,
    LINT_RULE_IDS, LINT_SEVERITIES, LintRules, LintSeverity,
    isLintSeverity, normalizeLintRules, EMPTY_LINT_CONTEXT, LintContext, TYPED_RULE_IDS, typedRulesEnabled, STRICT_NULL_RULE
} from "./lint-rules";

const MARKER_OWNER = "node-red-contrib-ts-eslint";
const labels: Record<LintSeverity, string> = {
    off: "Off", hint: "Hint", info: "Information", warning: "Warning", error: "Error"
};
type ModelState = {
    model: any;
    kind: "function" | "initialize" | "finalize";
    generation: number;
    timer?: ReturnType<typeof setTimeout>;
    request?: any;
    subscriptions: Array<{ dispose(): void }>;
    count: number;
    busy: boolean;
    truncated: boolean;
    error?: string;
    typed?: { status: string; missing: string[]; skipped?: string[] };
    decorations: string[];
    markers: any[];
};
type LintSession = { owner: any; models: Map<any, ModelState>; enabled: boolean; showIcons: boolean; rules: LintRules;
    readContext: () => LintContext; context: LintContext; contextKey: string;
    declarationModels: Map<any, Array<{ dispose(): void }>>; glyphEditors: Map<any, { original: boolean; subscription?: { dispose(): void } }> };

let lintSession: LintSession | undefined;

function monacoApi(): any { return (window as any).monaco; }

function renderStatus(session: LintSession): void {
    if (lintSession !== session) return;
    const models = [...session.models.values()];
    const error = models.find(state => state.error)?.error;
    const count = models.reduce((sum, state) => sum + state.count, 0);
    const typed = typedRulesEnabled(session.rules);
    const partial = [...new Set(models.flatMap(state => state.typed?.missing ?? []))];
    const skipped = typed && models.some(state => state.typed?.skipped?.includes(STRICT_NULL_RULE));
    const typeLabel = typed ? (partial.length ? ` Typed lint: incomplete (${partial.join(", ")}).` : models.some(state => state.typed?.status === "unavailable") ? " Typed lint unavailable." : skipped ? " Typed lint: incomplete." : " Typed lint enabled.") : "";
    const skippedLabel = skipped ? " no-unnecessary-condition skipped: enable strictNullChecks." : "";
    const text = !session.enabled ? "Disabled. TypeScript diagnostics remain active."
        : error ?? (models.some(state => state.busy) ? "ESLint is checking code..."
            : models.length ? `ESLint: ${count} diagnostic${count === 1 ? "" : "s"}${models.some(state => state.truncated) ? " (results limited)" : ""}.${typeLabel}${skippedLabel}`
                : "Waiting for a Monaco code editor.");
    $("#node-ts-lint-status").text(text);
}

function clearModel(state: ModelState): void {
    state.generation++;
    if (state.timer !== undefined) clearTimeout(state.timer);
    state.timer = undefined;
    const request = state.request;
    state.request = undefined;
    request?.abort();
    if (!state.model.isDisposed()) {
        monacoApi()?.editor.setModelMarkers(state.model, MARKER_OWNER, []);
        if (state.decorations.length) state.decorations = state.model.deltaDecorations(state.decorations, []);
    }
    state.decorations = [];
    state.markers = [];
    state.typed = undefined;
    state.count = 0;
    state.busy = false;
    state.truncated = false;
    state.error = undefined;
}

function detachModel(session: LintSession, state: ModelState): void {
    session.models.delete(state.model);
    clearModel(state);
    state.subscriptions.forEach(subscription => subscription.dispose());
    state.subscriptions.length = 0;
    renderStatus(session);
}

export function endLintSession(owner: any): void {
    const session = lintSession;
    if (!session || session.owner !== owner) return;
    lintSession = undefined;
    for (const state of [...session.models.values()]) detachModel(session, state);
    for (const subscriptions of session.declarationModels.values()) subscriptions.forEach(subscription => subscription.dispose());
    session.declarationModels.clear();
    for (const [editor, state] of session.glyphEditors) {
        state.subscription?.dispose();
        editor.updateOptions?.({ glyphMargin: state.original });
    }
    session.glyphEditors.clear();
}

function markerSeverity(monaco: any, severity: LintSeverity): number {
    switch (severity) {
        case "error": return monaco.MarkerSeverity.Error;
        case "warning": return monaco.MarkerSeverity.Warning;
        case "info": return monaco.MarkerSeverity.Info;
        default: return monaco.MarkerSeverity.Hint;
    }
}

function toMarker(model: any, item: any): any | undefined {
    const monaco = monacoApi();
    if (!item || typeof item.message !== "string" ||
        !isLintSeverity(item.severity) || item.severity === "off" ||
        ![item.line, item.column, item.endLine, item.endColumn].every(Number.isInteger) ||
        (item.ruleId !== null && !LINT_RULE_IDS.includes(item.ruleId))) return undefined;
    const clampLine = (line: number) => Math.min(model.getLineCount(), Math.max(1, line));
    const clampCol = (line: number, col: number) => Math.min(model.getLineMaxColumn(line), Math.max(1, col));
    const startLine = clampLine(item.line);
    const startCol = clampCol(startLine, item.column);
    const endLine = Math.max(startLine, clampLine(item.endLine));
    const endCol = Math.max(endLine === startLine ? startCol : 1, clampCol(endLine, item.endColumn));
    return {
        severity: markerSeverity(monaco, item.severity),
        source: "ESLint · " + labels[item.severity as LintSeverity],
        code: item.ruleId ?? undefined,
        message: item.message,
        startLineNumber: startLine, startColumn: startCol,
        endLineNumber: endLine, endColumn: endCol
    };
}

// One gutter icon per line; when severities overlap use the highest one.
// Independent decoration IDs ensure TypeScript/breakpoint markers stay intact.
function renderGlyphs(state: ModelState, markers: any[]): void {
    if (state.model.isDisposed() || typeof state.model.deltaDecorations !== "function") return;
    const monaco = monacoApi();
    const byLine = new Map<number, any[]>();
    for (const marker of markers) {
        const line = marker.startLineNumber;
        if (!byLine.has(line)) byLine.set(line, []);
        byLine.get(line)!.push(marker);
    }
    const decorations = [...byLine].map(([line, entries]) => {
        entries.sort((a, b) => b.severity - a.severity);
        const severity = entries[0].severity;
        const name = severity === monaco.MarkerSeverity.Error ? "error" : severity === monaco.MarkerSeverity.Warning ? "warning" : severity === monaco.MarkerSeverity.Info ? "info" : "hint";
        return {
            range: { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 },
            options: { glyphMarginClassName: "nr-ts-lint-glyph nr-ts-lint-" + name,
                glyphMarginHoverMessage: entries.map(entry => ({ value: `${entry.source}${entry.code ? " · " + entry.code : ""}`, isTrusted: false })),
                ...(monaco.editor.GlyphMarginLane?.Left === undefined ? {} : { glyphMargin: { position: monaco.editor.GlyphMarginLane.Left } }) }
        };
    });
    state.decorations = state.model.deltaDecorations(state.decorations, decorations);
}

// Toggling presentation reuses the already validated markers, never queues
// another ESLint request or clears TypeScript/ESLint diagnostics.
function updateIconPresentation(session: LintSession): void {
    const visible = session.enabled && session.showIcons;
    for (const [editor, state] of session.glyphEditors) {
        editor.updateOptions({ glyphMargin: visible || state.original });
    }
    for (const state of session.models.values()) renderGlyphs(state, visible ? state.markers : []);
}

export function refreshLintContext(owner: any, force = false): void {
    const session = lintSession;
    if (!session || session.owner !== owner) return;
    const context = session.readContext();
    const contextKey = JSON.stringify(context);
    if (!force && contextKey === session.contextKey) return;
    session.context = context;
    session.contextKey = contextKey;
    if (typedRulesEnabled(session.rules)) for (const state of session.models.values()) schedule(session, state);
}

function schedule(session: LintSession, state: ModelState): void {
    clearModel(state);
    if (lintSession !== session || !session.enabled || state.model.isDisposed()) {
        renderStatus(session);
        return;
    }
    const generation = state.generation;
    const version = state.model.getVersionId();
    const source = state.model.getValue() as string;
    if (!source.trim()) { renderStatus(session); return; }
    if (source.length > LINT_MAX_SOURCE_LENGTH) {
        state.error = "Source exceeds lint size limit.";
        renderStatus(session);
        return;
    }
    state.busy = true;
    renderStatus(session);
    const isCurrent = () => lintSession === session && session.models.has(state.model) &&
        state.generation === generation && !state.model.isDisposed() && state.model.getVersionId() === version;
    state.timer = setTimeout(() => {
        state.timer = undefined;
        if (!isCurrent()) return;
        const request = $.ajax({
            url: "node-red-contrib-ts/lint",
            type: "POST",
            contentType: "application/json",
            dataType: "json",
            timeout: typedRulesEnabled(session.rules) ? 25000 : 10000,
            data: JSON.stringify({ code: source, kind: state.kind, rules: session.rules,
                ...(typedRulesEnabled(session.rules) ? { context: session.context } : {}) })
        });
        state.request = request;
        request.done((result: any) => {
            if (!isCurrent()) return;
            state.request = undefined;
            state.busy = false;
            if (!Array.isArray(result?.diagnostics)) {
                state.error = "Invalid ESLint response.";
            } else {
                const markers = result.diagnostics.slice(0, LINT_MAX_DIAGNOSTICS)
                    .map((item: any) => toMarker(state.model, item)).filter(Boolean);
                monacoApi().editor.setModelMarkers(state.model, MARKER_OWNER, markers);
                state.markers = markers;
                if (session.enabled && session.showIcons) renderGlyphs(state, markers);
                state.typed = result.typed;
                state.count = markers.length;
                state.truncated = result.truncated === true;
            }
            renderStatus(session);
        }).fail((xhr: any, status: string) => {
            if (!isCurrent() || status === "abort") return;
            state.request = undefined;
            state.busy = false;
            state.error = xhr.status === 503 ? "ESLint is unavailable on this Node.js installation."
                : xhr.status === 413 ? "Source exceeds lint size limit."
                : xhr.status === 429 ? "ESLint is busy. Edit the code to retry."
                : "ESLint check failed. TypeScript diagnostics remain active.";
            renderStatus(session);
        });
    }, 600);
}

export function attachLintEditor(owner: any, editor: any, stateId: unknown): void {
    const session = lintSession;
    if (!session || session.owner !== owner || editor?.type !== "monaco" || typeof stateId !== "string") return;
    const suffix = stateId.split("/").pop();
    const kind = suffix === "editor" ? "function" : suffix === "initEditor" ? "initialize"
        : suffix === "finalizeEditor" ? "finalize" : undefined;
    const model = editor.getModel();
    if (!model || model.isDisposed()) return;
    if (!kind) {
        if (suffix === "declareEditor" && !session.declarationModels.has(model)) {
            const subscriptions = [model.onDidChangeContent(() => refreshLintContext(owner)), model.onWillDispose(() => {
                session.declarationModels.get(model)?.forEach(subscription => subscription.dispose());
                session.declarationModels.delete(model);
            })];
            session.declarationModels.set(model, subscriptions);
        }
        return;
    }
    if (!session.glyphEditors.has(editor) && typeof editor.updateOptions === "function") {
        const option = monacoApi()?.editor.EditorOption?.glyphMargin;
        const original = option === undefined ? editor.getRawOptions?.().glyphMargin === true : editor.getOption?.(option) === true;
        const subscription = editor.onDidDispose?.(() => session.glyphEditors.delete(editor));
        session.glyphEditors.set(editor, { original, subscription });
        if (session.enabled && session.showIcons && !original) editor.updateOptions({ glyphMargin: true });
    }
    if (session.models.has(model)) return;
    const state: ModelState = {
        model, kind, generation: 0, subscriptions: [], count: 0, busy: false, truncated: false, decorations: [], markers: []
    };
    session.models.set(model, state);
    state.subscriptions.push(model.onDidChangeContent(() => schedule(session, state)));
    state.subscriptions.push(model.onWillDispose(() => detachModel(session, state)));
    schedule(session, state);
}

export function prepareLintSession(owner: any, readContext: () => LintContext = () => EMPTY_LINT_CONTEXT): void {
    if (lintSession) endLintSession(lintSession.owner);
    const session: LintSession = {
        owner, models: new Map(), enabled: owner.lintEnabled === true, showIcons: owner.lintShowIcons !== false, rules: normalizeLintRules(owner.lintRules), readContext, context: EMPTY_LINT_CONTEXT, contextKey: "", declarationModels: new Map(), glyphEditors: new Map()
    };
    lintSession = session;
    refreshLintContext(owner);
    const enabled = $("#node-input-lintEnabled").prop("checked", session.enabled);
    const showIcons = $("#node-input-lintShowIcons").prop("checked", session.showIcons);
    const hidden = $("#node-input-lintRules").val(JSON.stringify(session.rules));
    const container = $("#node-ts-lint-rules").empty();
    const selects = new Map<string, any>();
    const refresh = () => {
        hidden.val(JSON.stringify(session.rules));
        refreshLintContext(owner);
        for (const state of session.models.values()) schedule(session, state);
        renderStatus(session);
    };
    for (const id of LINT_RULE_IDS) {
        if (id === TYPED_RULE_IDS[0]) $("<div>").css({ fontWeight: "bold", margin: "8px 0" }).text("Type-aware rules (optional)").appendTo(container);
        const row = $("<div>").css({ display: "flex", alignItems: "center", gap: "8px", marginBottom: "5px", flexWrap: "wrap" }).appendTo(container);
        const selectId = "node-ts-lint-rule-" + selects.size;
        $("<label>").attr("for", selectId).css({ flex: "1 1 230px", margin: 0, overflowWrap: "anywhere" }).text(id).appendTo(row);
        const select = $("<select>").attr("id", selectId).css({ width: "145px", margin: 0 }).appendTo(row);
        for (const severity of LINT_SEVERITIES) $("<option>").val(severity).text(labels[severity]).appendTo(select);
        select.val(session.rules[id]);
        selects.set(id, select);
        select.on("change", () => {
            const value = select.val();
            if (isLintSeverity(value)) session.rules[id] = value;
            refresh();
        });
    }
    enabled.on("change", () => {
        session.enabled = enabled.prop("checked") === true;
        updateIconPresentation(session);
        refresh();
    });
    showIcons.on("change", () => {
        if (lintSession !== session) return;
        session.showIcons = showIcons.prop("checked") === true;
        updateIconPresentation(session);
    });
    $("#node-ts-lint-reset").on("click", () => {
        session.rules = { ...LINT_DEFAULT_RULES };
        for (const id of LINT_RULE_IDS) selects.get(id)?.val(session.rules[id]);
        refresh();
    });
    renderStatus(session);
}
