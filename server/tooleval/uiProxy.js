/**
 * Reverse proxy from a sparkDash path onto `tool-eval-bench serve`.
 *
 * The workbench is a root-absolute app (`/static/…`, `/api/…`) that refuses to be framed
 * (`frame-ancestors 'none'`, `X-Frame-Options: DENY`) and signs in with a one-time token.
 * This proxy mounts it under the dashboard origin, rewrites those URLs, and exchanges the
 * token for the session cookie so the token never reaches the browser.
 */

import http from "node:http";

export function uiPrefix(sparkId) {
  return `/api/sparks/${encodeURIComponent(sparkId)}/tool-eval/ui`;
}

/** Path the workbench should see, or null when the request leaves the mount. */
export function uiUpstreamPath(originalUrl, prefix) {
  const raw = String(originalUrl || "");
  const q = raw.indexOf("?");
  const path = q === -1 ? raw : raw.slice(0, q);
  const query = q === -1 ? "" : raw.slice(q);
  if (path !== prefix && !path.startsWith(`${prefix}/`)) return null;
  let rest = path.slice(prefix.length) || "/";
  if (!rest.startsWith("/")) return null;
  if (rest.includes("..") || rest.includes("\\") || rest.includes("\0")) return null;
  return rest + query;
}

/** Point root-absolute workbench URLs at this Spark's proxy mount. */
export function rewriteUiBody(contentType, body, prefix) {
  const type = String(contentType || "").toLowerCase();
  if (!/javascript|ecmascript|html/.test(type)) return body;
  const text = body
    .toString("utf8")
    .replaceAll('"/api/', `"${prefix}/api/`)
    .replaceAll("'/api/", `'${prefix}/api/`)
    .replaceAll("`/api/", `\`${prefix}/api/`)
    .replaceAll('"/static/', `"${prefix}/static/`)
    .replaceAll("'/static/", `'${prefix}/static/`);
  return Buffer.from(text, "utf8");
}

function cookiePairs(header) {
  const out = [];
  for (const part of String(header || "").split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    if (name.startsWith("teb_session_")) out.push(`${name}=${part.slice(idx + 1).trim()}`);
  }
  return out;
}

/** Set-Cookie lines from a login response, scoped to the proxy mount. */
export function rewriteSetCookie(lines, { prefix, secure }) {
  return (Array.isArray(lines) ? lines : [lines])
    .filter((line) => typeof line === "string" && line.startsWith("teb_session_"))
    .map((line) => {
      let next = line.replace(/;\s*Path=[^;]*/i, "").replace(/;\s*Secure/gi, "");
      next += `; Path=${prefix}`;
      if (secure) next += "; Secure";
      return next;
    });
}

function rewriteResponseHeaders(upstream, { prefix, secure, rewritten }) {
  const headers = { ...upstream };
  delete headers["x-frame-options"];
  delete headers["content-length"];
  delete headers["content-encoding"];
  delete headers["transfer-encoding"];
  if (typeof headers["content-security-policy"] === "string") {
    headers["content-security-policy"] = headers["content-security-policy"].replace("frame-ancestors 'none'", "frame-ancestors 'self'");
  }
  if (headers.location && typeof headers.location === "string" && headers.location.startsWith("/")) {
    headers.location = prefix + (headers.location === "/" ? "/" : headers.location);
  }
  const cookies = rewriteSetCookie(headers["set-cookie"], { prefix, secure });
  if (cookies.length) headers["set-cookie"] = cookies;
  else delete headers["set-cookie"];
  if (rewritten) headers["content-length"] = String(rewritten.length);
  return headers;
}

function requestUpstream({ host, port, method, path, headers, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port, method, path, headers }, (res) => resolve(res));
    req.on("error", reject);
    req.setTimeout(0);
    if (body) req.end(body);
    else req.end();
  });
}

function readBody(res) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    res.on("data", (chunk) => chunks.push(chunk));
    res.on("end", () => resolve(Buffer.concat(chunks)));
    res.on("error", reject);
  });
}

async function loginCookie(host, port, token) {
  const res = await requestUpstream({
    host,
    port,
    method: "GET",
    path: `/?token=${encodeURIComponent(token)}`,
    headers: { host: `127.0.0.1:${port}`, accept: "*/*", "accept-encoding": "identity" },
  });
  await readBody(res);
  const lines = [].concat(res.headers["set-cookie"] || []);
  if (!lines.some((line) => String(line).startsWith("teb_session_"))) {
    const err = new Error("The Tool Eval Bench UI rejected its session");
    err.code = "stale-token";
    throw err;
  }
  return lines;
}

function upstreamHeaders(req, port, cookieHeader, body) {
  const headers = {
    host: `127.0.0.1:${port}`,
    accept: req.headers.accept || "*/*",
    "accept-encoding": "identity",
  };
  const cookie = cookiePairs(cookieHeader).join("; ");
  if (cookie) headers.cookie = cookie;
  if (body) {
    headers["content-type"] = "application/json";
    headers["content-length"] = String(body.length);
    headers.origin = `http://127.0.0.1:${port}`;
  }
  return headers;
}

/**
 * Proxy one dashboard request to a workbench already listening on host:port.
 * `token` is the server-side session secret; it is exchanged here and not copied to the browser.
 */
export async function proxyToolEvalUi(req, res, { host, port, token, prefix, secure = false }) {
  const path = uiUpstreamPath(req.originalUrl || req.url, prefix);
  if (!path) {
    res.status(400).json({ error: "Invalid workbench path" });
    return;
  }
  const method = String(req.method || "GET").toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD";
  const body = hasBody ? Buffer.from(JSON.stringify(req.body ?? {})) : null;
  let loginCookies = [];

  const send = async (cookieHeader, allowLogin) => {
    const upstream = await requestUpstream({
      host,
      port,
      method,
      path,
      headers: upstreamHeaders(req, port, cookieHeader, body),
      body,
    });
    if (upstream.statusCode === 401 && allowLogin && token) {
      upstream.resume();
      loginCookies = await loginCookie(host, port, token);
      const joined = loginCookies.map((line) => line.split(";")[0]).join("; ");
      return send(joined, false);
    }
    const type = String(upstream.headers["content-type"] || "");
    const stream = /text\/event-stream/i.test(type);
    const payload = stream ? null : await readBody(upstream);
    const rewritten = payload && /javascript|ecmascript|html/i.test(type) ? rewriteUiBody(type, payload, prefix) : payload;
    const headers = rewriteResponseHeaders(upstream.headers, { prefix, secure, rewritten });
    if (loginCookies.length) {
      const extra = rewriteSetCookie(loginCookies, { prefix, secure });
      const current = headers["set-cookie"] ? [].concat(headers["set-cookie"]) : [];
      headers["set-cookie"] = [...current, ...extra];
    }
    res.writeHead(upstream.statusCode || 502, headers);
    if (stream) {
      upstream.pipe(res);
      return;
    }
    res.end(rewritten || Buffer.alloc(0));
  };

  try {
    await send(req.headers.cookie || "", true);
  } catch (err) {
    if (err && err.code === "stale-token") throw err;
    if (res.headersSent) {
      res.end();
      return;
    }
    res.status(502).json({ error: err instanceof Error ? err.message : "The Tool Eval Bench UI did not answer" });
  }
}
