/**
 * Single frontend Worker: serves the app SPA and proxies /api/* to the API
 * Worker via a service binding.
 */

import { Hono } from "hono";

interface Fetcher {
  fetch(request: Request): Promise<Response> | Response;
}

type Env = {
  ASSETS: Fetcher;
  API_SERVICE: Fetcher;
};

const app = new Hono<{ Bindings: Env }>();

app.all("/api/*", (c) => c.env.API_SERVICE.fetch(c.req.raw));
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
