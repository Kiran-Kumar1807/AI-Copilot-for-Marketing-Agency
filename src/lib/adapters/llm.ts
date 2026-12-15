export interface LlmMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LlmCompletionOptions {
  messages: LlmMessage[];
  maxTokens?: number;
  temperature?: number;
  jsonMode?: boolean;
}

export interface LlmCompletionResult {
  content: string;
  provider: "groq" | "gemini" | "cloudflare_ai";
  model: string;
  tokensUsed: number;
}

export interface LlmAdapter {
  readonly provider: "groq" | "gemini" | "cloudflare_ai";
  complete(options: LlmCompletionOptions): Promise<LlmCompletionResult>;
}

export class LlmUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LlmUnavailableError";
  }
}

async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class GroqLlmAdapter implements LlmAdapter {
  readonly provider = "groq" as const;
  private readonly apiKey: string;
  private readonly model: string;

  constructor(apiKey: string, model = process.env.GROQ_MODEL || "llama-3.3-70b-versatile") {
    this.apiKey = apiKey;
    this.model = model;
  }

  async complete(options: LlmCompletionOptions): Promise<LlmCompletionResult> {
    // Keep per-request output bounded to respect Groq's ~8,000 TPM free tier
    const maxTokens = Math.min(options.maxTokens ?? 1500, 3000);
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: this.model,
          messages: options.messages,
          max_tokens: maxTokens,
          temperature: options.temperature ?? 0.3,
          ...(options.jsonMode ? { response_format: { type: "json_object" } } : {}),
        }),
      });

      if (res.status === 429) {
        const retryAfter = Number(res.headers.get("retry-after") ?? "2");
        await sleep(Math.min(Math.max(retryAfter, 1), 10) * 1000 * (attempt + 1));
        lastError = new Error("Groq rate limit reached (429).");
        continue;
      }

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`Groq API error (${res.status}): ${text.slice(0, 300)}`);
      }

      const data = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
        usage?: { total_tokens?: number };
      };

      const content = data.choices?.[0]?.message?.content ?? "";
      const tokensUsed = data.usage?.total_tokens ?? 0;

      return {
        content,
        provider: "groq",
        model: this.model,
        tokensUsed,
      };
    }

    throw lastError ?? new Error("Groq request failed after retries.");
  }
}

export class CloudflareLlmAdapter implements LlmAdapter {
  readonly provider = "cloudflare_ai" as const;
  private readonly accountId: string;
  private readonly apiToken: string;
  private readonly model: string;

  constructor(
    accountId: string,
    apiToken: string,
    model = "@cf/meta/llama-3.1-8b-instruct"
  ) {
    this.accountId = accountId;
    this.apiToken = apiToken;
    this.model = model;
  }

  async complete(options: LlmCompletionOptions): Promise<LlmCompletionResult> {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/ai/run/${this.model}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messages: options.messages,
          max_tokens: Math.min(options.maxTokens ?? 1500, 2500),
          temperature: options.temperature ?? 0.3,
        }),
      }
    );

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Cloudflare Workers AI error (${res.status}): ${text.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      result?: { response?: string };
      success?: boolean;
    };

    const content = data.result?.response ?? "";
    // Approximate neuron/token count if not returned
    const approxTokens = Math.ceil(content.length / 4);

    return {
      content,
      provider: "cloudflare_ai",
      model: this.model,
      tokensUsed: approxTokens,
    };
  }
}

export class GeminiLlmAdapter implements LlmAdapter {
  readonly provider = "gemini" as const;
  private readonly apiKey: string;
  private readonly model: string;

  constructor(
    apiKey: string,
    model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite"
  ) {
    this.apiKey = apiKey;
    this.model = model;
  }

  async complete(options: LlmCompletionOptions): Promise<LlmCompletionResult> {
    const systemMsg = options.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");

    const contents = options.messages
      .filter((m) => m.role !== "system")
      .map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      }));

    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`,
        {
          method: "POST",
          headers: {
            "x-goog-api-key": this.apiKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            ...(systemMsg
              ? { systemInstruction: { parts: [{ text: systemMsg }] } }
              : {}),
            contents,
            generationConfig: {
              temperature: options.temperature ?? 0.3,
              maxOutputTokens: Math.min(options.maxTokens ?? 1500, 4096),
              ...(options.jsonMode
                ? { responseMimeType: "application/json" }
                : {}),
            },
          }),
        }
      );

      if (res.status === 429) {
        await sleep(2000 * (attempt + 1));
        lastError = new Error("Gemini rate limit reached (429).");
        continue;
      }

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`Gemini API error (${res.status}): ${text.slice(0, 300)}`);
      }

      const data = (await res.json()) as {
        candidates?: { content?: { parts?: { text?: string }[] } }[];
        usageMetadata?: { totalTokenCount?: number };
      };

      const content =
        data.candidates?.[0]?.content?.parts
          ?.map((p) => p.text ?? "")
          .join("") ?? "";
      const tokensUsed =
        data.usageMetadata?.totalTokenCount ?? Math.ceil(content.length / 4);

      return {
        content,
        provider: "gemini",
        model: this.model,
        tokensUsed,
      };
    }

    throw lastError ?? new Error("Gemini request failed after retries.");
  }
}

export function getLlmAdapter(preferBackup = false): LlmAdapter {
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  const groqKey = process.env.GROQ_API_KEY?.trim();
  const cfAccount = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const cfToken = process.env.CLOUDFLARE_API_TOKEN?.trim();

  if (!preferBackup && geminiKey) {
    return new GeminiLlmAdapter(geminiKey);
  }
  if (!preferBackup && groqKey) {
    return new GroqLlmAdapter(groqKey);
  }
  if (cfAccount && cfToken) {
    return new CloudflareLlmAdapter(cfAccount, cfToken);
  }
  if (geminiKey) {
    return new GeminiLlmAdapter(geminiKey);
  }
  if (groqKey) {
    return new GroqLlmAdapter(groqKey);
  }

  throw new LlmUnavailableError(
    "No LLM provider configured. Set GEMINI_API_KEY, GROQ_API_KEY (with ZDR), or CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN."
  );
}
