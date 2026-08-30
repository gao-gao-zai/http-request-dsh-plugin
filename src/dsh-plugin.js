import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { homedir } from "node:os";
import { spawn } from "node:child_process";
import { ProxyAgent, fetch } from "undici";
import { settingsNamespace } from "@deepseek-ai/dsh-settings";
import z from "@deepseek-ai/schemastery";

const DEFAULT_PREFIXES = ["newapi/", "openclaw/", "upstreamops/"];
const DEFAULT_MAX_CHARS = 2_048;
const DEFAULT_MAX_CHARS_LIMIT = 200_000;
const ABSOLUTE_MAX_CHARS_LIMIT = 1_000_000;
const DEFAULT_OUTPUT_DIR = path.resolve(process.env.DSH_HOME || path.join(homedir(), ".dsh"), "http-request-outputs");
const NS = settingsNamespace("http-request-mcp");
const SETTINGS_SCHEMA = z.object({
  credentialPrefixes: z.array(z.string()).default(DEFAULT_PREFIXES),
  defaultMaxChars: z.number().default(DEFAULT_MAX_CHARS),
  maxCharsLimit: z.number().default(DEFAULT_MAX_CHARS_LIMIT),
});
const SENSITIVE = /(authorization|cookie|set-cookie|api[-_]?key|token|secret|password|passwd|access[-_]?token|refresh[-_]?token|key)$/i;

function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = SENSITIVE.test(key) ? "***" : redact(item);
    return out;
  }
  return value;
}

function headersObject(headers) {
  const result = {};
  for (const [key, value] of headers.entries()) result[key] = value;
  return redact(result);
}

function normalizeHeaders(headers) {
  const result = {};
  for (const [key, value] of Object.entries(headers || {})) {
    if (value !== undefined && value !== null) result[String(key)] = String(value);
  }
  return result;
}

function parseJsonContainer(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "string") return value;
  try {
    const parsed = JSON.parse(value);
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

function normalizeCredentialRefs(value) {
  const refs = parseJsonContainer(value, []);
  if (!Array.isArray(refs)) return [];
  return refs.map((ref) => parseJsonContainer(ref, {}));
}

function getPrefixes(settings) {
  try {
    const value = settings?.get(NS);
    if (Array.isArray(value?.credentialPrefixes) && value.credentialPrefixes.length) return value.credentialPrefixes;
  } catch {}
  const env = String(process.env.HTTP_REQUEST_MCP_CREDENTIAL_PREFIXES || "").split(",").map((x) => x.trim()).filter(Boolean);
  return env.length ? env : DEFAULT_PREFIXES;
}

function nonNegativeInteger(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.floor(number)) : fallback;
}

function getReturnLimits(settings) {
  let config;
  try { config = settings?.get(NS); } catch {}
  const configuredLimit = nonNegativeInteger(config?.maxCharsLimit, DEFAULT_MAX_CHARS_LIMIT);
  const maxCharsLimit = Math.min(ABSOLUTE_MAX_CHARS_LIMIT, configuredLimit);
  const configuredDefault = nonNegativeInteger(config?.defaultMaxChars, DEFAULT_MAX_CHARS);
  const defaultMaxChars = Math.min(maxCharsLimit, configuredDefault);
  return { defaultMaxChars, maxCharsLimit };
}

function assertCredentialTarget(target, prefixes) {
  if (!target || typeof target !== "string") throw new Error("Credential target is required.");
  if (target.split(/[\\/]/).includes("..")) throw new Error("Credential target must not contain '..' path segments: " + target);
  if (!prefixes.some((prefix) => target.startsWith(prefix))) {
    throw new Error("Credential target is not allowed: " + target + ". Allowed prefixes: " + prefixes.join(", "));
  }
}

function runCommand(command, args, options) {
  const timeoutMs = Math.max(1, Number(options?.timeoutMs) || 15000);
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, {
        env: options?.env ? { ...process.env, ...options.env } : process.env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      resolve({ ok: false, code: null, error, stdout: "", stderr: "" });
      return;
    }
    let stdout = ""; let stderr = ""; let settled = false;
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish({ ok: false, code: null, error: new Error("Command timed out after " + timeoutMs + "ms: " + command), stdout, stderr });
    }, timeoutMs);
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(payload);
    };
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (error) => finish({ ok: false, code: null, error, stdout, stderr }));
    child.on("close", (code) => finish({ ok: code === 0, code, error: null, stdout, stderr }));
  });
}

