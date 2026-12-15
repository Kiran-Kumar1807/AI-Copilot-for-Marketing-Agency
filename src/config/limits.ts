export interface LimitRule {
  maxChars: number;
  enforcement: "hard" | "guidance";
  note: string;
}

export const CONTENT_LIMITS = {
  google_rsa_headline: {
    maxChars: 30,
    enforcement: "hard",
    note: "Google Ads Responsive Search Ad headline hard limit (30 chars).",
  },
  google_rsa_description: {
    maxChars: 90,
    enforcement: "hard",
    note: "Google Ads Responsive Search Ad description hard limit (90 chars).",
  },
  seo_title: {
    maxChars: 60,
    enforcement: "guidance",
    note: "SEO title tag display guidance (~60 chars before SERP truncation).",
  },
  meta_description: {
    maxChars: 155,
    enforcement: "guidance",
    note: "Meta description display guidance (~155 chars before SERP truncation).",
  },
  meta_primary_text: {
    maxChars: 125,
    enforcement: "guidance",
    note: "Meta Ads primary text guidance (~125 chars before 'See more').",
  },
  meta_headline: {
    maxChars: 40,
    enforcement: "guidance",
    note: "Meta Ads headline guidance (~40 chars).",
  },
  linkedin_post: {
    maxChars: 3000,
    enforcement: "hard",
    note: "LinkedIn post character limit (3,000 chars).",
  },
  email_subject: {
    maxChars: 50,
    enforcement: "guidance",
    note: "Email subject line guidance (~50 chars for mobile inbox preview).",
  },
} as const satisfies Record<string, LimitRule>;

export type ContentLimitKey = keyof typeof CONTENT_LIMITS;

export const RUN_CAPS = {
  maxToolCallsPerRun: 15,
  maxTokensPerRun: 24000,
  maxFetchBytes: 2 * 1024 * 1024, // 2 MB
  fetchTimeoutMs: 12000,
  maxRedirects: 5,
  maxBrokenLinksToCheck: 20,
} as const;
