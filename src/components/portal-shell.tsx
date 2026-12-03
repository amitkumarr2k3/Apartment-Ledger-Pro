import { Link, useRouterState, useNavigate, useSearch } from "@tanstack/react-router";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useRef,
  type ReactNode,
} from "react";
import { navSections, monthlyTotals, months12, inr } from "@/lib/finance-mock";
import { getSession, signOut, type Session } from "@/lib/session";
import { useDashboardSettings, useExpenseTree, useIncomeTree } from "@/lib/hooks";
import { ProcurementInfo } from "@/components/procurement-info";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Sheet, SheetContent, SheetTrigger, SheetTitle, SheetHeader } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import {
  Home,
  BarChart3,
  Table2,
  Menu,
  ChevronLeft,
  LogOut,
  UserCircle2,
  HelpCircle,
  Activity,
  MessageSquare,
  Send,
  X,
  Bot,
  FileText,
  Sparkles,
  Minus,
  ChevronUp,
} from "lucide-react";

// ─── Period context ──────────────────────────────────────────────────────

// —————————————————————————————————————————————————————————————————————————————————————
// Help Chat (BETA) -- "Munshi"
// Answers now come from a real backend call (POST /api/assistant/ask), which
// grounds a Gemini call in the actual user manual content for whatever page
// the visitor is currently on. Previously this was a fully local, hand-
// written keyword-matching engine (kept working, but could only answer
// questions whose exact phrasing had been anticipated, and could confidently
// return a WRONG answer if an unrelated FAQ entry shared one common word
// with the question).
// Persistence: chat history, open state, and minimized state live in sessionStorage
// so they survive a route change -- PortalShell fully remounts on navigation.
// History is explicitly cleared when the user clicks X to close -- persists until
// closed, not forever.
// —————————————————————————————————————————————————————————————————————————————————————
// FIX: replaced the entire hand-written keyword-matching engine (HELP_*,
// CURATED, ROUTE_MAP, tokenScore, getBotAnswer, ~25KB of it) with a real
// backend call to /api/assistant/ask, which uses Gemini plus the actual
// user manual content as grounding. The old approach could only ever answer
// questions whose exact phrasing had been anticipated in advance, and could
// silently return a confidently WRONG answer when an unrelated FAQ entry
// happened to share one common word with the question. See handleSend()
// below for the new client-side call.
//
// ChatLink/ChatMessage are kept -- the message-bubble UI still supports an
// optional "Go to <page> ->" link on a bot reply, in case the backend ever
// wants to suggest one alongside its answer (it doesn't yet; /api/assistant/
// ask currently only returns { answer }, so link is always undefined today).
type ChatLink = { to: string; label: string };
type ChatMessage = { role: "bot" | "user"; text: string; link?: ChatLink };

const CHAT_STORAGE_PREFIX = "boulevardpulse-help-chat";
const CHAT_STORAGE_KEY = CHAT_STORAGE_PREFIX;
const CHAT_MESSAGE_LIMIT = 100;

export function restoreChatMessages(raw: string | null): ChatMessage[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const valid = parsed.filter(
      (message) =>
        message &&
        (message.role === "bot" || message.role === "user") &&
        typeof message.text === "string",
    );
    return valid.length ? valid.slice(-CHAT_MESSAGE_LIMIT) : null;
  } catch {
    return null;
  }
}

function loadStoredMessages(persona: "resident" | "admin"): ChatMessage[] | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(CHAT_STORAGE_KEY);
    return restoreChatMessages(raw);
  } catch {
    return null;
  }
}

function saveStoredMessages(persona: "resident" | "admin", messages: ChatMessage[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      CHAT_STORAGE_KEY,
      JSON.stringify(messages.slice(-CHAT_MESSAGE_LIMIT)),
    );
  } catch {
    // sessionStorage unavailable, e.g. private browsing -- chat still works, just won't persist
  }
}

function clearStoredMessages(persona: "resident" | "admin") {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(CHAT_STORAGE_KEY);
    window.sessionStorage.removeItem(CHAT_STORAGE_KEY);
  } catch {
    // ignore
  }
}

