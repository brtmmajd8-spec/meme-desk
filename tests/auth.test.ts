import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { Desk } from "../src/engine/desk.js";
import { ReplaySource } from "../src/engine/replay.js";
import { passwordMatches, sessionToken } from "../src/server/auth.js";
import { buildApp } from "../src/server/app.js";
import { Store } from "../src/store/db.js";

async function deskApp(password: string | null) {
  const config = loadConfig({ DATA_SOURCE: "replay", TRADING_MODE: "paper" });
  config.dashboardPassword = password;
  const store = new Store(":memory:");
  const desk = new Desk(store, new ReplaySource(), config, null, () => 1_700_000_000_000);
  const app = await buildApp(desk);
  return { app, store, password };
}

describe("dashboard password", () => {
  it("leaves the desk open when no password is set and defaults HOST to localhost", async () => {
    expect(loadConfig({}).host).toBe("127.0.0.1");
    expect(loadConfig({ HOST: "0.0.0.0", PORT: "9090" }).host).toBe("0.0.0.0");
    expect(loadConfig({ PORT: "9090" }).port).toBe(9090);
    const { app, store } = await deskApp(null);
    const health = await app.inject({ method: "GET", url: "/api/health" });
    expect(health.statusCode).toBe(200);
    await app.close();
    store.close();
  });

  it("blocks pages, APIs, and websocket upgrades until the password is accepted", async () => {
    const { app, store } = await deskApp("s3cret-phrase");
    const page = await app.inject({ method: "GET", url: "/" });
    expect(page.statusCode).toBe(401);
    expect(page.body).toContain("كلمة المرور");
    expect(page.body).not.toContain("s3cret-phrase");
    expect(page.body).not.toContain("equitySol");

    const health = await app.inject({ method: "GET", url: "/api/health" });
    expect(health.statusCode).toBe(401);

    const socket = await app.inject({ method: "GET", url: "/api/state", headers: { upgrade: "websocket" } });
    expect(socket.statusCode).toBe(401);

    const wrong = await app.inject({ method: "POST", url: "/login", payload: { password: "nope" } });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.headers["set-cookie"]).toBeUndefined();
    expect(wrong.body).toContain("غير صحيحة");
    expect(wrong.body).not.toContain("s3cret-phrase");

    const basic = await app.inject({
      method: "GET",
      url: "/api/state",
      headers: { authorization: `Basic ${Buffer.from("desk:s3cret-phrase").toString("base64")}` },
    });
    expect(basic.statusCode).toBe(200);

    const badBasic = await app.inject({
      method: "GET",
      url: "/api/state",
      headers: { authorization: `Basic ${Buffer.from("desk:wrong").toString("base64")}` },
    });
    expect(badBasic.statusCode).toBe(401);

    const login = await app.inject({ method: "POST", url: "/login", payload: { password: "s3cret-phrase" } });
    expect(login.statusCode).toBe(303);
    const setCookie = String(login.headers["set-cookie"]);
    expect(setCookie.startsWith("meme_desk=")).toBe(true);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).not.toContain("s3cret-phrase");
    const cookie = setCookie.split(";")[0] ?? "";
    expect(decodeURIComponent(cookie.slice("meme_desk=".length))).toBe(sessionToken("s3cret-phrase"));

    const authed = await app.inject({ method: "GET", url: "/api/state", headers: { cookie } });
    expect(authed.statusCode).toBe(200);
    expect(authed.json().mode).toBe("paper");

    expect(passwordMatches("s3cret-phrase", "s3cret-phrase")).toBe(true);
    expect(passwordMatches("other", "s3cret-phrase")).toBe(false);
    await app.close();
    store.close();
  });
});