function firstLine(text) {
  return String(text || "").split(/\r?\n/)[0] || "";
}

async function readWindowsCredential(target) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$target = $env:HTTP_REQUEST_MCP_CREDENTIAL_TARGET",
    "$source = @'",
    "using System; using System.Runtime.InteropServices;",
    "public static class CredMan {",
    "[StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct CREDENTIAL {",
    "public UInt32 Flags; public UInt32 Type; public string TargetName; public string Comment;",
    "public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten; public UInt32 CredentialBlobSize;",
    "public IntPtr CredentialBlob; public UInt32 Persist; public UInt32 AttributeCount; public IntPtr Attributes;",
    "public string TargetAlias; public string UserName; }",
    "[DllImport(\"advapi32.dll\", EntryPoint=\"CredReadW\", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool CredRead(string target, UInt32 type, UInt32 reservedFlag, out IntPtr credentialPtr);",
    "[DllImport(\"advapi32.dll\", EntryPoint=\"CredFree\", SetLastError=true)] public static extern void CredFree(IntPtr buffer);",
    "}",
    "'@",
    "Add-Type -TypeDefinition $source -ErrorAction SilentlyContinue | Out-Null",
    "$ptr = [IntPtr]::Zero",
    "if (-not [CredMan]::CredRead($target, 1, 0, [ref]$ptr)) { throw \"Credential not found or unreadable: $target\" }",
    "try {",
    "  $cred = [Runtime.InteropServices.Marshal]::PtrToStructure($ptr, [type][CredMan+CREDENTIAL])",
    "  $bytes = New-Object byte[] $cred.CredentialBlobSize",
    "  if ($cred.CredentialBlobSize -gt 0) { [Runtime.InteropServices.Marshal]::Copy($cred.CredentialBlob, $bytes, 0, $cred.CredentialBlobSize) }",
    "  [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([Text.Encoding]::Unicode.GetString($bytes).TrimEnd([char]0)))",
    "} finally { if ($ptr -ne [IntPtr]::Zero) { [CredMan]::CredFree($ptr) } }",
  ].join("\n");
  const result = await runCommand("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], {
    env: { HTTP_REQUEST_MCP_CREDENTIAL_TARGET: target },
    timeoutMs: 30000,
  });
  if (!result.ok) {
    if (result.error) throw new Error("Credential lookup failed: " + (result.error.message || result.error.code || "spawn error"));
    throw new Error(String(result.stderr || "").trim() || "Credential lookup failed with exit code " + result.code);
  }
  const encoded = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1);
  if (!encoded) throw new Error("Credential returned no secret: " + target);
  return Buffer.from(encoded, "base64").toString("utf8");
}

async function readLinuxCredential(target) {
  const pass = await runCommand("pass", ["show", target]);
  if (pass.error?.code === "ENOENT") {
    throw new Error("pass is not installed or not on PATH. Install pass (https://www.passwordstore.org) to use credential references on Linux.");
  }
  if (!pass.ok) {
    throw new Error("pass show failed for " + target + ": " + (firstLine(pass.stderr) || pass.error?.message || "exit code " + pass.code));
  }
  const secret = firstLine(pass.stdout).trim();
  if (!secret) throw new Error("pass show returned no entry for " + target);
  return secret;
}

async function readCredential(target, prefixes) {
  assertCredentialTarget(target, prefixes);
  if (process.platform === "win32") return readWindowsCredential(target);
  if (process.platform === "linux") return readLinuxCredential(target);
  throw new Error("Credential references are supported on Windows and Linux only; current platform: " + process.platform);
}

async function applyCredentials(input, prefixes) {
  const headersInput = parseJsonContainer(input.headers, {});
  const headers = normalizeHeaders(headersInput);
  for (const ref of normalizeCredentialRefs(input.headersFromCredential)) headers[String(ref.header)] = (ref.prefix || "") + await readCredential(ref.target, prefixes) + (ref.suffix || "");
  const queryInput = parseJsonContainer(input.query, {});
  const query = { ...(queryInput || {}) };
  for (const ref of normalizeCredentialRefs(input.queryFromCredential)) query[String(ref.name)] = (ref.prefix || "") + await readCredential(ref.target, prefixes) + (ref.suffix || "");
  let body = parseJsonContainer(input.body, input.body);
  for (const ref of normalizeCredentialRefs(input.bodyFromCredential)) {
    if (!Array.isArray(ref.path) || !ref.path.length) throw new Error("bodyFromCredential.path must be a non-empty string array.");
    body = body && typeof body === "object" && !Array.isArray(body) ? structuredClone(body) : {};
    let cursor = body;
    for (const key of ref.path.slice(0, -1)) { if (!cursor[key] || typeof cursor[key] !== "object") cursor[key] = {}; cursor = cursor[key]; }
    cursor[ref.path.at(-1)] = (ref.prefix || "") + await readCredential(ref.target, prefixes) + (ref.suffix || "");
  }
  return { headers, query, body };
}

