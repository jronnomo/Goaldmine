"use client";

// Holds the "saved" or "archived" message above the page content, so it
// survives the refresh that swaps the content underneath it.
import { createContext, useContext, useState, type ReactNode } from "react";

const NoticeContext = createContext<(message: string) => void>(() => {});

export const useForecastNotice = () => useContext(NoticeContext);

export function ForecastNoticeHost({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useState("");
  const show = (message: string) => {
    setNotice(message);
    if (message) window.scrollTo({ top: 0 });
  };
  return (
    <NoticeContext.Provider value={show}>
      <div role="status" className="empty:hidden">
        {notice && (
          <p
            data-testid="forecast-notice"
            className="rounded-xl border border-[var(--success)] bg-[var(--card)] px-4 py-3 text-sm"
          >
            {notice}
          </p>
        )}
      </div>
      {children}
    </NoticeContext.Provider>
  );
}
