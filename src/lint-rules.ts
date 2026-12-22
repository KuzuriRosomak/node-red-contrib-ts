// The list is deliberately finite: browser settings cannot add arbitrary
// plugins, executable configuration, file paths or type-aware projects.
export type LintSeverity = "off" | "hint" | "info" | "warning" | "error";
export const LINT_SEVERITIES: readonly LintSeverity[] = ["off", "hint", "info", "warning", "error"];
export const LINT_DEFAULT_RULES = {
    "@typescript-eslint/no-explicit-any": "error",
    "prefer-const": "warning",
    "no-var": "warning",
    "eqeqeq": "warning",
    "no-debugger": "warning",
    "@typescript-eslint/no-non-null-assertion": "hint",
    "@typescript-eslint/no-floating-promises": "off",
    "@typescript-eslint/await-thenable": "off",
    "@typescript-eslint/no-misused-promises": "off",
    "@typescript-eslint/no-unnecessary-condition": "off",
    "@typescript-eslint/no-unnecessary-type-assertion": "off",
    "@typescript-eslint/no-unsafe-member-access": "off",
    "@typescript-eslint/no-unsafe-assignment": "off"
} as const satisfies Record<string, LintSeverity>;
export type LintRuleId = keyof typeof LINT_DEFAULT_RULES;
export type LintRules = Record<LintRuleId, LintSeverity>;
export const LINT_RULE_IDS = Object.keys(LINT_DEFAULT_RULES) as LintRuleId[];
export const STRICT_NULL_RULE = "@typescript-eslint/no-unnecessary-condition";
export const TYPED_RULE_IDS: readonly LintRuleId[] = [
    "@typescript-eslint/no-floating-promises", "@typescript-eslint/await-thenable",
    "@typescript-eslint/no-misused-promises", STRICT_NULL_RULE,
    "@typescript-eslint/no-unnecessary-type-assertion", "@typescript-eslint/no-unsafe-member-access",
    "@typescript-eslint/no-unsafe-assignment"
];
export const LINT_COMPILER_KEYS = ["noImplicitAny", "strictNullChecks", "strictPropertyInitialization", "noImplicitThis", "strictFunctionTypes", "strictBindCallApply", "useUnknownInCatchVariables", "strictBuiltinIteratorReturn", "alwaysStrict", "noImplicitReturns", "noUncheckedIndexedAccess", "exactOptionalPropertyTypes", "noUnusedLocals", "noUnusedParameters", "noFallthroughCasesInSwitch", "noImplicitOverride"] as const;
export type LintContext = { libs: { var: string; module: string }[]; declare: string; strict: boolean; overrides: Record<string, boolean> };
export const EMPTY_LINT_CONTEXT: LintContext = { libs: [], declare: "", strict: false, overrides: {} };
export function typedRulesEnabled(rules: LintRules): boolean { return TYPED_RULE_IDS.some(id => rules[id] !== "off"); }
export const LINT_MAX_SOURCE_LENGTH = 64 * 1024;
export const LINT_MAX_DIAGNOSTICS = 200;

export function isLintSeverity(value: unknown): value is LintSeverity {
    return LINT_SEVERITIES.includes(value as LintSeverity);
}

export function normalizeLintRules(raw: unknown): LintRules {
    if (typeof raw === "string") {
        try { raw = JSON.parse(raw); } catch { raw = undefined; }
    }
    const result: LintRules = { ...LINT_DEFAULT_RULES };
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        const values = raw as Record<string, unknown>;
        for (const id of LINT_RULE_IDS) {
            if (isLintSeverity(values[id])) result[id] = values[id];
        }
    }
    return result;
}

export function validLintRules(raw: unknown): boolean {
    return raw === undefined || (!!raw && typeof raw === "object" && !Array.isArray(raw) &&
        Object.entries(raw).every(([key, value]) => LINT_RULE_IDS.includes(key as LintRuleId) && isLintSeverity(value)));
}