function addQuery(url, query) {
  const parsed = new URL(url);
  for (const [key, value] of Object.entries(query || {})) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) for (const item of value) parsed.searchParams.append(key, String(item));
    else parsed.searchParams.set(key, String(value));
  }
  return parsed;
}

function proxyFor(url, mode) {
  if (!mode || mode === "none") return { dispatcher: undefined, proxyMode: "none" };
  const noProxy = String(process.env.NO_PROXY || process.env.no_proxy || "").split(",").map((x) => x.trim()).filter(Boolean);
  if (mode === "system") {
    if (noProxy.some((x) => x === "*" || url.hostname === x || url.hostname.endsWith("." + x))) return { dispatcher: undefined, proxyMode: "system:none" };
    const proxy = url.protocol === "https:" ? (process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy) : (process.env.HTTP_PROXY || process.env.http_proxy);
    return proxy ? { dispatcher: new ProxyAgent(proxy), proxyMode: "system" } : { dispatcher: undefined, proxyMode: "system:none" };
  }
  if (/^https?:\/\//i.test(mode)) return { dispatcher: new ProxyAgent(mode), proxyMode: "manual" };
  throw new Error("Invalid proxy. Use none, system, or an http(s) proxy URL.");
}

async function saveResponse(bytes, outputFile) {
  if (!outputFile) return undefined;
  const savedTo = path.isAbsolute(outputFile) ? path.resolve(outputFile) : path.resolve(process.env.HTTP_REQUEST_MCP_OUTPUT_DIR || DEFAULT_OUTPUT_DIR, outputFile);
  await mkdir(path.dirname(savedTo), { recursive: true });
  await new Promise((resolve, reject) => {
    const stream = createWriteStream(savedTo);
    stream.on("error", reject); stream.on("finish", resolve); stream.end(Buffer.from(bytes));
  });
  return savedTo;
}

export const name = "http-request-native";
export const inject = ["tools", "settings"];

export function apply(ctx, entryConfig) {
  const settings = ctx.settings;
  settings.register(NS, SETTINGS_SCHEMA, {
    base: {
      ...(entryConfig?.credentialPrefixes ? { credentialPrefixes: entryConfig.credentialPrefixes } : {}),
      ...(entryConfig?.defaultMaxChars !== undefined ? { defaultMaxChars: entryConfig.defaultMaxChars } : {}),
      ...(entryConfig?.maxCharsLimit !== undefined ? { maxCharsLimit: entryConfig.maxCharsLimit } : {}),
    },
    applies: "live",
  });

  const tool = {
    name: "http_request",
    description: "Send one HTTP(S) request directly from DSH. Always returns one plain JSON string. Credential whitelist: Settings > Plugins > http-request-mcp. OS credential store secrets (Windows Credential Manager on Windows; pass on Linux) can be injected via headersFromCredential, queryFromCredential, and bodyFromCredential; see each parameter for its exact object shape.",
    parameters: {
      type: "object",
      properties: {
        method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"], default: "GET" },
        url: { type: "string" }, headers: { type: "object", additionalProperties: true, default: {} }, query: { type: "object", additionalProperties: true, default: {} }, body: {},
        headersFromCredential: {
          type: "array",
          description: "OS credential store references to inject as request headers. Each entry reads the secret at `target` and sets header `header` to (prefix||\"\") + secret + (suffix||\"\").",
          items: {
            type: "object",
            additionalProperties: true,
            properties: {
              target: { type: "string", description: "Credential target name; must start with an allowed prefix (Settings > Plugins > http-request-mcp > credentialPrefixes). On Windows it is a Credential Manager target; on Linux it is a pass entry name (pass show <target>)." },
              header: { type: "string", description: "Header name to set, e.g. \"Authorization\"." },
              prefix: { type: "string", description: "Optional literal prepended to the secret, e.g. \"Bearer \"." },
              suffix: { type: "string", description: "Optional literal appended to the secret." },
            },
          },
          default: [],
        },
        queryFromCredential: {
          type: "array",
          description: "OS credential store references to inject as query parameters. Each entry reads the secret at `target` and sets query parameter `name` to (prefix||\"\") + secret + (suffix||\"\").",
          items: {
            type: "object",
            additionalProperties: true,
            properties: {
              target: { type: "string", description: "Credential target name; must start with an allowed prefix (Settings > Plugins > http-request-mcp > credentialPrefixes). On Windows it is a Credential Manager target; on Linux it is a pass entry name (pass show <target>)." },
              name: { type: "string", description: "Query parameter name to set, e.g. \"api_key\"." },
              prefix: { type: "string", description: "Optional literal prepended to the secret." },
              suffix: { type: "string", description: "Optional literal appended to the secret." },
            },
          },
          default: [],
        },
        bodyFromCredential: {
          type: "array",
          description: "OS credential store references to inject into the request body. Each entry reads the secret at `target` and sets the JSON value at `path` (an array of keys) to (prefix||\"\") + secret + (suffix||\"\").",
          items: {
            type: "object",
            additionalProperties: true,
            properties: {
              target: { type: "string", description: "Credential target name; must start with an allowed prefix (Settings > Plugins > http-request-mcp > credentialPrefixes). On Windows it is a Credential Manager target; on Linux it is a pass entry name (pass show <target>)." },
              path: { type: "array", items: { type: "string" }, description: "Non-empty array of keys locating where to set the secret in the body, e.g. [\"auth\", \"apiKey\"]." },
              prefix: { type: "string", description: "Optional literal prepended to the secret." },
              suffix: { type: "string", description: "Optional literal appended to the secret." },
            },
          },
          default: [],
        },
        proxy: { type: "string", default: "none" }, timeoutMs: { type: "integer", default: 30000 }, showHeaders: { type: "boolean", default: false },
        maxChars: { type: "integer" }, maxResponseBytes: { type: "integer" }, outputFile: { type: "string", default: "" },
      },
      required: ["url"],
    },
    output: { schema: { type: "string" }, render(_args, value) { return [{ type: "text", text: value }]; } },
    timeoutMs: 125000,
    async execute(args, exec) {
      const startedAt = Date.now(); let proxyMode = "none"; let timer;
      const controller = new AbortController(); const abort = () => controller.abort(); exec.signal?.addEventListener("abort", abort, { once: true });
      try {
        const initial = new URL(args.url);
        if (!["http:", "https:"].includes(initial.protocol)) throw new Error("Only HTTP and HTTPS URLs are supported.");
        const prefixes = getPrefixes(settings); const applied = await applyCredentials(args, prefixes); const url = addQuery(args.url, applied.query);
        const headers = applied.headers; let body = applied.body;
        const method = String(args.method || "GET").toUpperCase();
        if (body !== undefined && body !== null && !["GET", "HEAD"].includes(method) && typeof body !== "string") {
          if (!Object.keys(headers).some((key) => key.toLowerCase() === "content-type")) headers["content-type"] = "application/json";
          body = JSON.stringify(body);
        }
        const proxy = proxyFor(url, args.proxy || "none"); proxyMode = proxy.proxyMode;
        timer = setTimeout(() => controller.abort(), Math.min(120000, Math.max(1, Number(args.timeoutMs || 30000))));
        const response = await fetch(url, { method, headers, body: ["GET", "HEAD"].includes(method) ? undefined : body, dispatcher: proxy.dispatcher, signal: controller.signal, redirect: "follow" });
        const bytes = new Uint8Array(await response.arrayBuffer());
        const returnLimits = getReturnLimits(settings);
        const requestedMaxChars = args.maxChars ?? (args.maxResponseBytes ? Math.floor(args.maxResponseBytes / 4) : returnLimits.defaultMaxChars);
        const maxChars = Math.min(returnLimits.maxCharsLimit, nonNegativeInteger(requestedMaxChars, returnLimits.defaultMaxChars));
        const text = new TextDecoder().decode(bytes); const shown = text.slice(0, maxChars); let preview = shown;
        if (shown.length === text.length && /application\/json|\+json/i.test(response.headers.get("content-type") || "")) { try { preview = redact(JSON.parse(shown)); } catch {} }
        const savedTo = await saveResponse(bytes, args.outputFile); const result = { ok: response.ok, status: response.status, statusText: response.statusText, body: preview, truncated: text.length > maxChars, bodyShownChars: shown.length, maxCharsApplied: maxChars, maxCharsLimit: returnLimits.maxCharsLimit, bytesRead: bytes.length, elapsedMs: Date.now() - startedAt, proxyMode, credentialReferencesApplied: { headers: (args.headersFromCredential || []).length, query: (args.queryFromCredential || []).length, body: (args.bodyFromCredential || []).length } };
        if (savedTo) { result.savedTo = savedTo; result.bytesWritten = bytes.length; }
        if (args.showHeaders) result.headers = headersObject(response.headers);
        return JSON.stringify(result, null, 2);
      } catch (error) {
        return JSON.stringify({ ok: false, error: error?.name === "AbortError" ? "Request timeout" : String(error?.message || error), elapsedMs: Date.now() - startedAt, proxyMode }, null, 2);
      } finally { if (timer) clearTimeout(timer); exec.signal?.removeEventListener("abort", abort); }
    },
  };
  ctx.effect(() => ctx.tools.register(tool), "http-request-dsh-plugin: register http_request");

  const skills = ctx.get("skills");
  if (skills) ctx.effect(() => skills.register({
    name: "http-request-tool",
    description: "介绍 http_request 工具的使用方法和凭据白名单配置方式",
    source: "bundled",
    invocation: { modelInvocable: true, userInvocable: true },
    content: [
      "# http_request 工具",
      "",
      "`http_request` 是原生 DSH HTTP(S) 请求工具，不经过 MCP 桥接，始终返回纯文本 JSON。",
      "",
      "返回限制：单次请求可传 `maxChars`；不传时使用 Settings 的 `defaultMaxChars`。在 **Settings > Plugins > http-request-mcp** 中修改 `defaultMaxChars` 和 `maxCharsLimit` 可配置默认返回长度与人工上限。`maxCharsLimit` 默认 200000，内部绝对上限为 1000000。指定 `outputFile` 时，完整响应仍会保存到文件。",
      "",
      "支持 `method`、`url`、`headers`、`query`、`body`、`proxy`、`timeoutMs`、`showHeaders`、`maxChars`、`outputFile`，以及凭据注入参数 `headersFromCredential`、`queryFromCredential`、`bodyFromCredential`。",
      "",
      "## 凭据注入格式",
      "",
      "三个参数都是对象数组，每个对象从 `target`（凭据目标名，必须通过白名单前缀校验）读取秘密，并把 `(prefix||\"\") + 秘密 + (suffix||\"\")` 写入指定位置；`prefix`/`suffix` 可选，用于拼接如 `Bearer ` 这类字面量。",
      "",
      "- `headersFromCredential`：`{ target, header, prefix?, suffix? }`，把秘密写入名为 `header` 的请求头（如 `\"Authorization\"`）。",
      "- `queryFromCredential`：`{ target, name, prefix?, suffix? }`，把秘密写入名为 `name` 的查询参数（如 `\"api_key\"`）。",
      "- `bodyFromCredential`：`{ target, path, prefix?, suffix? }`，`path` 为非空字符串数组，表示写入请求体的 JSON 键路径（如 `[\"auth\",\"apiKey\"]`）。",
      "",
      "## 凭据后端（按平台）",
      "",
      "- **Windows**：读取 Credential Manager，`target` 即凭据目标名。",
      "- **Linux**：只支持 `pass`，执行 `pass show <target>`，取输出第一行。写入示例：`pass insert newapi/mykey`。需要已安装 pass 并初始化密码存储（`pass init <gpg-id>`）。",
      "",
      "## 修改凭据白名单",
      "",
      "默认前缀是 `newapi/`、`openclaw/`、`upstreamops/`。进入 DSH Web GUI 的 **Settings > Plugins > http-request-mcp**，修改 `credentialPrefixes` 字符串数组，保存后按 `live` 设置立即生效，并持久化到配置文件。",
      "",
      "也可以使用环境变量 `HTTP_REQUEST_MCP_CREDENTIAL_PREFIXES`，值为逗号分隔的前缀列表。Settings 配置优先于环境变量。",
      "",
      "只有以允许前缀开头的凭据 target 才能被读取（所有平台、所有后端一致）；未通过白名单的请求会返回 JSON 错误，不会读取或发送秘密。",
    ].join("\n"),
  }), "http-request-dsh-plugin: register skill");
}
