import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { platform } from "./lib/platform";
import "./global.css";

if (platform.initApp()) {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
}
