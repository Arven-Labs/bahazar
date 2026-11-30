import { QueryClientProvider } from "@tanstack/react-query";
import * as RQ from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";

import App from "./App";
import "./index.css";
import { criarQueryClient } from "./lib/queryClient";

const container = document.getElementById("root");
if (!container) {
  throw new Error("Elemento #root não encontrado em index.html");
}

criarQueryClient();
const queryClient = new RQ.QueryClient();

createRoot(container).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
