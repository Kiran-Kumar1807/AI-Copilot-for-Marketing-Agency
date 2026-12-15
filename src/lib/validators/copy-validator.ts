import { CONTENT_LIMITS, type ContentLimitKey } from "@/config/limits";
import { DEFAULT_BANNED_PHRASES } from "@/config/banned-phrases";

export interface ValidationIssue {
  field: string;
  rule: string;
  message: string;
  severity: "hard" | "guidance" | "style";
}

export interface ValidationResult {
  valid: boolean;
  hardFailures: ValidationIssue[];
  guidanceWarnings: ValidationIssue[];
  styleWarnings: ValidationIssue[];
}

export interface ValidateOutputOptions {
  agencyBannedPhrases?: string[];
  workspaceBannedPhrasesOverride?: string[];
  wordsToAvoid?: string[];
  approvedTerms?: string[];
}

export function buildEffectiveBannedList(
  options: ValidateOutputOptions = {}
): string[] {
  const approved = new Set(
    (options.approvedTerms ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean)
  );

  return Array.from(
    new Set([
      ...DEFAULT_BANNED_PHRASES,
      ...(options.agencyBannedPhrases ?? []),
      ...(options.workspaceBannedPhrasesOverride ?? []),
      ...(options.wordsToAvoid ?? []),
    ])
  )
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && !approved.has(p.toLowerCase()));
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function findBannedPhrases(
  text: string,
  bannedList: string[]
): string[] {
  const found: string[] = [];
  for (const phrase of bannedList) {
    const pattern = new RegExp(`\\b${escapeRegExp(phrase)}\\b`, "i");
    if (pattern.test(text)) {
      found.push(phrase);
    }
  }
  return found;
}

export function checkStyleIssues(
  field: string,
  text: string
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const trimmed = text.trim();
  if (!trimmed) return issues;

  // Rhetorical question opener
  const firstSentence = trimmed.split(/\n/)[0]?.trim() ?? "";
  if (firstSentence.endsWith("?") && firstSentence.length < 140) {
    issues.push({
      field,
      rule: "rhetorical_question_opener",
      message: "Avoid opening with a rhetorical question.",
      severity: "style",
    });
  }

  // Excess em dashes
  const emDashCount = (trimmed.match(/—|--/g) ?? []).length;
  if (emDashCount > 2) {
    issues.push({
      field,
      rule: "excess_em_dashes",
      message: `Contains ${emDashCount} em dashes; trim to at most 2.`,
      severity: "style",
    });
  }

  return issues;
}

export function checkFieldLimit(
  field: string,
  value: string,
  limitKey: ContentLimitKey
): ValidationIssue | null {
  const rule = CONTENT_LIMITS[limitKey];
  const len = value.trim().length;
  if (len <= rule.maxChars) return null;

  return {
    field,
    rule: `max_chars:${limitKey}`,
    message: `"${value.slice(0, 40)}..." is ${len} chars (limit ${rule.maxChars} — ${rule.enforcement}).`,
    severity: rule.enforcement === "hard" ? "hard" : "guidance",
  };
}

export interface ValidatableField {
  field: string;
  text: string;
  limitKey?: ContentLimitKey;
  required?: boolean;
}

export function validateCopyFields(
  fields: ValidatableField[],
  options: ValidateOutputOptions = {}
): ValidationResult {
  const bannedList = buildEffectiveBannedList(options);
  const hardFailures: ValidationIssue[] = [];
  const guidanceWarnings: ValidationIssue[] = [];
  const styleWarnings: ValidationIssue[] = [];

  for (const item of fields) {
    const text = item.text.trim();
    if (item.required && !text) {
      hardFailures.push({
        field: item.field,
        rule: "required",
        message: `${item.field} is required.`,
        severity: "hard",
      });
      continue;
    }

    if (item.limitKey && text) {
      const limitIssue = checkFieldLimit(item.field, text, item.limitKey);
      if (limitIssue) {
        if (limitIssue.severity === "hard") {
          hardFailures.push(limitIssue);
        } else {
          guidanceWarnings.push(limitIssue);
        }
      }
    }

    if (text) {
      const banned = findBannedPhrases(text, bannedList);
      for (const phrase of banned) {
        hardFailures.push({
          field: item.field,
          rule: "banned_phrase",
          message: `Contains banned phrase "${phrase}".`,
          severity: "hard",
        });
      }

      styleWarnings.push(...checkStyleIssues(item.field, text));
    }
  }

  return {
    valid: hardFailures.length === 0,
    hardFailures,
    guidanceWarnings,
    styleWarnings,
  };
}
