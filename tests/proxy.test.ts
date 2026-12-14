import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRouterProxyServer } from "../src/proxy/server.js";

const tempDirs: string[] = [];
const openServers: http.Server[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-router-proxy-"));
  tempDirs.push(dir);
  return dir;
}

async function listenServer(server: http.Server): Promise<string> {
  openServers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind ephemeral port");
  }
  return `http://127.0.0.1:${addr.port}`;
}

async function closeServer(server: http.Server): Promise<void> {
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
}

afterEach(async () => {
  await Promise.all(openServers.splice(0).map((s) => closeServer(s)));
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

interface RecordedUpstreamRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  bodyText: string;
}

function createMockUpstream(
  handler: (
    req: RecordedUpstreamRequest,
    res: http.ServerResponse
  ) => void | Promise<void>
): { server: http.Server; requests: RecordedUpstreamRequest[] } {
  const requests: RecordedUpstreamRequest[] = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    }
    const recorded: RecordedUpstreamRequest = {
      method: req.method ?? "GET",
      url: req.url ?? "/",
      headers: req.headers,
      bodyText: Buffer.concat(chunks).toString("utf8"),
    };
    requests.push(recorded);
    await handler(recorded, res);
  });
  return { server, requests };
}

describe("HTTP Routing Proxy (src/proxy/server.ts)", () => {
  it("serves /healthz JSON and /metrics in both Prometheus text and JSON formats", async () => {
    const dir = createTempDir();
    const { server: upstream } = createMockUpstream((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
    });
    const upstreamUrl = await listenServer(upstream);
    const { server: proxy } = createRouterProxyServer({
      dataDir: dir,
      upstreamBaseUrl: upstreamUrl,
    });
    const proxyUrl = await listenServer(proxy);

    const healthRes = await fetch(`${proxyUrl}/healthz`);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as {
      status: string;
      circuits: Record<string, { state: string }>;
      budget: { dailySpendUsd: number };
    };
    expect(healthJson.status).toBe("ok");
    expect(healthJson.circuits["gemini-4-carbon"]?.state).toBe("closed");
    expect(typeof healthJson.budget.dailySpendUsd).toBe("number");

    const promRes = await fetch(`${proxyUrl}/metrics`);
    expect(promRes.status).toBe(200);
    expect(promRes.headers.get("content-type")).toContain("text/plain");
    const promText = await promRes.text();
    expect(promText).toContain("# TYPE gemini_router_requests_total counter");
    expect(promText).toContain('gemini_router_requests_by_model{model="gemini-4-carbon"} 0');
    expect(promText).toContain('gemini_router_circuit_state{model="gemini-3.5-flash-lite"} 0');

    const jsonMetricsQuery = await fetch(`${proxyUrl}/metrics?format=json`);
    expect(jsonMetricsQuery.status).toBe(200);
    const metricsObj1 = (await jsonMetricsQuery.json()) as {
      requestsTotal: number;
      fallbacksTotal: number;
      circuits: Record<string, unknown>;
    };
    expect(metricsObj1.requestsTotal).toBe(0);
    expect(metricsObj1.fallbacksTotal).toBe(0);
    expect(metricsObj1.circuits).toBeDefined();

    const jsonMetricsAccept = await fetch(`${proxyUrl}/metrics`, {
      headers: { Accept: "application/json" },
    });
    expect(jsonMetricsAccept.status).toBe(200);
    const metricsObj2 = (await jsonMetricsAccept.json()) as {
      requestsTotal: number;
    };
    expect(metricsObj2.requestsTotal).toBe(0);
  });

  it("rewrites generateContent URL to optimal model, adds routing headers, and records telemetry + budget spend", async () => {
    const dir = createTempDir();
    const { server: upstream, requests } = createMockUpstream((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "Hi!" }] } }],
          usageMetadata: {
            promptTokenCount: 1000,
            candidatesTokenCount: 200,
            totalTokenCount: 1200,
          },
        })
      );
    });
    const upstreamUrl = await listenServer(upstream);
    const { server: proxy, router } = createRouterProxyServer({
      dataDir: dir,
      upstreamBaseUrl: upstreamUrl,
    });
    const proxyUrl = await listenServer(proxy);

    const res = await fetch(
      `${proxyUrl}/v1beta/models/gemini-4-carbon:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: "Say hi" }] }],
        }),
      }
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("x-gemini-router-model")).toBe(
      "gemini-3.5-flash-lite"
    );
    expect(res.headers.get("x-gemini-router-requested-model")).toBe(
      "gemini-4-carbon"
    );
    expect(res.headers.get("x-gemini-router-fallback")).toBe("false");
    expect(Number(res.headers.get("x-gemini-router-savings-pct"))).toBeGreaterThan(
      80
    );

    const body = (await res.json()) as {
      candidates: Array<{ content: { parts: Array<{ text: string }> } }>;
    };
    expect(body.candidates[0]?.content.parts[0]?.text).toBe("Hi!");

    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe(
      "/v1beta/models/gemini-3.5-flash-lite:generateContent"
    );

    const history = router.store.readHistory(10);
    expect(history).toHaveLength(1);
    expect(history[0]?.source).toBe("proxy");
    expect(history[0]?.executedModel).toBe("gemini-3.5-flash-lite");
    expect(history[0]?.status).toBe("success");

    const ledger = router.store.getBudgetLedger();
    expect(ledger.dailyTokens).toBe(1200);
    expect(ledger.dailySpendUsd).toBeGreaterThan(0);
  });

  it("streams true SSE chunks and X-Gemini-Router-* headers for :streamGenerateContent", async () => {
    const dir = createTempDir();
    const { server: upstream, requests } = createMockUpstream((_req, res) => {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
      });
      res.write(
        `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "Hello " }] } }] })}\n\n`
      );
      res.write(
        `data: ${JSON.stringify({
          candidates: [{ content: { parts: [{ text: "world!" }] } }],
          usageMetadata: {
            promptTokenCount: 20,
            candidatesTokenCount: 10,
            totalTokenCount: 30,
          },
        })}\n\n`
      );
      res.end();
    });
    const upstreamUrl = await listenServer(upstream);
    const { server: proxy, router } = createRouterProxyServer({
      dataDir: dir,
      upstreamBaseUrl: upstreamUrl,
    });
    const proxyUrl = await listenServer(proxy);

    const res = await fetch(
      `${proxyUrl}/v1beta/models/auto:streamGenerateContent?alt=sse`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: "Hi there" }] }],
        }),
      }
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("x-gemini-router-model")).toBe(
      "gemini-3.5-flash-lite"
    );
    expect(res.headers.get("x-gemini-router-requested-model")).toBe("auto");

    const sseText = await res.text();
    expect(sseText).toContain("data:");
    expect(sseText).toContain("Hello ");
    expect(sseText).toContain("world!");

    expect(requests[0]?.url).toBe(
      "/v1beta/models/gemini-3.5-flash-lite:streamGenerateContent?alt=sse"
    );
    const ledger = router.store.getBudgetLedger();
    expect(ledger.dailyTokens).toBe(30);
  });

  it("cascades seamlessly on upstream 429/503 and increments fallbacksTotal", async () => {
    const dir = createTempDir();
    const { server: upstream, requests } = createMockUpstream((req, res) => {
      if (req.url.includes("gemini-3.5-flash-lite")) {
        res.writeHead(429, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Rate limited" } }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "Served by fallback" }] } }],
        })
      );
    });
    const upstreamUrl = await listenServer(upstream);
    const { server: proxy, getMetrics } = createRouterProxyServer({
      dataDir: dir,
      upstreamBaseUrl: upstreamUrl,
    });
    const proxyUrl = await listenServer(proxy);

    const res = await fetch(
      `${proxyUrl}/v1beta/models/auto:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: "Hello!" }] }],
        }),
      }
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("x-gemini-router-model")).toBe(
      "gemini-3.1-flash-lite"
    );
    expect(res.headers.get("x-gemini-router-fallback")).toBe("true");
    expect(requests.map((r) => r.url)).toEqual([
      "/v1beta/models/gemini-3.5-flash-lite:generateContent",
      "/v1beta/models/gemini-3.1-flash-lite:generateContent",
    ]);

    const metrics = getMetrics();
    expect(metrics.requestsTotal).toBe(1);
    expect(metrics.fallbacksTotal).toBe(1);
    expect(metrics.requestsByModel["gemini-3.1-flash-lite"]).toBe(1);
  });

  it("rewrites body.model dynamically for POST /v1beta/interactions", async () => {
    const dir = createTempDir();
    const { server: upstream, requests } = createMockUpstream((req, res) => {
      const parsed = JSON.parse(req.bodyText) as { model: string };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: "int-proxy-1",
          status: "completed",
          model: parsed.model,
          output_text: `Handled by ${parsed.model}`,
          usage: {
            total_input_tokens: 50,
            total_output_tokens: 25,
            total_tokens: 75,
          },
        })
      );
    });
    const upstreamUrl = await listenServer(upstream);
    const { server: proxy } = createRouterProxyServer({
      dataDir: dir,
      upstreamBaseUrl: upstreamUrl,
    });
    const proxyUrl = await listenServer(proxy);

    const res = await fetch(`${proxyUrl}/v1beta/interactions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gemini-4-carbon",
        input: "What is 2 + 2?",
      }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("x-gemini-router-requested-model")).toBe(
      "gemini-4-carbon"
    );
    expect(res.headers.get("x-gemini-router-model")).toBe(
      "gemini-3.5-flash-lite"
    );
    const payload = (await res.json()) as { output_text: string; model: string };
    expect(payload.model).toBe("gemini-3.5-flash-lite");
    expect(payload.output_text).toBe("Handled by gemini-3.5-flash-lite");

    const sentBody = JSON.parse(requests[0]!.bodyText) as { model: string };
    expect(sentBody.model).toBe("gemini-3.5-flash-lite");
  });

  it("returns 413 for bodies exceeding maxBodyBytes and 400 for invalid JSON", async () => {
    const dir = createTempDir();
    const { server: upstream } = createMockUpstream((_req, res) => {
      res.writeHead(200);
      res.end("{}");
    });
    const upstreamUrl = await listenServer(upstream);
    const { server: proxy } = createRouterProxyServer({
      dataDir: dir,
      upstreamBaseUrl: upstreamUrl,
      maxBodyBytes: 256,
    });
    const proxyUrl = await listenServer(proxy);

    const invalidRes = await fetch(
      `${proxyUrl}/v1beta/models/auto:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{ broken json",
      }
    );
    expect(invalidRes.status).toBe(400);

    const oversizedBody = JSON.stringify({
      contents: [{ parts: [{ text: "x".repeat(512) }] }],
    });
    const tooLargeRes = await fetch(
      `${proxyUrl}/v1beta/models/auto:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: oversizedBody,
      }
    );
    expect(tooLargeRes.status).toBe(413);
  });

  it("never leaks API keys from upstream request headers or query params into /metrics or telemetry", async () => {
    const dir = createTempDir();
    const secretKey = "AIzaSyDummyGoogleKey1234567890abcd";
    const { server: upstream } = createMockUpstream((_req, res) => {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: { message: `Unavailable for ?key=${secretKey}` },
        })
      );
    });
    const upstreamUrl = await listenServer(upstream);
    const { server: proxy, router } = createRouterProxyServer({
      dataDir: dir,
      upstreamBaseUrl: upstreamUrl,
    });
    const proxyUrl = await listenServer(proxy);

    const res = await fetch(
      `${proxyUrl}/v1beta/models/auto:generateContent?key=${secretKey}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": secretKey,
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: `Say hi with ${secretKey}` }] }],
        }),
      }
    );
    expect(res.status).toBe(502);

    const metricsText = await (await fetch(`${proxyUrl}/metrics`)).text();
    expect(metricsText).not.toContain(secretKey);

    const metricsJson = await (
      await fetch(`${proxyUrl}/metrics?format=json`)
    ).text();
    expect(metricsJson).not.toContain(secretKey);

    if (fs.existsSync(router.store.historyPath)) {
      const historyRaw = fs.readFileSync(router.store.historyPath, "utf8");
      expect(historyRaw).not.toContain(secretKey);
    }
    if (fs.existsSync(router.store.circuitPath)) {
      const circuitRaw = fs.readFileSync(router.store.circuitPath, "utf8");
      expect(circuitRaw).not.toContain(secretKey);
    }
  });

  it("returns 400 INVALID_ARGUMENT on malformed percent-encoded model names", async () => {
    const dir = createTempDir();
    const { server: upstream } = createMockUpstream((_req, res) => {
      res.writeHead(200);
      res.end("{}");
    });
    const upstreamUrl = await listenServer(upstream);
    const { server: proxy } = createRouterProxyServer({
      dataDir: dir,
      upstreamBaseUrl: upstreamUrl,
    });
    const proxyUrl = await listenServer(proxy);

    const res = await fetch(`${proxyUrl}/v1beta/models/%ZZ:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ parts: [{ text: "Hi" }] }] }),
    });
    expect(res.status).toBe(400);
    const payload = (await res.json()) as { error: { status: string } };
    expect(payload.error.status).toBe("INVALID_ARGUMENT");
  });

  it("increments errorsTotal and records failed telemetry when SSE stream aborts mid-flight", async () => {
    const dir = createTempDir();
    const { server: upstream } = createMockUpstream((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
      res.write('data: {"candidates":[{"content":{"parts":[{"text":"hi"}]}}]}\n\n');
      setTimeout(() => {
        res.destroy(new Error("Simulated upstream socket reset"));
      }, 20);
    });
    const upstreamUrl = await listenServer(upstream);
    const { server: proxy, router, getMetrics } = createRouterProxyServer({
      dataDir: dir,
      upstreamBaseUrl: upstreamUrl,
    });
    const proxyUrl = await listenServer(proxy);

    try {
      const res = await fetch(
        `${proxyUrl}/v1beta/models/auto:streamGenerateContent`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ contents: [{ parts: [{ text: "Hello" }] }] }),
        }
      );
      await res.text().catch(() => {});
    } catch {
      // Truncated chunked/SSE stream error is expected when upstream destroys socket
    }

    const metrics = getMetrics();
    expect(metrics.errorsTotal).toBeGreaterThanOrEqual(1);
    const recent = router.getAnalytics(5).recentDecisions;
    expect(recent.length).toBeGreaterThanOrEqual(1);
    expect(recent[0]?.status).toBe("failed");
  });
});
