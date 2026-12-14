import { timingSafeEqual } from "node:crypto";
import client from "@prometheus-io/client";
import { env } from "./env.js";

const registry = new client.Registry();
let defaultMetricsStarted = false;

/**
 * Starts Node default Prometheus collectors on demand for the long-lived HTTP MCP server.
 * Kept out of module top-level so short-lived CLI processes that bundle `@kanera/mcp/server` do
 * not allocate timers or default metric collectors on every invocation.
 */
export function initMcpMetrics(): void {
  if (defaultMetricsStarted) return;
  defaultMetricsStarted = true;
  client.collectDefaultMetrics({ register: registry });
}

const httpDuration = new client.Histogram({
  name: "kanera_mcp_http_request_duration_seconds",
  help: "MCP HTTP request duration in seconds",
  labelNames: ["method", "route", "status_code"],
  buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
  registers: [registry],
});

export const mcpToolDuration = new client.Histogram({
  name: "kanera_mcp_tool_duration_seconds",
  help: "MCP tool execution duration in seconds",
  labelNames: ["tool", "outcome", "error_code"],
  buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
  registers: [registry],
});

const upstreamDuration = new client.Histogram({
  name: "kanera_mcp_upstream_request_duration_seconds",
  help: "Public API requests made by MCP tools, as seen from MCP (network + API time)",
  labelNames: ["method", "route", "phase", "status_class"],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [registry],
});

const upstreamAppDuration = new client.Histogram({
  name: "kanera_mcp_upstream_app_duration_seconds",
  help: "Public API handler time reported via Server-Timing for MCP tool requests",
  labelNames: ["method", "route", "phase"],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [registry],
});

export function observeUpstreamRequest(timing: { method: string; route: string; status: number; phase: string; durationMs: number; appMs: number | null }) {
  const statusClass = timing.status === 0 ? "none" : `${Math.floor(timing.status / 100)}xx`;
  upstreamDuration.observe({ method: timing.method, route: timing.route, phase: timing.phase, status_class: statusClass }, timing.durationMs / 1_000);
  if (timing.appMs !== null) {
    upstreamAppDuration.observe({ method: timing.method, route: timing.route, phase: timing.phase }, timing.appMs / 1_000);
  }
}

export const mcpAuthFailures = new client.Counter({
  name: "kanera_mcp_auth_failures_total",
  help: "Rejected MCP authentication attempts by reason",
  labelNames: ["reason"],
  registers: [registry],
});

const activeRequests = new client.Gauge({
  name: "kanera_mcp_active_http_requests",
  help: "Currently active MCP HTTP requests",
  registers: [registry],
});

export function observeMcpHttpRequest(method: string, route: string, statusCode: number, durationMs: number) {
  httpDuration.observe({ method, route, status_code: statusCode }, durationMs / 1_000);
}

export function trackActiveMcpRequest() {
  activeRequests.inc();
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    activeRequests.dec();
  };
}

function tokenMatches(authorization: string | undefined) {
  if (!env.METRICS_TOKEN || !authorization) return false;
  const expected = Buffer.from(`Bearer ${env.METRICS_TOKEN}`);
  const supplied = Buffer.from(authorization);
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

export async function mcpMetricsResponse(authorization: string | undefined) {
  if (!env.METRICS_ENABLED || !tokenMatches(authorization)) return null;
  return { contentType: registry.contentType, body: await registry.metrics() };
}
