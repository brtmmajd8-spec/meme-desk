import type { Decision } from "./decide.js";
import type { AnalystVerdict } from "../types.js";
import { clamp } from "../util.js";
import type { LlmConfig } from "../config.js";

export async function maybeLlmAnalyst(config: LlmConfig, decisionDraft: { snapshotSymbol: string; notes: string }): Promise<AnalystVerdict | null> {
  if (!config.enabled || !config.asAnalyst || !config.apiKey) return null;
  const content = await complete(config, [
    {
      role: "system",
      content: "You are an extra analyst on a meme-coin desk. Reply with JSON only: {\"score\": number from -100 to 100, \"confidence\": number from 0 to 1, \"note\": string}. You cannot order a trade.",
    },
    { role: "user", content: `${decisionDraft.snapshotSymbol}\n${decisionDraft.notes}` },
  ]);
  if (!content) return null;
  try {
    const parsed = JSON.parse(extractJson(content)) as { score?: unknown; confidence?: unknown; note?: unknown };
    const score = typeof parsed.score === "number" ? parsed.score : Number.NaN;
    const confidence = typeof parsed.confidence === "number" ? parsed.confidence : Number.NaN;
    if (!Number.isFinite(score) || !Number.isFinite(confidence)) return null;
    const note = typeof parsed.note === "string" ? parsed.note.slice(0, 400) : "llm";
    return {
      id: "llm",
      available: true,
      score: clamp(score, -100, 100),
      confidence: clamp(confidence, 0, 1),
      reasons: [{ code: "llm", params: {}, en: note, ar: note }],
      chips: [],
      veto: false,
      blocksBuy: false,
      metrics: { source: "llm" },
    };
  } catch {
    return null;
  }
}

export async function maybeLlmNote(config: LlmConfig, decision: Decision): Promise<{ en: string; ar: string } | null> {
  if (!config.enabled || !config.apiKey || config.asAnalyst) return null;
  const content = await complete(config, [
    {
      role: "system",
      content: "Rewrite the desk rationale in two short paragraphs, English then Arabic, separated by a line that is exactly ---. Do not change the action. Do not invent prices, balances, or on-chain facts.",
    },
    { role: "user", content: `ACTION ${decision.action}\n${decision.rationaleEn}` },
  ]);
  if (!content) return null;
  const [en, ar] = content.split("---");
  if (!en?.trim()) return null;
  return { en: en.trim().slice(0, 1200), ar: (ar ?? "").trim().slice(0, 1200) };
}

async function complete(config: LlmConfig, messages: Array<{ role: string; content: string }>): Promise<string | null> {
  try {
    const response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({ model: config.model, temperature: 0.2, max_tokens: 400, messages }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    const json = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return json.choices?.[0]?.message?.content ?? null;
  } catch {
    return null;
  }
}

function extractJson(text: string): string {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1) return text;
  return text.slice(start, end + 1);
}
