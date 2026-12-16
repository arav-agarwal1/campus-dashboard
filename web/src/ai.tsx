import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { desktop, type AiProvider } from "./desktop";
import { get } from "./api";
import { send } from "./ui";

export type AiTask = "draft" | "answer" | "search" | "rank";
export type AiConfig = {
  provider: AiProvider;
  models: Record<AiProvider, Record<AiTask, string>>;
  available: Record<AiProvider, boolean>;
  usage: {
    summary: { provider: AiProvider; task: AiTask; runs: number; successes: number; input_tokens: number | null; output_tokens: number | null; cost_usd: number | null; last_used: string | null }[];
    daily: { day: string; provider: AiProvider; runs: number; tokens: number | null; cost_usd: number | null }[];
  };
};

const fallback: AiConfig = {
  provider: "claude",
  models: {
    claude: { draft: "opus", answer: "sonnet", search: "haiku", rank: "sonnet" },
    openai: { draft: "gpt-5.6-sol", answer: "gpt-5.6-luna", search: "gpt-5.6-luna", rank: "gpt-5.6-luna" },
  },
  available: { claude: false, openai: false },
  usage: { summary: [], daily: [] },
};

type AiContextValue = {
  ai: AiConfig;
  loading: boolean;
  error: string | null;
  reload: () => void;
  save: (patch: { provider?: AiProvider; models?: Partial<AiConfig["models"]> }) => Promise<void>;
};

const Context = createContext<AiContextValue | null>(null);

export const assistantName = (provider: AiProvider) => provider === "openai" ? "ChatGPT" : "Claude";

export function AiProvider({ children }: { children: React.ReactNode }) {
  const [ai, setAi] = useState(fallback);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    get<AiConfig>("/api/ai").then((value) => { setAi(value); setError(null); }).catch((e) => setError(String(e.message ?? e))).finally(() => setLoading(false));
  }, []);
  useEffect(reload, [reload]);
  useEffect(() => { desktop?.assistant.setProvider(ai.provider); }, [ai.provider]);

  const save = useCallback(async (patch: { provider?: AiProvider; models?: Partial<AiConfig["models"]> }) => {
    const value = await send<Omit<AiConfig, "usage">>("/api/ai/settings", patch);
    setAi((current) => ({ ...current, ...value }));
    setError(null);
  }, []);

  const value = useMemo(() => ({ ai, loading, error, reload, save }), [ai, loading, error, reload, save]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useAi() {
  const value = useContext(Context);
  if (!value) throw new Error("useAi must be used inside AiProvider");
  return value;
}
