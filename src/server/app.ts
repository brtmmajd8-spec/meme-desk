import path from "node:path";
import { fileURLToPath } from "node:url";
import compress from "@fastify/compress";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import type { Desk } from "../engine/desk.js";
import { clearSessionCookie, loginPage, passwordMatches, requestAuthorized, sessionCookie } from "./auth.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function pathOf(url: string): string {
  return url.split("?")[0] ?? url;
}

function secureCookie(request: FastifyRequest): boolean {
  const forwarded = request.headers["x-forwarded-proto"];
  const proto = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  return proto === "https" || request.protocol === "https";
}

function isLogin(url: string, method: string): boolean {
  return pathOf(url) === "/login" && (method === "GET" || method === "HEAD" || method === "POST");
}

function wantsHtml(request: FastifyRequest): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  const pathName = pathOf(request.url);
  if (pathName.startsWith("/api") || pathName.startsWith("/assets") || pathName.includes(".")) return false;
  if (String(request.headers.upgrade ?? "").toLowerCase() === "websocket") return false;
  return true;
}

export async function buildApp(desk: Desk): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await app.register(compress);
  const password = desk.config.dashboardPassword;
  const token = desk.config.dashboardToken;

  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_request, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(String(body))));
  });

  app.addHook("onRequest", async (request, reply) => {
    if (!password && !token) return;
    if (isLogin(request.url, request.method)) return;
    const ok = requestAuthorized({
      password,
      token,
      cookieHeader: request.headers.cookie,
      authorization: request.headers.authorization,
    });
    if (ok) return;
    if (String(request.headers.upgrade ?? "").toLowerCase() === "websocket") {
      return reply.code(401).send({ error: "unauthorized", ar: "يلزم تسجيل الدخول.", en: "Sign in required." });
    }
    if (wantsHtml(request)) {
      return reply.code(401).type("text/html; charset=utf-8").send(loginPage(false));
    }
    return reply.code(401).send({ error: "unauthorized", ar: "يلزم تسجيل الدخول.", en: "Sign in required." });
  });

  app.get("/login", async (_request, reply) => {
    if (!password) return reply.redirect("/");
    return reply.type("text/html; charset=utf-8").send(loginPage(false));
  });

  app.post("/login", async (request, reply) => {
    if (!password) return reply.redirect("/");
    const body = request.body as { password?: string };
    if (!body?.password || !passwordMatches(body.password, password)) {
      return reply.code(401).type("text/html; charset=utf-8").send(loginPage(true));
    }
    reply.header("set-cookie", sessionCookie(password, secureCookie(request)));
    return reply.code(303).header("location", "/").send();
  });

  app.post("/logout", async (request, reply) => {
    reply.header("set-cookie", clearSessionCookie(secureCookie(request)));
    return reply.code(303).header("location", "/login").send();
  });

  app.get("/api/health", async () => ({
    ok: true,
    mode: desk.config.mode,
    dataSource: desk.state().dataSource,
    killSwitch: desk.config.killSwitch,
  }));

  app.get("/api/state", async () => desk.state());

  app.get("/api/events", async (request, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    });
    const send = () => {
      if (!reply.raw.writableEnded) reply.raw.write(`data: ${JSON.stringify(desk.state())}\n\n`);
    };
    send();
    const unsubscribe = desk.subscribe(send);
    const beat = setInterval(send, 5000);
    request.raw.on("close", () => {
      clearInterval(beat);
      unsubscribe();
    });
  });

  app.post("/api/auto", async (request) => {
    const body = request.body as { enabled?: boolean };
    desk.setAutoTrade(body?.enabled !== false);
    return desk.state();
  });

  app.post("/api/paper/open", async (request, reply) => {
    const body = request.body as { mint?: string; sizeUsdt?: number };
    const mint = body?.mint?.trim();
    if (!mint || mint.length < 32) return reply.code(400).send({ error: "bad_address", ar: "عنوان الرمز غير صالح.", en: "Bad token mint." });
    const result = await desk.openPaper(mint, Number(body?.sizeUsdt));
    const state = desk.state();
    if (!result.ok) return reply.code(result.status).send({ error: "rejected", ...result.warning, ...state });
    return { ...state, warning: result.warning };
  });

  app.post("/api/paper/close", async (request, reply) => {
    const body = request.body as { id?: string };
    if (!body?.id) return reply.code(400).send({ error: "bad_id" });
    const result = await desk.closePaper(body.id);
    const state = desk.state();
    if (!result.ok) return reply.code(result.status).send({ error: "rejected", ...result.warning, ...state });
    return state;
  });

  app.post("/api/preview", async (request, reply) => {
    const body = request.body as { address?: string };
    const address = body?.address?.trim();
    if (!address || address.length < 32) return reply.code(400).send({ error: "bad_address" });
    await desk.preview(address);
    return desk.state();
  });

  app.post("/api/scan", async (request, reply) => {
    const body = request.body as { address?: string };
    const address = body?.address?.trim();
    if (!address || address.length < 32) return reply.code(400).send({ error: "bad_address" });
    await desk.scan(address);
    return desk.state();
  });

  app.post("/api/watch", async (request, reply) => {
    const body = request.body as { address?: string };
    const address = body?.address?.trim();
    if (!address || address.length < 32) return reply.code(400).send({ error: "bad_address" });
    desk.addWatch(address);
    return desk.state();
  });

  app.delete("/api/watch/:address", async (request) => {
    const params = request.params as { address: string };
    desk.removeWatch(params.address);
    return desk.state();
  });

  app.post("/api/mode", async (request, reply) => {
    const body = request.body as { mode?: string; confirm?: string };
    const mode = body.mode;
    if (mode !== "paper" && mode !== "approve" && mode !== "live") return reply.code(400).send({ error: "bad_mode" });
    if (mode === "live" && body.confirm !== "LIVE") {
      return reply.code(400).send({ error: "confirm", en: "Type LIVE to arm live trading.", ar: "اكتب LIVE لتسليح التداول الحي." });
    }
    const result = desk.setMode(mode);
    if (!result.ok) return reply.code(403).send(result.error);
    return desk.state();
  });

  app.post("/api/limits", async (request) => {
    desk.updateLimits((request.body ?? {}) as Partial<typeof desk.config.limits>);
    return desk.state();
  });

  app.post("/api/weights", async (request) => {
    desk.updateWeights((request.body ?? {}) as Partial<typeof desk.config.weights>);
    return desk.state();
  });

  app.post("/api/approve/:id", async (request, reply) => {
    const params = request.params as { id: string };
    const ok = await desk.approve(params.id);
    if (!ok) return reply.code(404).send({ error: "missing" });
    return desk.state();
  });

  app.post("/api/reject/:id", async (request, reply) => {
    const params = request.params as { id: string };
    const ok = await desk.reject(params.id);
    if (!ok) return reply.code(404).send({ error: "missing" });
    return desk.state();
  });

  app.post("/api/kill", async (request) => {
    const body = request.body as { liquidate?: boolean };
    await desk.kill(body?.liquidate === true);
    return desk.state();
  });

  app.post("/api/resume", async (request, reply) => {
    const body = request.body as { confirm?: string };
    if (body?.confirm !== "RESUME") return reply.code(400).send({ error: "confirm" });
    desk.resume();
    return desk.state();
  });

  const web = path.join(root, "web", "dist");
  let ui = false;
  try {
    await app.register(fastifyStatic, {
      root: web,
      prefix: "/",
      cacheControl: false,
      setHeaders: (res, filePath) => {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) res.setHeader("Cache-Control", "public, max-age=86400, immutable");
        else res.setHeader("Cache-Control", "no-cache");
      },
    });
    ui = true;
  } catch {
    ui = false;
  }
  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith("/api")) return reply.code(404).send({ error: "not_found" });
    if (!ui) return reply.code(404).send({ error: "ui_not_built" });
    return reply.sendFile("index.html");
  });
  return app;
}
