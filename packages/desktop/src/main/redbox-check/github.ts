import { isStableRedboxVersion } from "../../../scripts/desktop-product-identity.mjs";
import type { GitHubReleaseSource, SourceFailure } from "./contract.js";

const API = "https://api.github.com";
const REPOSITORY_ID = 1512711852;
const OWNER_ID = 316807651;
const REPOSITORY = `${API}/repositories/${REPOSITORY_ID}`;
const TAG_PREFIX = "redbox-v";
const MAX_TAG_DEPTH = 4;
const MAX_JSON_BYTES = 1024 * 1024;
const MANIFEST = "redbox-update-v1.json";
const SIGNATURE = `${MANIFEST}.sig`;
const MAX_MANIFEST_BYTES = 16 * 1024;
const SIGNATURE_BYTES = 64;
const MAX_PACKAGE_BYTES = 500 * 1024 * 1024;
const MAX_NOTES = 2048;
const MAX_ASSETS = 100;
const CHECK_MS = 20_000;
const MAX_REDIRECT = 8192;

type Failure = SourceFailure["failure"];
type Row = Record<string, unknown>;

class SourceError extends Error {
  readonly code: Failure;
  constructor(code: Failure) {
    super(code);
    this.code = code;
  }
}

function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new SourceError("verification");
}

function failure(error: unknown, signal: AbortSignal): SourceFailure {
  const cause = signal.aborted ? signal.reason : error;
  if (cause instanceof Error && cause.name === "TimeoutError") return { failure: "timeout" };
  if (signal.aborted) return { failure: "unavailable" };
  return { failure: error instanceof SourceError ? error.code : "offline" };
}

function row(value: unknown): Row {
  requireValid(value && typeof value === "object" && !Array.isArray(value));
  return value as Row;
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function projectPath(repository: Row) {
  const owner = row(repository.owner);
  requireValid(
    repository.id === REPOSITORY_ID &&
      owner.id === OWNER_ID &&
      (repository.private === undefined || repository.private === false) &&
      typeof owner.login === "string" &&
      owner.login.length <= 39 &&
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(owner.login) &&
      typeof repository.name === "string" &&
      /^[a-z0-9._-]{1,100}$/i.test(repository.name) &&
      repository.name !== "." &&
      repository.name !== ".." &&
      repository.full_name === `${owner.login}/${repository.name}`,
  );
  return `${API}/repos/${repository.full_name}`;
}

function discard(response: Response) {
  void response.body?.cancel().catch(() => undefined);
}

function length(response: Response): number | undefined {
  const value = response.headers.get("content-length");
  if (value === null) return;
  // 只向缓存层交付无歧义的字节计数，不可静默丢掉冲突的 Transfer-Encoding。
  const size = Number(value);
  requireValid(
    positive(size) && value === String(size) && !response.headers.has("transfer-encoding"),
  );
  return size;
}

function assetRedirect(location: string | null): string {
  // 不让 URL 构造器先折叠反斜线、点段或空 userinfo。签名查询串仅在这次请求中保留。
  requireValid(
    location &&
      location.length <= MAX_REDIRECT &&
      /^https:\/\/(?:release-assets|objects)\.githubusercontent\.com(?::443)?\/[^/?#]/i.test(
        location,
      ) &&
      !/[\\#\s\p{Cc}\p{Cf}]/u.test(location),
  );
  const path = location.split("?", 1)[0]!;
  requireValid(!/\/(?:\.|\.\.)(?:\/|$)|%(?:2f|5c|2e|25|23|3f)/i.test(path));
  const target = new URL(location);
  requireValid(
    target.protocol === "https:" &&
      !target.port &&
      !target.username &&
      !target.password &&
      (target.hostname === "release-assets.githubusercontent.com" ||
        target.hostname === "objects.githubusercontent.com"),
  );
  return target.href;
}

async function get(
  request: typeof fetch,
  url: string,
  kind: "metadata" | "latest" | "asset" | "cdn",
  signal: AbortSignal,
): Promise<Response> {
  signal.throwIfAborted();
  const binary = kind === "asset" || kind === "cdn";
  const headers: Record<string, string> = {
    Accept: binary ? "application/octet-stream" : "application/vnd.github+json",
  };
  if (kind !== "cdn") {
    headers["X-GitHub-Api-Version"] = "2022-11-28";
    headers["User-Agent"] = "ZCode-Redbox-Updates";
  }
  // 即使注入的传输没有响应 abort，也必须及时退出并释放稍后返回的响应体。
  const stopped = Promise.withResolvers<never>();
  const stop = () => stopped.reject(signal.reason);
  signal.addEventListener("abort", stop, { once: true });
  let response: Response;
  try {
    const pending = Promise.resolve(
      request(url, {
        method: "GET",
        headers,
        signal,
        credentials: "omit",
        redirect: "manual",
        cache: "no-store",
        referrerPolicy: "no-referrer",
      }),
    ).then((result) => {
      if (signal.aborted) {
        discard(result);
        signal.throwIfAborted();
      }
      return result;
    });
    response = await Promise.race([pending, stopped.promise]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
  try {
    signal.throwIfAborted();
    requireValid(!response.redirected && (!response.url || response.url === url));
    const status = response.status;
    if (kind === "latest" && status === 404) return response;
    if (status === 403 || status === 429) throw new SourceError("rate");
    if (status >= 400) throw new SourceError("unavailable");
    if (kind === "asset" && [301, 302, 303, 307, 308].includes(status)) {
      const next = assetRedirect(response.headers.get("location"));
      discard(response);
      return get(request, next, "cdn", signal);
    }
    requireValid(
      status === 200 &&
        response.body &&
        !response.bodyUsed &&
        !response.body.locked &&
        !response.headers.has("content-range"),
    );
    if (binary) {
      const encoding = response.headers.get("content-encoding");
      requireValid(encoding === null || encoding.toLowerCase() === "identity");
    }
    return response;
  } catch (error) {
    discard(response);
    throw error;
  }
}

async function readBytes(
  response: Response,
  signal: AbortSignal,
  limit: number,
  expected?: number,
) {
  const reader = response.body!.getReader();
  const stop = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    const declared = length(response);
    requireValid(
      declared === undefined ||
        (declared <= limit && (expected === undefined || declared === expected)),
    );
    // 自动解压的 JSON 的 Content-Length 可能描述线上压缩体；实际解码后的字节仍受硬上限约束。
    const wireLength =
      (response.headers.get("content-encoding") ?? "identity").toLowerCase() === "identity"
        ? declared
        : undefined;
    const result = Buffer.alloc(wireLength ?? limit);
    let received = 0;
    for (;;) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) break;
      requireValid(chunk.value.byteLength <= result.byteLength - received);
      result.set(chunk.value, received);
      received += chunk.value.byteLength;
    }
    requireValid(
      received > 0 &&
        (wireLength === undefined || received === wireLength) &&
        (expected === undefined || received === expected),
    );
    return result.subarray(0, received);
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}

async function json(response: Response, signal: AbortSignal): Promise<unknown> {
  const data = await readBytes(response, signal, MAX_JSON_BYTES);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
  } catch {
    throw new SourceError("verification");
  }
}

function notes(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  // 发布说明不属于 v1 签名内容；只抄录有限纯文本，不转交链接、签名参数或控制字符。
  const words = value
    .slice(0, MAX_NOTES * 4)
    .normalize("NFKC")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\p{Cf}/gu, "")
    .replace(/<[^<>]*>/g, " ")
    .split(/\s+/u, MAX_NOTES);
  const text = words
    .filter(
      (word) =>
        word &&
        word.length <= MAX_NOTES &&
        !/(?:[<>]|:\/\/|githubusercontent\.com|https?%3a|[?&]\w+=|(?:token|sig|signature|x-amz-[a-z-]{1,48})=)/i.test(
          word,
        ),
    )
    .join(" ");
  return text.slice(0, MAX_NOTES).toWellFormed().trim() || undefined;
}

