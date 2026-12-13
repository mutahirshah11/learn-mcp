import { App } from "@modelcontextprotocol/ext-apps";
import { useEffect, useRef, useState } from "react";

export interface ToolResultPayload {
  structuredContent?: Record<string, unknown>;
  content?: Array<{ type: string; text?: string }>;
  isError?: boolean;
}

export function extractStructuredData<T>(result: ToolResultPayload): T | null {
  if (result.structuredContent) {
    return result.structuredContent as T;
  }
  const text = result.content?.find((c) => c.type === "text")?.text;
  if (!text) return null;
  const jsonStart = text.indexOf("{");
  const arrStart = text.indexOf("[");
  const start =
    jsonStart >= 0 && arrStart >= 0
      ? Math.min(jsonStart, arrStart)
      : Math.max(jsonStart, arrStart);
  if (start < 0) return null;
  try {
    return JSON.parse(text.slice(start)) as T;
  } catch {
    return null;
  }
}

export function useMcpApp<T>(widgetName: string) {
  const appRef = useRef<App | null>(null);
  const [data, setData] = useState<T | null>(null);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const app = new App({ name: widgetName, version: "0.1.0" }, {});
    appRef.current = app;

    const applyTheme = (nextTheme?: string) => {
      const resolved = nextTheme === "dark" ? "dark" : "light";
      setTheme(resolved);
      document.documentElement.classList.toggle("dark", resolved === "dark");
    };

    app.ontoolresult = (result) => {
      const parsed = extractStructuredData<T>(result as ToolResultPayload);
      if (parsed) setData(parsed);
    };

    app.onhostcontextchanged = (ctx) => {
      applyTheme(ctx?.theme);
    };

    void app.connect().then(() => {
      setConnected(true);
      const ctx = app.getHostContext();
      applyTheme(ctx?.theme);
    });

    return () => {
      appRef.current = null;
    };
  }, [widgetName]);

  return { appRef, data, setData, theme, connected };
}
