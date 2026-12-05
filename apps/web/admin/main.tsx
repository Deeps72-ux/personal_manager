/** Entry of the SERVER PORTAL pages (a separate build from the app: not a PWA). */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { PortalApp } from "../src/admin/PortalApp.tsx";
import { httpPortalApi } from "../src/admin/api.ts";
import "../src/admin/admin.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PortalApp api={httpPortalApi()} />
  </StrictMode>,
);
