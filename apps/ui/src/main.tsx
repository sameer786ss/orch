import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { native } from "./lib/native";
import "@vscode/codicons/dist/codicon.css";
import "./global.css";

if (native.initApp()) {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
