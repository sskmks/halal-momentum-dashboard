import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { Gate } from "./Paywall";
import { AskMts } from "./AskMts";
import "./theme.css";

// Standard React Query client (replaces the Muse spaceQueryClient).
// The dashboard's ~1s live poll is driven by App.tsx itself.
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // The dashboard data is already time-stamped by the server
      // (asOf); a failed refetch must not wipe the last good snapshot.
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

const rootEl = document.querySelector<HTMLElement>("[data-generated-space-root]");
if (!rootEl) {
  throw new Error("missing app root element");
}

createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <div className="app-root" data-app-root>
        <Gate>
          <App />
        </Gate>
        {/* Ask MTS sits OUTSIDE the paywall Gate: visitors who have
            not subscribed yet can still ask basic questions. */}
        <AskMts />
      </div>
    </QueryClientProvider>
  </StrictMode>,
);
