import {
  providerCredentialScope,
  resolveDiscoveryTarget,
  type DiscoveryTarget,
  type ProviderSettingsProviderView,
} from "@zcode/provider";
import type {
  DiscoveryError,
  DiscoveryRequest,
  DiscoveryResult,
  ModelDiscoveryContract,
} from "./contract.js";
import { parseListing } from "./domain/listing.js";

const MAX_BYTES = 1_048_576;
const DEADLINE_MS = 5_000;
const MAX_QUERIES = 4;
const MAX_SUBSCRIBERS = 8;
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
  apiFormat: string,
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
    return parseListing(JSON.parse(text + decoder.decode()), key, apiFormat);
  } catch (error) {
    return failure(
      error instanceof SyntaxError || error instanceof TypeError ? "invalid" : "network",
    );
  } finally {
    signal.removeEventListener("abort", cancelRead);
    cancelRead();
  }
}

interface Draft {
  readonly providerId: string;
  readonly apiFormat: string;
  readonly scope: string;
  readonly bound: boolean;
  readonly key: string;
}

function admit(provider: Provider | undefined, draft: Draft): DiscoveryTarget | undefined {
  if (!provider || provider.providerId !== draft.providerId) return;
  const config = provider.effectiveConfig;
  if (config.group !== "standard-personal" || config.access?.type !== "api-key") return;
  const saved = providerCredentialScope(config.api?.baseUrl ?? "");
  // 自定义网关可能只相差租户路径。草稿声明不能授权把旧凭据或隐式头转交新目标。
  if (
    saved !== draft.scope &&
    (!draft.bound ||
      config.access.apiKey?.trim() === draft.key ||
      Object.keys(config.api?.headers ?? {}).length > 0)
  )
    return;
  return resolveDiscoveryTarget(draft.scope, draft.apiFormat, provider.templateId);
}

async function query(
  fetch: typeof globalThis.fetch,
  target: DiscoveryTarget,
  draft: Draft,
  signal: AbortSignal,
): Promise<DiscoveryResult> {
  signal.throwIfAborted();
  const headers: Record<string, string> = { Accept: "application/json" };
  if (target.auth === "anthropic") {
    headers["x-api-key"] = draft.key;
    headers["anthropic-version"] = "2023-06-01";
  } else {
    headers.Authorization = `Bearer ${draft.key}`;
  }
  const response = await fetch(target.url, {
    method: "GET",
    signal,
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    headers,
  });
  return readListing(response, draft.key, draft.apiFormat, signal);
}

type Complete = (result: DiscoveryResult) => void;
interface Flight {
  readonly matches: (draft: Draft) => boolean;
  readonly controller: AbortController;
  readonly subscribers: Map<string, Complete>;
  readonly deadline: ReturnType<typeof setTimeout>;
  request?: { target: DiscoveryTarget; result: Promise<DiscoveryResult> };
}

/** One bounded set per Environment. Reserve capacity before any asynchronous settings read. */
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

  function reserve(draft: Draft): Flight {
    const flight: Flight = {
      matches: (next) =>
        next.providerId === draft.providerId &&
        next.scope === draft.scope &&
        next.apiFormat === draft.apiFormat &&
        next.key === draft.key,
      controller: new AbortController(),
      subscribers: new Map(),
      deadline: setTimeout(() => finish(flight, failure("timeout")), DEADLINE_MS),
    };
    flights.add(flight);
    return flight;
  }

  async function subscribe(flight: Flight, draft: Draft, id: string, complete: Complete) {
    const provider = await transport.readProvider(draft.providerId);
    // 配置读取前仅占用名额。不能让后来的订阅者借已批准请求绕过各自的实例和目标校验。
    if (flight.subscribers.get(id) !== complete) return failure("cancelled");
    const target = admit(provider, draft);
    if (!target) return failure("unsupported");
    if (!transport.fetch) return failure("unavailable");
    flight.request ??= {
      target,
      result: query(transport.fetch, target, draft, flight.controller.signal),
    };
    const request = flight.request;
    if (target.url !== request.target.url || target.auth !== request.target.auth) {
      return failure("unsupported");
    }
    return request.result;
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
        !resolveDiscoveryTarget(input.baseUrl, input.apiFormat)
      )
        return failure("unsupported");
      const { requestId, providerId, apiFormat, keyScope } = input;
      const scope = providerCredentialScope(input.baseUrl);
      if (!scope || (keyScope !== undefined && keyScope !== scope)) return failure("unsupported");
      const key = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
      if (!/^[\x21-\x7e]{1,4096}$/.test(key)) return failure("key");
      const draft: Draft = { providerId, apiFormat, scope, key, bound: keyScope === scope };
      const current = [...flights];
      if (current.some((item) => item.subscribers.has(requestId))) return failure("busy");
      const matching = current.find((item) => item.matches(draft));
      if (matching ? matching.subscribers.size >= MAX_SUBSCRIBERS : flights.size >= MAX_QUERIES) {
        return failure("busy");
      }
      const flight = matching ?? reserve(draft);
      return new Promise<DiscoveryResult>((resolve) => {
        const complete: Complete = (result) => {
          if (flight.subscribers.get(requestId) !== complete) return;
          flight.subscribers.delete(requestId);
          resolve(result);
          if (!flight.subscribers.size) finish(flight, result);
        };
        flight.subscribers.set(requestId, complete);
        void subscribe(flight, draft, requestId, complete).then(complete, () =>
          complete(failure("network")),
        );
      });
    },
    async cancelModelDiscovery(requestId) {
      for (const flight of flights) {
        const complete = flight.subscribers.get(requestId);
        if (!complete) continue;
        complete(failure("cancelled"));
        return;
      }
    },
    dispose() {
      disposed = true;
      for (const flight of flights) finish(flight, failure("cancelled"));
    },
  };
}
