export interface EmbeddingAdapter {
  readonly provider: "cloudflare_ai";
  readonly dimensions: number;
  embed(texts: string[]): Promise<number[][]>;
}

export class CloudflareEmbeddingAdapter implements EmbeddingAdapter {
  readonly provider = "cloudflare_ai" as const;
  readonly dimensions = 768;
  private readonly accountId: string;
  private readonly apiToken: string;
  private readonly model = "@cf/baai/bge-base-en-v1.5";

  constructor(accountId: string, apiToken: string) {
    this.accountId = accountId;
    this.apiToken = apiToken;
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];

    // Batch in groups of 20 to keep payload small
    const results: number[][] = [];
    for (let i = 0; i < texts.length; i += 20) {
      const batch = texts.slice(i, i + 20);
      const res = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/ai/run/${this.model}`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.apiToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ text: batch }),
        }
      );

      if (!res.ok) {
        const msg = await res.text().catch(() => "");
        throw new Error(`Cloudflare embedding error (${res.status}): ${msg.slice(0, 250)}`);
      }

      const data = (await res.json()) as {
        result?: { data?: number[][] };
      };
      const vectors = data.result?.data ?? [];
      results.push(...vectors);
    }

    return results;
  }
}

export function getEmbeddingAdapter(): EmbeddingAdapter | null {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const apiToken = process.env.CLOUDFLARE_API_TOKEN?.trim();
  if (!accountId || !apiToken) {
    return null;
  }
  return new CloudflareEmbeddingAdapter(accountId, apiToken);
}
