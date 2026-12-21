import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "./App";
import { api } from "./api";
import { onAuthChange } from "./firebase";

const queryClient = new QueryClient();
api.bindQueryClient(queryClient);
// Every sign-in / sign-out (re)attaches the Realtime Database listener
// for that user and clears the previous user's cached state.
onAuthChange((user) => api.bindUser(user ? user.uid : null));
// নেট ফিরে এলেই আটকে থাকা লোকাল পরিবর্তনগুলো Firebase-এ সিঙ্ক হয়।
window.addEventListener("online", () => { void api.syncNow(); });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
