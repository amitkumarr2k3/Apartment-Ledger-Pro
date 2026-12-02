// src/routes/assistant.ts
import { FastifyInstance } from "fastify";
import { z } from "zod";
import manualSections from "../data/manual-sections";

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

const AskBody = z.object({
  question: z.string().trim().min(1).max(1000),
  currentView: z.string().trim().max(200).optional(),
  pagePath: z.string().trim().max(500).optional(),
  detailContext: z.string().trim().max(1000).optional(),
});

const dashboardLinks: Array<{ pattern: RegExp; to: string; label: string; manual: keyof typeof manualSections.pages }> = [
  { pattern: /forecast|forecasting|projection|what[- ]if/i, to: "/resident/forecasting", label: "Open Forecasting", manual: "Forecasting" },
  { pattern: /cashflow|cash flow|cash health/i, to: "/resident/cashflow", label: "Open Cashflow Health", manual: "Cashflow Health" },
  { pattern: /income visibility|income source/i, to: "/resident/income", label: "Open Income Visibility", manual: "Income Visibility" },
  { pattern: /opening|closing|balance sheet/i, to: "/resident/balance", label: "Open Opening & Closing", manual: "Opening & Closing Balance" },
  { pattern: /drill.?down|head.?wise|vendor|category/i, to: "/resident/drilldown", label: "Open Head Drill-down", manual: "Head Drill-down" },
  { pattern: /overview|summary/i, to: "/resident/overview", label: "Open Overview", manual: "Overview" },
];

const REQUEST_TIMEOUT_MS = Number(process.env.ASSISTANT_TIMEOUT_MS || 60_000);
const GEMINI_FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL || "gemini-3.8-flash";
const assistantCache = new Map<string, { answer: string; expiresAt: number }>();
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 300;

const directQuantityRequest = /\bhow (?:much|many)\b/i;
const commandedFigureRequest = /\b(?:show|tell|give|provide|fetch|read|calculate|display)\s+(?:me\s+)?(?:the\s+)?(?:(?:current|latest|exact|total)\s+)?(?:amount|numeric value|value|figure|figures|number|total|balance|percentage|percent|rate|income|expenses?|collections?|receivables?|surplus|reserves?|corpus|maintenance)\b/i;
const currentFigureRequest = /\bwhat(?:'s| is)\s+(?:the\s+)?(?:current|latest|exact|total)\s+(?:income|expenses?|collections?|receivables?|surplus|reserves?|corpus|maintenance|balance|net position)\b|\bwhat(?:'s| is)\s+(?:the\s+)?(?:amount|numeric value|value|figure|figures|number|balance|percentage|percent|rate)\b/i;
const currencyAmount = /(?:₹|\brs\.?\s*\d|\binr\s*\d|\d[\d,]*(?:\.\d+)?\s*(?:rupees|inr)\b)/i;

function buildContext(currentView?: string, requestedPage?: keyof typeof manualSections.pages): string {
  const pageText = currentView ? manualSections.pages[currentView] : undefined;
  const requestedText = requestedPage && requestedPage !== currentView ? manualSections.pages[requestedPage] : undefined;
  return [
    manualSections.shared.howToRead,
    pageText
      ? `--- Manual section for the page the user is currently viewing (${currentView}) ---\n${pageText}`
      : "--- The user's current page isn't recognised; answer generally if possible. ---",
    requestedText ? `--- Relevant manual section (${requestedPage}) ---\n${requestedText}` : undefined,
    "--- Common Questions (FAQ) ---",
    manualSections.shared.faq,
  ].filter(Boolean).join("\n\n");
}