function assets(value: unknown) {
  requireValid(Array.isArray(value) && value.length >= 3 && value.length <= MAX_ASSETS);
  const names = new Set<string>();
  const ids = new Set<number>();
  const files = value.map((item) => {
    const { id, name, state, size, digest } = row(item);
    requireValid(
      positive(id) &&
        !ids.has(id) &&
        typeof name === "string" &&
        name.length > 0 &&
        name.length <= 255 &&
        !names.has(name.toLowerCase()) &&
        !/[\\/?#:\p{Cc}\p{Cf}]/u.test(name),
    );
    ids.add(id);
    names.add(name.toLowerCase());
    requireValid(
      typeof state === "string" &&
        (digest == null || (typeof digest === "string" && /^sha256:[0-9a-f]{64}$/.test(digest))),
    );
    return { id, name, state, size, digest };
  });
  const manifest = files.find((asset) => asset.name === MANIFEST);
  const signature = files.find((asset) => asset.name === SIGNATURE);
  const packages = files.filter((asset) => /\.zip$/i.test(asset.name));
  const zip = packages[0];
  requireValid(
    manifest &&
      manifest.state === "uploaded" &&
      positive(manifest.size) &&
      manifest.size <= MAX_MANIFEST_BYTES,
  );
  requireValid(signature && signature.state === "uploaded" && signature.size === SIGNATURE_BYTES);
  requireValid(
    packages.length === 1 &&
      zip &&
      zip.state === "uploaded" &&
      positive(zip.size) &&
      zip.size <= MAX_PACKAGE_BYTES,
  );
  return {
    files: [manifest, signature, zip],
    manifestId: manifest.id,
    manifestSize: manifest.size,
    signatureId: signature.id,
  };
}

async function resolveTag(
  metadata: (url: string) => Promise<unknown>,
  project: string,
  tag: string,
) {
  const ref = row(await metadata(`${project}/git/ref/tags/${tag}`));
  requireValid(ref.ref === `refs/tags/${tag}`);
  let target = row(ref.object);
  const seen = new Set<string>();
  for (;;) {
    const { sha, type } = target;
    requireValid(typeof sha === "string" && /^[0-9a-f]{40}$/.test(sha) && !seen.has(sha));
    if (type === "commit") return { name: tag, commit: { sha } };
    requireValid(type === "tag" && seen.size < MAX_TAG_DEPTH);
    seen.add(sha);
    const item = row(await metadata(`${project}/git/tags/${sha}`));
    requireValid(
      item.sha === sha &&
        typeof item.tag === "string" &&
        item.tag.length > 0 &&
        item.tag.length <= 255 &&
        (seen.size !== 1 || item.tag === tag),
    );
    target = row(item.object);
  }
}

const assetUrl = (id: number) => `${REPOSITORY}/releases/assets/${id}`;

async function readSnapshot(request: typeof fetch, signal: AbortSignal) {
  const metadata = async (url: string) => json(await get(request, url, "metadata", signal), signal);
  const project = projectPath(row(await metadata(REPOSITORY)));
  const repository = { id: REPOSITORY_ID, owner: { id: OWNER_ID } };
  const latest = await get(request, `${project}/releases/latest`, "latest", signal);
  const missing = latest.status === 404;
  let record: Row;
  if (missing) {
    // GitHub 对不可访问仓库同样返回 404，必须由列表成功响应证明是没有发布。
    discard(latest);
    const releases = await metadata(`${project}/releases?per_page=1`);
    requireValid(Array.isArray(releases) && releases.length <= 1);
    if (releases.length === 0) return { repository, release: null };
    record = row(releases[0]);
  } else {
    record = row(await json(latest, signal));
  }
  const { id, draft, prerelease, tag_name, published_at } = record;
  requireValid(positive(id) && typeof draft === "boolean" && typeof prerelease === "boolean");
  if (draft || prerelease) return { repository, release: { id, draft, prerelease } };
  if (missing) throw new SourceError("unavailable");
  requireValid(
    typeof tag_name === "string" &&
      tag_name.startsWith(TAG_PREFIX) &&
      isStableRedboxVersion(tag_name.slice(TAG_PREFIX.length)),
  );
  requireValid(
    typeof published_at === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(published_at) &&
      Number.isFinite(Date.parse(published_at)) &&
      new Date(published_at).toISOString() === published_at.replace("Z", ".000Z"),
  );
  const { files, manifestId, manifestSize, signatureId } = assets(record.assets);
  const tag = await resolveTag(metadata, project, tag_name);
  const readFile = async (assetId: number, size: number) =>
    readBytes(await get(request, assetUrl(assetId), "asset", signal), signal, size, size);
  const manifest = await readFile(manifestId, manifestSize);
  const signature = await readFile(signatureId, SIGNATURE_BYTES);
  return {
    repository,
    release: { id, draft, prerelease, tag_name, published_at, assets: files },
    tag,
    manifest,
    signature,
    notes: notes(record.body),
    publishedAt: published_at,
  };
}

// 不把 CDN 的短期签名 URL、原始响应头或流异常交给上层。文件长度和哈希最终由暂存器核验。
function packageResponse(response: Response, signal: AbortSignal): Response {
  const size = length(response);
  requireValid(size === undefined || size <= MAX_PACKAGE_BYTES);
  signal.throwIfAborted();
  const reader = response.body!.getReader();
  const stop = () => {
    void reader.cancel().catch(() => undefined);
  };
  let abort: () => void;
  const cleanup = () => signal.removeEventListener("abort", abort);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      abort = () => {
        controller.error(new Error("Package read cancelled"));
        stop();
      };
      signal.addEventListener("abort", abort, { once: true });
    },
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (signal.aborted) return;
        if (chunk.done) {
          cleanup();
          controller.close();
        } else controller.enqueue(chunk.value);
      } catch {
        cleanup();
        controller.error(new Error("Package read failed"));
        stop();
      }
    },
    cancel() {
      cleanup();
      stop();
    },
  });
  return new Response(stream, {
    headers: size === undefined ? {} : { "Content-Length": String(size) },
  });
}

/** Main injects its dedicated transport. Never consult ambient fetch, Git credentials or browser state. */
export function createGitHubReleaseSource(request: typeof fetch): GitHubReleaseSource {
  return {
    async read(signal) {
      const bounded = AbortSignal.any([signal, AbortSignal.timeout(CHECK_MS)]);
      try {
        return await readSnapshot(request, bounded);
      } catch (error) {
        return failure(error, bounded);
      }
    },
    async open(assetId, signal) {
      if (!positive(assetId)) return { failure: "verification" };
      let response: Response | undefined;
      try {
        // 仅 Main 持有可信 offer 的 assetId。下载截止由同一外层操作管理，不能沿用清单的短截止。
        response = await get(request, assetUrl(assetId), "asset", signal);
        return packageResponse(response, signal);
      } catch (error) {
        if (response) discard(response);
        return failure(error, signal);
      }
    },
  };
}
