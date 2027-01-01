/**
 * @file Local development server for the API package.
 */

import { Hono } from "hono";
import { logger } from "hono/logger";
import { requestId } from "hono/request-id";
import { secureHeaders } from "hono/secure-headers";
import api from "./index.js";
import type { Env } from "./lib/env.js";
import { errorHandler, notFoundHandler } from "./lib/middleware.js";

const app = new Hono<{ Bindings: Env }>();

// Error and 404 handlers (must be on top-level app)
app.onError(errorHandler);
app.notFound(notFoundHandler);

// Standard middleware
app.use(secureHeaders());
app.use(requestId());
app.use(logger());

app.route("/", api);

export default app;