export function answerFromManual(question: string, currentView?: string): string | null {
  const normalized = question.toLowerCase();
  if (/^(what(?:'s| is) there|what.*dashboard|explain this page|overview of this page|what can i do here)/i.test(normalized.trim())) {
    const page = currentView ? manualSections.pages[currentView] : undefined;
    if (page) return page.replace(/\r/g, "").split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 7).join(" ");
  }
  const pageText = currentView ? manualSections.pages[currentView] : undefined;
  const combined = [pageText, manualSections.shared.howToRead, manualSections.shared.faq].filter(Boolean).join("\n\n");
  const paragraphs = combined.split(/\n{2,}/).map((part) => part.replace(/\s+/g, " ").trim()).filter((part) => part.length > 40);
  const stopWords = new Set(["what", "which", "where", "when", "about", "does", "this", "that", "with", "from", "have", "should", "please", "explain", "dashboard", "page", "the", "and", "for", "how", "can", "are", "is"]);
  const terms = [...new Set(normalized.match(/[a-z][a-z-]{3,}/g) || [])].filter((term) => !stopWords.has(term));
  if (!terms.length) return null;
  const ranked = paragraphs.map((text) => ({
    text,
    score: terms.reduce((score, term) => score + (text.toLowerCase().includes(term) ? 1 : 0), 0),
  })).filter((item) => item.score >= Math.min(2, terms.length)).sort((a, b) => b.score - a.score);
  return ranked[0]?.text || null;
}

export function asksForDashboardFigure(question: string): boolean {
  return directQuantityRequest.test(question)
    || commandedFigureRequest.test(question)
    || currentFigureRequest.test(question)
    || currencyAmount.test(question);
}

function buildPrompt(question: string, currentView: string | undefined, context: string, detailContext?: string): string {
  return `You are Munshi, a helpful assistant embedded inside PulseLedger, a housing society finance dashboard for CG Boulevard. Answer using ONLY the manual excerpts below. You do not receive live dashboard figures: never claim to have read, retrieved, or calculated them. If the user asks for an actual dashboard amount, count, percentage, balance, or other figure, politely decline and offer to explain the metric or point them to where it appears in the dashboard. For questions while the user is inside a drill-down, prioritize the CURRENT DRILL-DOWN CONTEXT. Explain the exact selected head/category/vendor/line-item level and the chart currently shown, not only the top-level dashboard. For conceptual questions, explain the idea plainly and directly using the excerpts. Never invent numbers, features, or badges. Be concise (2-4 sentences, answer directly without a preamble). If the excerpts do not cover a concept, say so and suggest checking with an admin or the full user guide rather than guessing.

MANUAL EXCERPTS:
${context}

USER'S CURRENT PAGE: ${currentView ?? "unknown"}
CURRENT DRILL-DOWN CONTEXT: ${detailContext || "none"}
USER'S QUESTION: ${question}`;
}

export async function routes(app: FastifyInstance) {
  // Registered with prefix "/api/assistant" in server.ts -- final path is
  // POST /api/assistant/ask. Auth follows the exact same pattern as every
  // other protected route (see routes/me.ts): app.auth as the preHandler,
  // req.user for whoever's asking. Any signed-in resident/admin can use it --
  // no role check needed, since Munshi only ever answers from the public
  // user manual, never from live financial data.
  app.get("/status", { preHandler: app.auth }, async (req, reply) => {
    if (!req.user.roles.includes("admin") && !req.user.roles.includes("superadmin")) return reply.code(403).send({ error: "forbidden" });
    return {
      configured: Boolean(GEMINI_API_KEY),
      model: GEMINI_MODEL,
      fallbackModel: GEMINI_FALLBACK_MODEL,
      timeoutMs: REQUEST_TIMEOUT_MS,
      cacheEntries: assistantCache.size,
    };
  });

  app.post("/ask", { preHandler: app.auth }, async (req, reply) => {
    const parsed = AskBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_question", details: parsed.error.flatten() });
    const body = parsed.data;
    const question = body.question.trim();
    const currentView = body.currentView;
    const pagePath = body.pagePath;
    const detailContext = body.detailContext;
    const requestedDashboard = dashboardLinks.find((item) => item.pattern.test(question));

    if (requestedDashboard && /where|find|open|go to|take me|what is|explain/i.test(question)) {
      return {
        answer: `You can find this in ${requestedDashboard.manual}. ${manualSections.pages[requestedDashboard.manual].split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 2).join(" ")}`,
        link: { to: requestedDashboard.to, label: requestedDashboard.label },
        source: "navigation",
      };
    }

    if (asksForDashboardFigure(question)) {
      return {
        answer: "Sorry, I can't provide, retrieve, or calculate dashboard figures. They stay in the dashboard and are not sent to Munshi's AI service. I can explain what a metric means or help you find it on the dashboard.",
      };
    }

    const localAnswer = null;

    if (!GEMINI_API_KEY) {
      app.log.warn("GEMINI_API_KEY not set -- assistant is using the local manual fallback");
      return { answer: localAnswer || "I couldn't find that in the current page guidance. Try a term from the page, or ask an admin for help.", source: "manual" };
    }

    const cacheKey = `${currentView ?? "unknown"}\n${question.toLowerCase()}`;
    const cached = assistantCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      app.log.info({ currentView }, "assistant cache hit");
      return { answer: cached.answer, source: "cache" };
    }

    const context = buildContext(currentView, requestedDashboard?.manual);
    const prompt = buildPrompt(question, currentView, context, detailContext || pagePath);
    const models = [...new Set([GEMINI_MODEL, GEMINI_FALLBACK_MODEL].filter(Boolean) as string[])];

    for (const model of models) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
        app.log.info({ model, currentView }, "calling Gemini assistant");
        const r = await fetch(url, {
          method: "POST",
          signal: controller.signal,
          headers: {
            "content-type": "application/json",
            "x-goog-api-key": GEMINI_API_KEY,
          },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.2, maxOutputTokens: 700 },
          }),
        });
        if (r.status === 404 && model !== GEMINI_FALLBACK_MODEL) {
          app.log.warn({ status: r.status, model }, "gemini model unavailable; trying fallback");
          continue;
        }
        if (r.status === 429 || r.status >= 500) {
          app.log.warn({ status: r.status, model }, "gemini transient failure; trying fallback");
          continue;
        }
        if (!r.ok) {
          const errBody = await r.text().catch(() => "");
          app.log.error({ status: r.status, model, error: errBody.slice(0, 300) }, "gemini request failed");
          break;
        }

        const data: any = await r.json();
        const text: string | undefined = data?.candidates?.[0]?.content?.parts?.map((part: any) => part?.text).filter(Boolean).join(" ");
        const answer = (text && text.trim()) || "I couldn't generate a clear answer. Please rephrase the question using a term from this page.";
        if (assistantCache.size >= MAX_CACHE_ENTRIES) assistantCache.delete(assistantCache.keys().next().value as string);
        assistantCache.set(cacheKey, { answer, expiresAt: Date.now() + CACHE_TTL_MS });
        app.log.info({ model, currentView }, "Gemini assistant response received");
        return { answer, source: "gemini", model, link: requestedDashboard ? { to: requestedDashboard.to, label: requestedDashboard.label } : undefined };
      } catch (err: any) {
        app.log.warn({ error: String(err?.message ?? err), model }, "gemini attempt failed; trying fallback");
      } finally {
        clearTimeout(timeout);
      }
    }
    const page = currentView ? manualSections.pages[currentView] : undefined;
    const pageSummary = localAnswer || (page
      ? page.replace(/\r/g, "").split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 6).join(" ")
      : "Ask about a card, badge, or chart on this page, and Munshi can explain it from the dashboard guide.");
    return { answer: pageSummary, source: "manual-fallback" };
  });
}
