import mammoth from "mammoth";
import { extractText } from "unpdf";

export type SupportedFileType = "pdf" | "docx" | "txt" | "md" | "pasted" | "winner";

export async function extractDocumentText(
  buffer: Buffer,
  fileType: SupportedFileType
): Promise<string> {
  if (fileType === "txt" || fileType === "md" || fileType === "pasted" || fileType === "winner") {
    return buffer.toString("utf8").replace(/\r\n/g, "\n").trim();
  }

  if (fileType === "docx") {
    const result = await mammoth.extractRawText({ buffer });
    return (result.value ?? "").replace(/\r\n/g, "\n").trim();
  }

  if (fileType === "pdf") {
    const uint8 = new Uint8Array(buffer);
    const { text } = await extractText(uint8, { mergePages: true });
    const joined = Array.isArray(text) ? text.join("\n\n") : String(text ?? "");
    return joined.replace(/\r\n/g, "\n").trim();
  }

  throw new Error(`Unsupported file type: ${fileType}`);
}

export function inferFileType(filename: string): SupportedFileType | null {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".pdf")) return "pdf";
  if (lower.endsWith(".docx")) return "docx";
  if (lower.endsWith(".txt")) return "txt";
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "md";
  return null;
}
