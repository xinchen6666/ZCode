import type { DiscoveryTarget } from "./contract.js";

export type { DiscoveryTarget } from "./contract.js";

/** Keep path-level tenant boundaries even when two gateways share the same origin. */
export function providerCredentialScope(value: string): string {
  try {
    const url = new URL(value.trim());
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return "";
    return url.origin + url.pathname.replace(/\/+$/, "") + url.search + url.hash;
  } catch {
    return "";
  }
}

/** Input is a canonical WHATWG URL hostname, or a numeric address returned by DNS. */
export function isPublicDiscoveryHost(host: string): boolean {
  if (host.includes(":")) {
    // Global unicast only. Exclude transition, special-purpose and documentation ranges.
    const [first, second] = host.replace(/^\[/, "").split(":");
    if (!first || !/^[23][\da-f]{3}$/i.test(first)) return false;
    const prefix = Number.parseInt(first, 16);
    const subnet = Number.parseInt(second || "0", 16);
    return !(
      (prefix === 0x2001 && (subnet < 0x200 || subnet === 0xdb8)) ||
      prefix === 0x2002 ||
      (prefix === 0x3fff && subnet < 0x1000)
    );
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a = 0, b = 0, c = 0] = host.split(".").map(Number);
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b < 128) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b < 32) ||
      (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
    );
  }
  return (
    host.length <= 253 &&
    host.includes(".") &&
    !/(?:^|\.)(?:localhost|local|internal|lan|home\.arpa)$/i.test(host) &&
    host.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
  );
}

/** The same pure derivation drives the preview and the Host's independent admission. */
export function resolveDiscoveryTarget(
  baseUrl: string,
  apiFormat: string,
  templateId?: string | null,
): DiscoveryTarget | undefined {
  if (
    typeof baseUrl !== "string" ||
    baseUrl.length > 4096 ||
    (apiFormat !== "anthropic-messages" &&
      apiFormat !== "openai-chat-completions" &&
      apiFormat !== "openai-responses")
  )
    return;
  const raw = baseUrl.trim();
  // URL 会静默折叠点段和反斜杠，必须在解析前检查，避免把密钥送到另一租户路径。
  if (
    !/^https:\/\/[^/]/i.test(raw) ||
    /[\\?#\s\p{Cc}\p{Cf}]/u.test(raw) ||
    /^https:\/\/[^/]*@/i.test(raw) ||
    /\/(?:\.|\.\.)(?:\/|$)/.test(raw) ||
    /%(?:2e|2f|5c|25|3f|23|0[0-9a-f]|1[0-9a-f]|7f)|%(?![0-9a-f]{2})/i.test(raw)
  )
    return;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return;
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    !isPublicDiscoveryHost(parsed.hostname)
  )
    return;
  const { origin, host } = parsed;
  let path = parsed.pathname.replace(/\/+$/, "");
  if (path.includes("//")) return;
  if (apiFormat === "anthropic-messages") {
    if (
      templateId === "deepseek" &&
      origin === "https://api.deepseek.com" &&
      path === "/anthropic"
    ) {
      return { url: `${origin}/models`, host, auth: "bearer" };
    }
    path = path.replace(/\/(?:messages|models)$/i, "");
    if (!/\/v1$/i.test(path)) path += "/v1";
    return { url: `${origin}${path}/models`, host, auth: "anthropic" };
  }
  // Responses 与 Chat Completions 只区分对话请求；目录使用用户实际配置的 API 根。
  path = path.replace(/\/(?:chat\/completions|responses|models)$/i, "");
  return { url: `${origin}${path}/models`, host, auth: "bearer" };
}
