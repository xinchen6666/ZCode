import type { ProviderSettingsProviderView } from "@zcode/provider";
import type {
  DiscoveryError,
  DiscoveryRequest,
  DiscoveryResult,
  ModelDiscoveryContract,
} from "./contract.js";
import { officialMessagesRoot, parseListing } from "./domain/listing.js";

const MAX_BYTES = 1_048_576;
const DEADLINE_MS = 5_000;
const LISTING_URL = "https://api.deepseek.com/models";
const failure = (code: DiscoveryError): DiscoveryResult => ({ ok: false, code });

type Provider = Pick<ProviderSettingsProviderView, "providerId" | "templateId" | "effectiveConfig">;
interface Transport {
  readonly readProvider: (providerId: string) => Promise<Provider | undefined>;
  readonly fetch?: typeof fetch;
}

function statusCode(status: number): DiscoveryError {
  if (status === 401 || status === 403) return "auth";
  if (status === 404) return "missing";
  if (status === 429) return "rate";
  return status >= 500 ? "server" : "network";
}

async function readListing(
  response: Response,
  key: string,
  signal: AbortSignal,
): Promise<DiscoveryResult> {
  if (
    !response.ok ||
    response.redirected ||
    Number(response.headers.get("content-length")) > MAX_BYTES
  ) {
    void response.body?.cancel().catch(() => undefined);
    return failure(response.ok ? "invalid" : statusCode(response.status));
  }
  if (!response.body) return failure("invalid");
  const reader = response.body.getReader();
  // 部分代理在收到响应头后不再监听 fetch 的 signal；挂起的 read 也必须能退出。
  const cancelRead = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", cancelRead, { once: true });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let total = 0;
  let text = "";
  try {
    for (;;) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > MAX_BYTES) return failure("invalid");
      text += decoder.decode(chunk.value, { stream: true });
    }
    return parseListing(JSON.parse(text + decoder.decode()), key);
  } catch (error) {
    return failure(
      error instanceof SyntaxError || error instanceof TypeError ? "invalid" : "network",
    );
  } finally {
    signal.removeEventListener("abort", cancelRead);
    cancelRead();
  }
}

async function query(
  transport: Transport,
  providerId: string,
  key: string,
  signal: AbortSignal,
): Promise<DiscoveryResult> {
  if (!transport.fetch) return failure("unavailable");
  const provider = await transport.readProvider(providerId);
  const config = provider?.effectiveConfig;
  if (
    provider?.providerId !== providerId ||
    provider.templateId !== "deepseek" ||
    config?.group !== "standard-personal" ||
    config.access?.type !== "api-key" ||
    // UI 会阻止旧网关凭据随地址变更。RPC 同样拒绝复用原 Key 或带隐式认证头的跨源草稿。
    (!officialMessagesRoot(config.api?.baseUrl) &&
      (config.access.apiKey?.trim() === key || Object.keys(config.api?.headers ?? {}).length > 0))
  )
    return failure("unsupported");

  signal.throwIfAborted();
  // 官方目录不需要聊天自定义头。只借用当前 Host 的网络路由，不经过登录态中间件。
  const response = await transport.fetch(LISTING_URL, {
    method: "GET",
    signal,
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    headers: { Accept: "application/json", Authorization: `Bearer ${key}` },
  });
  return readListing(response, key, signal);
}

type Complete = (result: DiscoveryResult) => void;
interface Flight {
  readonly matches: (providerId: string, key: string) => boolean;
  readonly controller: AbortController;
  readonly subscribers: Map<string, Complete>;
  readonly deadline: ReturnType<typeof setTimeout>;
}

/** Per Environment, no result cache. Only the fixed official origin and protocol pass admission. */
export function createModelDiscovery(
  transport: Transport,
): ModelDiscoveryContract & { dispose(): void } {
  const flights = new Set<Flight>();
  let disposed = false;

  function finish(flight: Flight, result: DiscoveryResult) {
    if (!flights.delete(flight)) return;
    clearTimeout(flight.deadline);
    flight.controller.abort();
    for (const complete of flight.subscribers.values()) complete(result);
    flight.subscribers.clear();
  }

  function start(providerId: string, key: string): Flight {
    const controller = new AbortController();
    const flight: Flight = {
      matches: (id, candidate) => id === providerId && candidate === key,
      controller,
      subscribers: new Map(),
      deadline: setTimeout(() => finish(flight, failure("timeout")), DEADLINE_MS),
    };
    flights.add(flight);
    void query(transport, providerId, key, controller.signal).then(
      (result) => finish(flight, result),
      () => finish(flight, failure("network")),
    );
    return flight;
  }

  return {
    async discoverModels(input: DiscoveryRequest) {
      if (disposed) return failure("unavailable");
      if (
        !input ||
        typeof input.requestId !== "string" ||
        !/^[\w-]{12,80}$/.test(input.requestId) ||
        typeof input.providerId !== "string" ||
        !input.providerId ||
        input.providerId.length > 256 ||
        input.apiFormat !== "anthropic-messages" ||
        !officialMessagesRoot(input.baseUrl)
      )
        return failure("unsupported");
      const key = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
      if (!/^[\x21-\x7e]{1,4096}$/.test(key)) return failure("key");
      const current = [...flights];
      if (current.some((item) => item.subscribers.has(input.requestId))) return failure("busy");
      const matching = current.find((item) => item.matches(input.providerId, key));
      if ((!matching && flights.size >= 4) || (matching && matching.subscribers.size >= 8)) {
        return failure("busy");
      }
      const flight = matching ?? start(input.providerId, key);
      return new Promise<DiscoveryResult>((resolve) =>
        flight.subscribers.set(input.requestId, resolve),
      );
    },
    async cancelModelDiscovery(requestId) {
      for (const flight of flights) {
        const complete = flight.subscribers.get(requestId);
        if (!complete) continue;
        flight.subscribers.delete(requestId);
        complete(failure("cancelled"));
        if (!flight.subscribers.size) finish(flight, failure("cancelled"));
        return;
      }
    },
    dispose() {
      disposed = true;
      for (const flight of flights) finish(flight, failure("cancelled"));
    },
  };
}