function HelpChat({
  persona,
  currentView,
  pagePath,
  detailContext,
  onClose,
}: {
  persona: "resident" | "admin";
  currentView: string;
  pagePath: string;
  detailContext: string;
  onClose: () => void;
}) {
  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    const stored = loadStoredMessages(persona);
    if (stored) return stored;
    return [
      {
        role: "bot",
        text: `Hi! I'm Munshi, your BoulevardPulse assistant. You're currently viewing **${currentView}**. Ask me anything about the cards, badges, or charts on this page -- or ask "where can I find..." something.`,
      },
    ];
  });
  const [input, setInput] = useState("");
  const [typing, setTyping] = useState(false);
  const [minimized, setMinimized] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    try {
      return window.localStorage.getItem(`${CHAT_STORAGE_PREFIX}-minimized-${persona}`) === "1";
    } catch {
      return false;
    }
  });
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, typing, minimized]);

  useEffect(() => {
    saveStoredMessages(persona, messages);
  }, [persona, messages]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(
        `${CHAT_STORAGE_PREFIX}-minimized-${persona}`,
        minimized ? "1" : "0",
      );
    } catch {
      // ignore
    }
  }, [persona, minimized]);

  async function handleSend() {
    const text = input.trim();
    if (!text || typing) return;
    setInput("");
    setMessages((prev) => [...prev, { role: "user", text }]);
    setTyping(true);
    try {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 135_000);
      let r: Response;
      try {
        r = await fetch("/api/assistant/ask", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          cache: "no-store",
          signal: controller.signal,
          body: JSON.stringify({ question: text, currentView, pagePath, detailContext }),
        });
      } finally {
        window.clearTimeout(timeout);
      }
      const data = await r.json().catch(() => null as any);
      if (!r.ok) throw new Error(data?.error || `Assistant request failed (${r.status})`);
      const answerText =
        (data && typeof data.answer === "string" && data.answer.trim()) ||
        "Sorry, I couldn't come up with an answer for that -- please try again.";
      setMessages((prev) => [...prev, { role: "bot", text: answerText, link: data?.link }]);
    } catch (error) {
      const timedOut = error instanceof DOMException && error.name === "AbortError";
      setMessages((prev) => [
        ...prev,
        {
          role: "bot",
          text: timedOut
            ? "The AI provider took longer than expected. Your question is saved—please retry; Munshi may serve the cached answer immediately."
            : "Munshi could not reach the service on this connection. Your question is saved; please check your network and retry.",
        },
      ]);
    } finally {
      setTyping(false);
    }
  }

  function handleClose() {
    onClose();
  }

  function handleClearChat() {
    clearStoredMessages(persona);
    window.localStorage.removeItem(`${CHAT_STORAGE_PREFIX}-minimized-${persona}`);
    setMessages([{ role: "bot", text: "Chat cleared. Ask Munshi anything about the dashboard." }]);
  }

  return (
    <div
      className={`flex max-w-[calc(100vw-1.5rem)] flex-col bg-card border border-border rounded-2xl shadow-2xl overflow-hidden transition-all duration-200 ${minimized ? "h-auto w-[min(280px,calc(100vw-1.5rem))]" : "h-[min(460px,calc(100dvh-6rem))] w-[min(380px,calc(100vw-1.5rem))]"}`}
    >
      <div
        className="p-4 bg-gradient-to-br from-indigo-500 to-blue-600 text-white flex items-center justify-between shrink-0 cursor-pointer"
        onClick={() => minimized && setMinimized(false)}
      >
        <div className="flex items-center gap-2 min-w-0">
          <div className="bg-white/20 p-1.5 rounded-lg shrink-0">
            <Bot className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="font-bold text-sm leading-tight flex items-center gap-1.5">
              Munshi
              <span className="text-[8px] font-bold uppercase tracking-wide bg-white/25 px-1.5 py-0.5 rounded-full shrink-0">
                Beta
              </span>
            </div>
            {!minimized && (
              <div className="text-[10px] opacity-80 flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                <span className="truncate">Viewing: {currentView}</span>
              </div>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            className="rounded-md px-2 py-1 text-[11px] text-white/80 hover:bg-white/10 hover:text-white"
            onClick={(e) => {
              e.stopPropagation();
              handleClearChat();
            }}
            aria-label="Clear cached chat"
            title="Clear cached chat"
          >
            Clear
          </button>
          <Button
            variant="ghost"
            size="icon"
            className="text-white hover:bg-white/10 h-8 w-8"
            onClick={(e) => {
              e.stopPropagation();
              setMinimized((v) => !v);
            }}
            aria-label={minimized ? "Expand chat" : "Minimize chat"}
          >
            {minimized ? <ChevronUp className="h-4 w-4" /> : <Minus className="h-4 w-4" />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="text-white hover:bg-white/10 h-8 w-8"
            onClick={(e) => {
              e.stopPropagation();
              handleClose();
            }}
            aria-label="Close chat"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {!minimized && (
        <>
          <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-3">
            {messages.map((m, i) => (
              <div
                key={i}
                className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
              >
                <div
                  className={`max-w-[85%] p-3 rounded-2xl text-sm leading-relaxed whitespace-pre-wrap break-words ${
                    m.role === "user"
                      ? "bg-indigo-600 text-white rounded-tr-none"
                      : "bg-muted text-foreground rounded-tl-none border border-border"
                  }`}
                >
                  <div>{m.text}</div>
                  {m.link && (
                    <Link
                      to={m.link.to}
                      className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                    >
                      {m.link.label} →
                    </Link>
                  )}
                </div>
              </div>
            ))}
            {typing && (
              <div className="flex justify-start">
                <div className="bg-muted border border-border rounded-2xl rounded-tl-none px-4 py-3 flex gap-1">
                  <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/60 animate-bounce [animation-delay:-0.3s]" />
                  <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/60 animate-bounce [animation-delay:-0.15s]" />
                  <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/60 animate-bounce" />
                </div>
              </div>
            )}
          </div>

          <div className="p-3 border-t border-border bg-muted/30 shrink-0 space-y-1.5">
            <div className="flex items-center gap-2">
              <input
                className="flex-1 bg-background border border-border rounded-xl px-4 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/50 transition-all"
                placeholder={
                  typing ? "Munshi is checking the page guide…" : "Ask about this dashboard..."
                }
                disabled={typing}
                maxLength={1000}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleSend()}
              />
              <Button
                size="icon"
                className="rounded-xl bg-indigo-600 hover:bg-indigo-700 shrink-0"
                onClick={handleSend}
                aria-label="Send"
                disabled={typing || !input.trim()}
              >
                <Send className="h-4 w-4" />
              </Button>
            </div>
            <p className="text-[10px] text-muted-foreground text-center leading-tight">
              Live dashboard figures stay here; they are never sent to the external AI service. Your
              question, page name and guide text are.
            </p>
            <p className="text-[10px] text-muted-foreground text-center leading-tight">
              Beta feature, still learning -- thanks for testing!
            </p>
          </div>
        </>
      )}
    </div>
  );
}

export type PeriodValue =
  "all-months" | "month-prev" | "range-3m" | "range-6m" | "range-12m" | "fy" | "fy-prev";

// Format like "Jul '26" — matches finance-mock months12 and hooks.isoMonthToLabel
const MONTH_ABBRS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
function fmtMonthLabel(d: Date): string {
  const mon = MONTH_ABBRS[d.getMonth()] ?? "Jan";
  return `${mon} '${String(d.getFullYear()).slice(-2)}`;
}
function parseMonthLabel(label: string): Date | null {
  // "Jul '26" → 2026-07
  const m = /^([A-Za-z]{3})\s'(\d{2})$/.exec(label ?? "");
  if (!m) return null;
  const monthIdx = MONTH_ABBRS.indexOf(m[1]);
  if (monthIdx < 0) return null;
  return new Date(2000 + Number(m[2]), monthIdx, 1);
}

// Dynamic reference date — "current month - 1" is the default reporting anchor.
const NOW = new Date();
const PREV_MONTH = new Date(NOW.getFullYear(), NOW.getMonth() - 1, 1);
const PREV_LABEL = fmtMonthLabel(PREV_MONTH);
const REPORTING_START = new Date(2025, 9, 1); // Oct 2025: first month with complete transaction records
// Indian FY runs Apr → Mar
function fiscalStartYearFor(d: Date): number {
  return d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
}
const FY_START_YEAR = fiscalStartYearFor(PREV_MONTH);
const FY_START = new Date(FY_START_YEAR, 3, 1);
const FY_END = new Date(FY_START_YEAR + 1, 2, 31);
const FY_LABEL = `FY ${FY_START_YEAR}-${String(FY_START_YEAR + 1).slice(-2)}`;
const PREV_FY_START_YEAR = FY_START_YEAR - 1;
const PREV_FY_LABEL = `FY ${PREV_FY_START_YEAR}-${String(PREV_FY_START_YEAR + 1).slice(-2)}`;

type PeriodMeta = { label: string; count: number };
const periodConfig: Record<PeriodValue, PeriodMeta> = {
  "all-months": { label: "All available months", count: Number.MAX_SAFE_INTEGER },
  "month-prev": { label: "Previous month", count: 1 },
  "range-3m": { label: "Last 3 months", count: 3 },
  "range-6m": { label: "Last 6 months", count: 6 },
  "range-12m": { label: "Last 12 months", count: 12 },
  fy: { label: FY_LABEL, count: 12 },
  "fy-prev": { label: PREV_FY_LABEL, count: 12 },
};

const adminPeriodValues: PeriodValue[] = [
  "all-months",
  "month-prev",
  "range-3m",
  "range-6m",
  "range-12m",
  "fy",
  "fy-prev",
];
const residentPeriodValues: PeriodValue[] = ["all-months", "fy"];

function labelForItem(x: unknown, i: number, fallback: string[]): string {
  if (x && typeof x === "object" && "month" in (x as any) && typeof (x as any).month === "string") {
    return (x as any).month as string;
  }
  return fallback[i] ?? "";
}

function anchorIndex(labels: string[]): number {
  if (labels.length === 0) return -1;
  const exact = labels.indexOf(PREV_LABEL);
  if (exact >= 0) return exact;

  const prevTime = PREV_MONTH.getTime();
  let best = -1;
  let bestTime = Number.NEGATIVE_INFINITY;
  labels.forEach((label, i) => {
    const d = parseMonthLabel(label);
    if (!d) return;
    const t = d.getTime();
    if (t <= prevTime && t > bestTime) {
      best = i;
      bestTime = t;
    }
  });
  return best >= 0 ? best : labels.length - 1;
}

export function selectCompletedPeriodIndices(
  period: PeriodValue,
  labels: string[],
  referenceMonth = PREV_MONTH,
): number[] {
  const completed = labels
    .map((label, index) => ({ label, index, date: parseMonthLabel(label) }))
    .filter((item) => item.date && item.date <= referenceMonth);
  if (period === "all-months") {
    return completed
      .filter((item) => item.date && item.date >= REPORTING_START)
      .map((item) => item.index);
  }
  const anchor = anchorIndex(labels);
  if (anchor < 0) return [];

  if (period === "fy") {
    // Always derive FY boundaries from PREV_MONTH (the canonical reference date),
    // not from the anchor in the data. When backend data ends before PREV_MONTH,
    // using the anchor date gives the wrong fiscal year.
    const fyStartYear = fiscalStartYearFor(PREV_MONTH);
    const fyStart = new Date(fyStartYear, 3, 1);
    const fyEnd = new Date(fyStartYear + 1, 2, 31);
    return labels
      .map((l, i) => ({ i, d: parseMonthLabel(l) }))
      .filter(({ d }) => d && d >= fyStart && d >= REPORTING_START && d <= fyEnd && d <= PREV_MONTH)
      .map(({ i }) => i);
  }
  if (period === "fy-prev") {
    const fyStartYear = fiscalStartYearFor(PREV_MONTH) - 1;
    const fyStart = new Date(fyStartYear, 3, 1);
    const fyEnd = new Date(fyStartYear + 1, 2, 31);
    return labels
      .map((l, i) => ({ i, d: parseMonthLabel(l) }))
      .filter(({ d }) => d && d >= fyStart && d >= REPORTING_START && d <= fyEnd && d <= PREV_MONTH)
      .map(({ i }) => i);
  }
  if (period === "month-prev") {
    return [anchor];
  }
  const count = periodConfig[period].count;
  const start = Math.max(0, anchor - count + 1);
  return labels
    .slice(start, anchor + 1)
    .map((_, i) => start + i)
    .filter((index) => {
      const date = parseMonthLabel(labels[index]);
      return date ? date >= REPORTING_START && date <= PREV_MONTH : false;
    });
}

type PeriodCtx = {
  value: PeriodValue;
  count: number;
  label: string;
  labels: string[]; // month labels within selected period (fallback: months12)
  activeLabels: string[];
  sliceMonthly: <T>(arr: T[]) => T[];
  priorSliceMonthly: <T>(arr: T[]) => T[];
  view: "chart" | "number";
  setView: (v: "chart" | "number") => void;
};
const Ctx = createContext<PeriodCtx | null>(null);
export function usePeriod(): PeriodCtx {
  return (
    useContext(Ctx) ?? {
      value: "fy",
      count: 12,
      label: FY_LABEL,
      labels: months12,
      activeLabels: months12,
      sliceMonthly: (a) => a,
      priorSliceMonthly: () => [],
      view: "chart",
      setView: () => {},
    }
  );
}

function SidebarNav({
  pathname,
  persona,
  switchPersona,
  onNavigate,
  session,
  visibleSections,
}: {
  pathname: string;
  persona: "resident" | "admin";
  switchPersona: (p: "resident" | "admin") => void;
  onNavigate?: () => void;
  session: Session | null;
  visibleSections: typeof navSections;
}) {
  const isAdmin = session?.role === "admin" || session?.role === "superadmin";
  return (
    <>
      <div className="p-6 mb-2 border-b border-border space-y-4">
        <Link
          to="/"
          onClick={onNavigate}
          className="group flex items-center gap-3 transition-all duration-200"
        >
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-[#0082c9] to-[#005f91] text-white shadow-md shadow-blue-500/20 group-hover:scale-105 transition-transform">
            <Activity className="h-6 w-6" strokeWidth={2.5} />
          </div>
          <div className="flex flex-col">
            <span className="text-xl font-black leading-none tracking-tight text-slate-900 dark:text-white">
              Boulevard<span className="text-[#0082c9]">Pulse</span>
            </span>
            <span className="text-[10px] font-bold text-slate-500 uppercase tracking-[0.15em] mt-1">
              CG Boulevard
            </span>
          </div>
        </Link>
        {isAdmin && (
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-1.5">
              Viewing as
            </div>
            <ToggleGroup
              type="single"
              value={persona}
              onValueChange={(v) => v && (switchPersona(v as "resident" | "admin"), onNavigate?.())}
              className="w-full grid grid-cols-2"
              aria-label="Switch persona"
            >
              <ToggleGroupItem
                value="resident"
                size="sm"
                className="text-xs data-[state=on]:bg-cyan-500/10 data-[state=on]:text-cyan-700 dark:data-[state=on]:text-cyan-400 data-[state=on]:border-cyan-500/40"
              >
                🏠 Resident
              </ToggleGroupItem>
              <ToggleGroupItem
                value="admin"
                size="sm"
                className="text-xs data-[state=on]:bg-violet-500/10 data-[state=on]:text-violet-700 dark:data-[state=on]:text-violet-400 data-[state=on]:border-violet-500/40"
              >
                🔧 Admin
              </ToggleGroupItem>
            </ToggleGroup>
          </div>
        )}
      </div>
      <nav className="p-3 space-y-6">
        {visibleSections.map((s) => {
          const isCurrent = s.tone === persona;
          const dot = s.tone === "resident" ? "bg-cyan-500" : "bg-violet-500";
          const activeTint =
            s.tone === "resident"
              ? "bg-cyan-500/10 text-cyan-800 dark:text-cyan-300 border-l-2 border-cyan-500"
              : "bg-violet-500/10 text-violet-800 dark:text-violet-300 border-l-2 border-violet-500";
          return (
            <div key={s.label} className={isCurrent ? "" : "opacity-50"}>
              <div className="px-2 mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-2">
                <span className={`h-2 w-2 rounded-full ${dot}`} />
                {s.label}
                {isCurrent && (
                  <span className="ml-auto text-[9px] font-medium text-foreground/70 border border-border rounded px-1">
                    current
                  </span>
                )}
              </div>
              <ul className="space-y-1">
                {s.items.map((it) => {
                  const active = pathname === it.to;
                  return (
                    <li key={it.to}>
                      <Link
                        to={it.to}
                        search={((prev: any) => ({ period: prev.period, view: prev.view })) as any}
                        onClick={onNavigate}
                        aria-current={active ? "page" : undefined}
                        className={`block rounded-md px-3 py-2 text-sm transition-colors ${
                          active
                            ? `${activeTint} font-medium`
                            : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                        }`}
                      >
                        <div className="flex items-center gap-1.5">
                          {it.icon && <span aria-hidden="true">{it.icon}</span>}
                          <span>{it.label}</span>
                        </div>
                        {it.req && <div className="text-[10px] font-mono opacity-70">{it.req}</div>}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </nav>
    </>
  );
}

// ⌘K palette — jump to any screen, head, category, or vendor
function CommandPalette({
  open,
  onOpenChange,
  sections,
  persona,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  sections: typeof navSections;
  persona: "resident" | "admin";
}) {
  const navigate = useNavigate();
  const { data: expenseTree = [] } = useExpenseTree();
  const { data: incomeTree = [] } = useIncomeTree();
  const drilldownPath = persona === "admin" ? "/admin/drilldown" : "/resident/drilldown";
  const go = (opts: Parameters<typeof navigate>[0]) => {
    onOpenChange(false);
    navigate(opts);
  };
  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <CommandInput placeholder="Jump to a screen, head, category, or vendor…" />
      <CommandList>
        <CommandEmpty>No matches.</CommandEmpty>
        {sections.map((s) => (
          <CommandGroup key={s.label} heading={s.label}>
            {s.items.map((it) => (
              <CommandItem
                key={it.to}
                value={`${s.label} ${it.label} ${it.req ?? ""}`}
                onSelect={() =>
                  go({
                    to: it.to,
                    search: ((prev: any) => ({ period: prev.period, view: prev.view })) as any,
                  })
                }
              >
                <span
                  className={`mr-2 h-2 w-2 rounded-full ${s.tone === "resident" ? "bg-cyan-500" : "bg-violet-500"}`}
                />
                {it.icon && (
                  <span className="mr-1.5" aria-hidden="true">
                    {it.icon}
                  </span>
                )}
                <span>{it.label}</span>
                {it.req && (
                  <span className="ml-auto text-[10px] font-mono opacity-60">{it.req}</span>
                )}
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
        <CommandSeparator />
        <CommandGroup heading="Drill into expense">
          {expenseTree.map((c) => (
            <div key={`e-${c.name}`} className="hidden items-center gap-1 has-[[cmdk-item]]:flex">
              <CommandItem
                className="min-w-0 flex-1"
                value={`expense ${c.name}`}
                onSelect={() =>
                  go({
                    to: drilldownPath,
                    search: ((prev: any) => ({
                      ...prev,
                      head: "expense",
                      category: c.name,
                      vendor: undefined,
                      line: undefined,
                    })) as any,
                  })
                }
              >
                <span className="text-xs text-rose-500 mr-2">expense</span>
                <span className="min-w-0 break-words">{c.name}</span>
              </CommandItem>
              <span
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.stopPropagation();
                }}
              >
                <ProcurementInfo name={c.name} persona={persona} />
              </span>
            </div>
          ))}
        </CommandGroup>
        <CommandGroup heading="Drill into income">
          {incomeTree.map((c) => (
            <div key={`i-${c.name}`} className="hidden items-center gap-1 has-[[cmdk-item]]:flex">
              <CommandItem
                className="min-w-0 flex-1"
                value={`income ${c.name}`}
                onSelect={() =>
                  go({
                    to: drilldownPath,
                    search: ((prev: any) => ({
                      ...prev,
                      head: "income",
                      category: c.name,
                      vendor: undefined,
                      line: undefined,
                    })) as any,
                  })
                }
              >
                <span className="text-xs text-emerald-500 mr-2">income</span>
                <span className="min-w-0 break-words">{c.name}</span>
              </CommandItem>
              <span
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.stopPropagation();
                }}
              >
                <ProcurementInfo name={c.name} persona={persona} />
              </span>
            </div>
          ))}
        </CommandGroup>
        <CommandGroup heading="Vendors">
          {expenseTree
            .flatMap((c) => c.vendors.map((v) => ({ v, c })))
            .map(({ v, c }) => (
              <div
                key={`${c.name}-${v.name}`}
                className="hidden items-center gap-1 has-[[cmdk-item]]:flex"
              >
                <CommandItem
                  className="min-w-0 flex-1 flex-wrap"
                  value={`vendor ${v.name} ${c.name}`}
                  onSelect={() =>
                    go({
                      to: drilldownPath,
                      search: ((prev: any) => ({
                        ...prev,
                        head: "expense",
                        category: c.name,
                        vendor: v.name,
                        line: undefined,
                      })) as any,
                    })
                  }
                >
                  <span className="min-w-0 break-words text-xs text-muted-foreground mr-2">
                    {c.name}
                  </span>
                  <span className="min-w-0 break-words">{v.name}</span>
                </CommandItem>
                <span
                  onKeyDown={(event) => {
                    if (event.key === "Enter") event.stopPropagation();
                  }}
                >
                  {v.name !== c.name && <ProcurementInfo name={v.name} persona={persona} />}
                </span>
                <span
                  onKeyDown={(event) => {
                    if (event.key === "Enter") event.stopPropagation();
                  }}
                >
                  <ProcurementInfo name={c.name} persona={persona} />
                </span>
              </div>
            ))}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}

export function PortalShell({
  title,
  reqIds = "",
  persona,
  children,
  showViewToggle = true,
}: {
  title: string;
  reqIds?: string;
  persona: "resident" | "admin";
  children: ReactNode;
  showViewToggle?: boolean;
}) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as {
    period?: string;
    view?: string;
    head?: string;
    category?: string;
    vendor?: string;
    line?: string;
  };
  const [session, setSession] = useState<Session | null>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
    const refresh = () => setSession(getSession());
    refresh();
    window.addEventListener("apf-session-change", refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener("apf-session-change", refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);

  // FIX (2026-08-15): default period changed from "Last 12 months" to "fy"
  // (current fiscal year, dynamically computed from today's date via
  // fiscalStartYearFor) -- applies to every persona/role since this is the
  // single shared PortalShell used by both admin and resident routes.
  const hasAdminFilters = mounted && (session?.role === "admin" || session?.role === "superadmin");
  const periodValues = hasAdminFilters ? adminPeriodValues : residentPeriodValues;
  const requestedPeriod =
    (search.period as PeriodValue) in periodConfig ? (search.period as PeriodValue) : "fy";
  const period: PeriodValue = periodValues.includes(requestedPeriod) ? requestedPeriod : "fy";
  const view: "chart" | "number" = search.view === "number" ? "number" : "chart";
  const setPeriod = (v: PeriodValue) =>
    navigate({
      to: pathname,
      search: ((prev: any) => ({ ...prev, period: v })) as any,
      replace: false,
    });
  const setView = (v: "chart" | "number") =>
    navigate({
      to: pathname,
      search: ((prev: any) => ({ ...prev, view: v })) as any,
      replace: true,
    });
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [chatOpen, setChatOpenState] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    try {
      return window.sessionStorage.getItem("boulevardpulse-help-chat-open") === "1";
    } catch {
      return false;
    }
  });
  const setChatOpen = (v: boolean) => {
    setChatOpenState(v);
    if (typeof window !== "undefined") {
      try {
        window.sessionStorage.setItem("boulevardpulse-help-chat-open", v ? "1" : "0");
      } catch {
        // ignore -- sessionStorage may be unavailable (e.g. private browsing)
      }
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const periodCtx = useMemo<PeriodCtx>(() => {
    const { count, label } = periodConfig[period];
    const labelsInPeriod = selectCompletedPeriodIndices(period, months12).map((i) => months12[i]);
    return {
      value: period,
      count,
      label,
      labels: labelsInPeriod,
      activeLabels: labelsInPeriod,
      sliceMonthly: <T,>(arr: T[]): T[] => {
        const derivedLabels = arr.map((x, i) => labelForItem(x, i, months12));
        const idxs = selectCompletedPeriodIndices(period, derivedLabels);
        return idxs.map((i) => arr[i]);
      },
      priorSliceMonthly: <T,>(arr: T[]): T[] => {
        const derivedLabels = arr.map((x, i) => labelForItem(x, i, months12));
        const idxs = selectCompletedPeriodIndices(period, derivedLabels);
        if (idxs.length === 0) return [];
        const first = idxs[0];
        const start = Math.max(0, first - idxs.length);
        return arr.slice(start, first);
      },
      view,
      setView,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period, view]);

  // FIX (2026-08-15): plain "admin" now sees Admin Dashboards but not
  // Admin Controls (Transactions CRUD, Residents & Whitelist, Dashboard
  // Controls, Audit Trail, ...). Only superadmin sees Controls sections.
  // isAdmin means "admin or above" so the persona toggle and Admin
  // *dashboards* still work for plain admins.
  const isSuperAdmin = session?.role === "superadmin";
  const isAdmin = session?.role === "admin" || isSuperAdmin;
  const { data: remoteDashboardSettings, isLoading: settingsLoading } = useDashboardSettings();
  // Dashboard Controls restrict residents only; admins and superadmins always see every resident dashboard.
  const residentRestricted = mounted && session?.role === "resident";
  const dashboardSettings = residentRestricted ? remoteDashboardSettings : undefined;
  const settingsPending = residentRestricted && settingsLoading;
  const availableNavSections = isAdmin
    ? navSections.filter((s) => s.group !== "controls" || isSuperAdmin)
    : navSections.filter((s) => s.tone === "resident");
  const visibleNavSections = availableNavSections.map((section) =>
    section.tone === "resident"
      ? {
          ...section,
          items: section.items.filter(
            (item) =>
              dashboardSettings?.find(
                (row) => row.dashboard_key === item.to.slice(1).replace("/", "."),
              )?.enabled !== false,
          ),
        }
      : section,
  );

  const currentViewLabel =
    navSections.flatMap((s) => s.items).find((it) => it.to === pathname)?.label ?? title;
  const detailContext = [search.head, search.category, search.vendor, search.line]
    .filter(Boolean)
    .join(" > ");

  const personaSections = visibleNavSections.filter((s) => s.tone === persona);
  const personaItems = personaSections.flatMap((s) => s.items);
  const accent =
    persona === "resident"
      ? "border-cyan-500 text-cyan-700 dark:text-cyan-400"
      : "border-violet-500 text-violet-700 dark:text-violet-400";

  const residentFirst = visibleNavSections.find((s) => s.tone === "resident")?.items[0]?.to;
  const adminFirst = navSections.find((s) => s.tone === "admin")?.items[0]?.to ?? "/";
  // Only for /resident/* URLs: during navigation away, the outgoing resident shell briefly sees the new path.
  const unavailableResidentPage =
    residentRestricted &&
    persona === "resident" &&
    !settingsPending &&
    pathname.startsWith("/resident/") &&
    !visibleNavSections.some(
      (section) =>
        section.tone === "resident" && section.items.some((item) => item.to === pathname),
    );
  useEffect(() => {
    if (unavailableResidentPage && residentFirst) navigate({ to: residentFirst, replace: true });
  }, [unavailableResidentPage, residentFirst, navigate]);
  const switchPersona = (next: "resident" | "admin") => {
    if (next === persona) return;
    if (next === "admin" && !isAdmin) return; // guard: residents cannot become admin
    const currentIdx = personaItems.findIndex((it) => it.to === pathname);
    const otherItems = visibleNavSections.filter((s) => s.tone === next).flatMap((s) => s.items);
    const target = otherItems[currentIdx]?.to ?? (next === "resident" ? residentFirst : adminFirst);
    if (!target) return;
    navigate({
      to: target as string,
      search: ((prev: any) => ({ period: prev.period, view: prev.view })) as any,
    });
  };

  const handleSignOut = () => {
    signOut();
    window.location.replace("/login");
  };

  return (
    <Ctx.Provider value={periodCtx}>
      <TooltipProvider delayDuration={200}>
        <CommandPalette
          open={paletteOpen}
          onOpenChange={setPaletteOpen}
          sections={visibleNavSections}
          persona={persona}
        />
        <div className="min-h-screen bg-background text-foreground">
          <aside className="hidden lg:flex lg:flex-col fixed inset-y-0 left-0 w-64 border-r border-border bg-card overflow-y-auto no-print">
            <SidebarNav
              pathname={pathname}
              persona={persona}
              switchPersona={switchPersona}
              session={session}
              visibleSections={visibleNavSections}
            />
          </aside>

          <main className="lg:pl-64">
            <header className="sticky top-0 z-10 border-b border-border bg-background/80 backdrop-blur no-print">
              <div className="px-4 sm:px-8 pt-2 sm:pt-3 flex items-center justify-between gap-2 text-xs">
                <Link
                  to="/"
                  className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground transition-colors"
                >
                  <ChevronLeft className="h-3.5 w-3.5" /> Dashboard home
                </Link>
                <span className="text-muted-foreground truncate hidden sm:inline">
                  Viewing: <span className="text-foreground">{periodCtx.label}</span>
                </span>
              </div>
              <div className="px-4 sm:px-8 py-2 sm:py-3 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 sm:gap-4">
                <div className="flex min-w-0 items-center gap-2 sm:gap-3">
                  <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
                    <SheetTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="lg:hidden shrink-0 hover:bg-accent/80 transition-colors"
                        aria-label="Open navigation menu"
                      >
                        <Menu className="h-5 w-5" />
                      </Button>
                    </SheetTrigger>
                    <SheetContent side="left" className="p-0 w-72 overflow-y-auto">
                      <SheetHeader className="sr-only">
                        <SheetTitle>Navigation</SheetTitle>
                      </SheetHeader>
                      <SidebarNav
                        pathname={pathname}
                        persona={persona}
                        switchPersona={switchPersona}
                        session={session}
                        visibleSections={visibleNavSections}
                        onNavigate={() => setMobileOpen(false)}
                      />
                    </SheetContent>
                  </Sheet>
                  <h1 className="sr-only">{title}</h1>
                </div>
                <div className="flex items-center gap-2 sm:gap-3 shrink-0">
                  {session && (
                    <div className="hidden sm:flex items-center gap-2 rounded-xl border border-border bg-card px-2 py-1.5 shadow-sm">
                      <UserCircle2 className="h-6 w-6 text-muted-foreground" />
                      <div className="min-w-0">
                        <div
                          className="text-xs font-medium leading-tight truncate max-w-[180px]"
                          title={session.name}
                        >
                          {session.name}
                        </div>
                        <div className="text-[10px] text-muted-foreground leading-tight truncate max-w-[180px]">
                          {session.flatCode ? `Flat ${session.flatCode} · ` : ""}
                          {session.role}
                        </div>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        aria-label="Sign out"
                        onClick={handleSignOut}
                      >
                        <LogOut className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  )}
                  {/* Persona switcher: admin-only, visible md–lg (no sidebar yet) */}
                  {isAdmin && (
                    <div
                      className="hidden md:flex lg:hidden items-center gap-2"
                      role="group"
                      aria-label="Viewing as persona"
                    >
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                        Mode
                      </span>
                      <ToggleGroup
                        type="single"
                        value={persona}
                        onValueChange={(v) => v && switchPersona(v as "resident" | "admin")}
                        aria-label="Switch persona"
                      >
                        <ToggleGroupItem
                          value="resident"
                          size="sm"
                          aria-label="View as Resident"
                          className="text-xs data-[state=on]:bg-cyan-500/10 data-[state=on]:text-cyan-700 dark:data-[state=on]:text-cyan-400"
                        >
                          🏠 Resident
                        </ToggleGroupItem>
                        <ToggleGroupItem
                          value="admin"
                          size="sm"
                          aria-label="View as Admin"
                          className="text-xs data-[state=on]:bg-violet-500/10 data-[state=on]:text-violet-700 dark:data-[state=on]:text-violet-400"
                        >
                          🔧 Admin
                        </ToggleGroupItem>
                      </ToggleGroup>
                    </div>
                  )}
                  <div className="flex items-center gap-1.5 rounded-xl border border-border/70 bg-muted/40 p-1 shadow-sm">
                    <Select value={period} onValueChange={(v) => setPeriod(v as PeriodValue)}>
                      <SelectTrigger className="w-[130px] sm:w-[180px] border-none bg-background shadow-none focus:ring-1 focus:ring-primary/40">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {periodValues.map((k) => (
                          <SelectItem key={k} value={k}>
                            {periodConfig[k].label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {showViewToggle && (
                      <ToggleGroup
                        type="single"
                        value={view}
                        onValueChange={(v) => v && setView(v as "chart" | "number")}
                        className="bg-background rounded-lg"
                      >
                        <ToggleGroupItem
                          value="chart"
                          size="sm"
                          aria-label="Chart view"
                          className="data-[state=on]:bg-primary data-[state=on]:text-primary-foreground transition-colors"
                        >
                          <BarChart3 className="h-4 w-4" />
                        </ToggleGroupItem>
                        <ToggleGroupItem
                          value="number"
                          size="sm"
                          aria-label="Number view"
                          className="data-[state=on]:bg-primary data-[state=on]:text-primary-foreground transition-colors"
                        >
                          <Table2 className="h-4 w-4" />
                        </ToggleGroupItem>
                      </ToggleGroup>
                    )}
                  </div>
                </div>
              </div>
              <div className="px-4 sm:hidden pb-3 space-y-2">
                {session && (
                  <div className="flex items-center justify-between rounded-lg border border-border bg-card px-3 py-2">
                    <div className="min-w-0">
                      <div
                        className="text-xs font-medium truncate max-w-[min(60vw,240px)]"
                        title={session.name}
                      >
                        {session.name}
                      </div>
                      <div className="text-[10px] text-muted-foreground truncate">
                        {session.flatCode ? `Flat ${session.flatCode} · ` : ""}
                        {session.role}
                      </div>
                    </div>
                    <Button variant="ghost" size="sm" className="h-7 px-2" onClick={handleSignOut}>
                      <LogOut className="h-3.5 w-3.5 mr-1" /> Sign out
                    </Button>
                  </div>
                )}
                {isAdmin && (
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground shrink-0">
                      Mode
                    </span>
                    <ToggleGroup
                      type="single"
                      value={persona}
                      onValueChange={(v) => v && switchPersona(v as "resident" | "admin")}
                      className="flex-1 grid grid-cols-2"
                      aria-label="Switch persona"
                    >
                      <ToggleGroupItem
                        value="resident"
                        size="sm"
                        aria-label="View as Resident"
                        className="text-xs data-[state=on]:bg-cyan-500/10 data-[state=on]:text-cyan-700 dark:data-[state=on]:text-cyan-400 data-[state=on]:border-cyan-500/40"
                      >
                        🏠 Resident
                      </ToggleGroupItem>
                      <ToggleGroupItem
                        value="admin"
                        size="sm"
                        aria-label="View as Admin"
                        className="text-xs data-[state=on]:bg-violet-500/10 data-[state=on]:text-violet-700 dark:data-[state=on]:text-violet-400 data-[state=on]:border-violet-500/40"
                      >
                        🔧 Admin
                      </ToggleGroupItem>
                    </ToggleGroup>
                  </div>
                )}
                <Select
                  value={personaItems.find((it) => it.to === pathname)?.to ?? ""}
                  onValueChange={(to) => {
                    if (to && to !== pathname)
                      navigate({
                        to: to as string,
                        search: ((prev: any) => ({ period: prev.period, view: prev.view })) as any,
                      });
                  }}
                >
                  <SelectTrigger className="w-full" aria-label={`Jump to ${persona} section`}>
                    <SelectValue placeholder="Jump to section" />
                  </SelectTrigger>
                  <SelectContent>
                    {personaSections.map((section) => (
                      <div key={section.label}>
                        {personaSections.length > 1 && (
                          <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                            {section.label}
                          </div>
                        )}
                        {section.items.map((it) => (
                          <SelectItem key={it.to} value={it.to}>
                            {it.label}
                            <span className="ml-2 text-[10px] font-mono opacity-60">{it.req}</span>
                          </SelectItem>
                        ))}
                      </div>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <nav
                className="hidden sm:flex px-4 sm:px-8 items-center gap-1 overflow-x-auto scrollbar-none"
                aria-label={`${persona} sections`}
              >
                {personaSections.map((section, si) => (
                  <div key={section.label} className="flex items-center gap-1">
                    {si > 0 && (
                      <>
                        <span className="mx-2 h-4 w-px bg-border" aria-hidden />
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground whitespace-nowrap mr-1">
                          {section.group === "controls" ? "Controls" : "Dashboards"}
                        </span>
                      </>
                    )}
                    {section.items.map((it) => {
                      const active = pathname === it.to;
                      const activeBg = persona === "resident" ? "bg-cyan-500/5" : "bg-violet-500/5";
                      return (
                        <Link
                          key={it.to}
                          to={it.to}
                          search={
                            ((prev: any) => ({ period: prev.period, view: prev.view })) as any
                          }
                          aria-current={active ? "page" : undefined}
                          className={`whitespace-nowrap px-3 py-2 -mb-px border-b-2 text-sm transition-colors ${
                            active
                              ? `${accent} ${activeBg} font-medium`
                              : "border-transparent text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          {it.icon && (
                            <span className="mr-1.5" aria-hidden="true">
                              {it.icon}
                            </span>
                          )}
                          {it.label}
                        </Link>
                      );
                    })}
                  </div>
                ))}
              </nav>
            </header>
            {(reqIds || title) && (
              <div className="print-header hidden">
                <h1 className="text-2xl font-semibold">{title}</h1>
                {reqIds && (
                  <p className="text-sm text-muted-foreground font-mono">
                    {reqIds} · {periodCtx.label}
                  </p>
                )}
              </div>
            )}
            <div className="p-4 sm:p-6 xl:p-8 space-y-6 w-full max-w-[1680px] mx-auto">
              {persona === "resident" && settingsPending
                ? "Loading dashboards..."
                : unavailableResidentPage
                  ? "No resident dashboards are available."
                  : children}
            </div>
          </main>
        </div>

        {/* Floating help launcher -- fixed to the viewport, always visible on every
        page regardless of scroll position. Clicking it opens a CONTROLLED menu
        (menuOpen) that closes immediately on selection. Chat history persists
        locally until the user explicitly uses Clear. */}
        <div className="fixed bottom-3 right-3 sm:bottom-6 sm:right-6 z-50 flex max-w-[calc(100vw-1.5rem)] flex-col items-end gap-3">
          {chatOpen && (
            <HelpChat
              persona={isAdmin ? "admin" : "resident"}
              currentView={currentViewLabel}
              pagePath={pathname}
              detailContext={detailContext}
              onClose={() => setChatOpen(false)}
            />
          )}

          <Popover open={menuOpen} onOpenChange={setMenuOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label="How to read this dashboard"
                className="flex items-center gap-2 rounded-full bg-gradient-to-br from-indigo-500 to-blue-600 pl-3 pr-3 py-3 sm:pr-4 text-white shadow-lg shadow-indigo-500/30 transition-all duration-200 hover:scale-105 hover:shadow-xl hover:shadow-indigo-500/40 active:scale-95"
              >
                <span className="relative flex h-5 w-5 shrink-0 items-center justify-center">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-white/40 opacity-75" />
                  <HelpCircle className="relative h-5 w-5" />
                </span>
                <span className="hidden sm:inline text-sm font-medium whitespace-nowrap">
                  Need help?
                </span>
              </button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              side="top"
              className="w-60 p-2 rounded-2xl border-border shadow-xl"
            >
              <div className="grid gap-1">
                <Button
                  variant="ghost"
                  className="justify-start gap-2 rounded-xl text-sm h-11"
                  onClick={() => {
                    setMenuOpen(false);
                    window.open(
                      isAdmin
                        ? "/dashboard-user-guide-admin.html"
                        : "/dashboard-user-guide-resident.html",
                      "_blank",
                      "noopener,noreferrer",
                    );
                  }}
                >
                  <FileText className="h-4 w-4 text-blue-500" />
                  Read User Guide
                </Button>
                <Button
                  variant="ghost"
                  className="justify-start gap-2 rounded-xl text-sm h-11"
                  onClick={() => {
                    setMenuOpen(false);
                    setChatOpen(true);
                  }}
                >
                  <div className="relative">
                    <MessageSquare className="h-4 w-4 text-indigo-500" />
                    <Sparkles className="h-2 w-2 text-amber-400 absolute -top-1 -right-1" />
                  </div>
                  <span className="flex items-center gap-1.5">
                    Chat with Munshi
                    <Badge
                      variant="outline"
                      className="text-[9px] px-1 py-0 h-4 leading-none border-amber-500/40 text-amber-600 dark:text-amber-400 font-semibold"
                    >
                      Beta
                    </Badge>
                  </span>
                </Button>
              </div>
            </PopoverContent>
          </Popover>
        </div>
      </TooltipProvider>
    </Ctx.Provider>
  );
}

export function EmptyLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Button asChild variant="link" className="px-0">
      <Link to={to}>{children}</Link>
    </Button>
  );
}

// Re-export helpers callers may want.
export { monthlyTotals, months12, inr };
