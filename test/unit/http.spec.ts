import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { formatBytes, formatCount } from "../../src/config";
import {
  accountOriginRequired,
  assertTrustedAccountOrigin,
  contentOrigin,
  contentDisposition,
  hasDedicatedContentOrigin,
  isolationCsp,
  isDiagramAssetPath,
  isPublicContentPath,
  mermaidDocumentCsp,
  MERMAID_SCRIPT_PATH,
  MERMAID_SCRIPT_URL,
  PELE_SCRIPT_PATH,
  PELE_SCRIPT_URL,
  MD_EXPAND_SCRIPT_PATH,
  isWorkersDev,
  normalizeRelPath,
  restoreR2Object,
  snapshotR2Object,
  tooLarge,
  wantsDownload,
} from "../../src/http";
import type { Env } from "../../src/types";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const originEnv = (overrides: Partial<Pick<Env, "PUBLIC_ORIGIN" | "CONTENT_ORIGIN">> = {}) =>
  ({ PUBLIC_ORIGIN: "https://hub.example.com", CONTENT_ORIGIN: "https://content.example.com", ...overrides }) as Env;

describe("path and download helpers", () => {
  it("requires a separate content origin", () => {
    expect(contentOrigin(originEnv())).toBe("https://content.example.com");
    expect(hasDedicatedContentOrigin(originEnv())).toBe(true);
    expect(hasDedicatedContentOrigin(originEnv({ CONTENT_ORIGIN: "https://hub.example.com" }))).toBe(false);
    expect(() => contentOrigin(originEnv({ CONTENT_ORIGIN: "https://hub.example.com" }))).toThrow(
      "CONTENT_ORIGIN must differ from PUBLIC_ORIGIN",
    );
    expect(contentOrigin(originEnv({ PUBLIC_ORIGIN: "http://127.0.0.1:8787", CONTENT_ORIGIN: "http://127.0.0.1:8787" }))).toBe(
      "http://127.0.0.1:8787",
    );
    expect(isPublicContentPath("/ada/s/demo/")).toBe(true);
    expect(isPublicContentPath("/account/s/demo/")).toBe(false);
    expect(isPublicContentPath("/%61ccount/f/abc123/file.html")).toBe(false);
  });

  it("rejects traversal, schemes, and junk path segments", () => {
    expect(normalizeRelPath("css/app.css")).toBe("css/app.css");
    expect(normalizeRelPath("./css/./app.css")).toBe("css/app.css");
    expect(normalizeRelPath("../secret")).toBeNull();
    expect(normalizeRelPath("/etc/passwd")).toBeNull();
    expect(normalizeRelPath("ok/__MACOSX/x")).toBeNull();
    expect(normalizeRelPath("")).toBeNull();
    expect(normalizeRelPath("javascript:alert(1)")).toBeNull();
    expect(normalizeRelPath("data:text/html,hi")).toBeNull();
    expect(normalizeRelPath("foo/bar:baz")).toBeNull();
  });

  it("treats download=1, true, or empty as an attachment", () => {
    expect(wantsDownload(new Request("https://e.test/f?download=1"))).toBe(true);
    expect(wantsDownload(new Request("https://e.test/f?download=true"))).toBe(true);
    expect(wantsDownload(new Request("https://e.test/f?download="))).toBe(true);
    expect(wantsDownload(new Request("https://e.test/f"))).toBe(false);
    expect(wantsDownload(new Request("https://e.test/f?download=0"))).toBe(false);
  });

  it("builds a single-line Content-Disposition", () => {
    expect(contentDisposition("attachment", 'notes"\n.md')).toBe('attachment; filename="notes.md"');
    expect(contentDisposition("inline", "index.html")).toBe('inline; filename="index.html"');
  });

  it("spots workers.dev hosts", () => {
    expect(isWorkersDev("energon.workers.dev")).toBe(true);
    expect(isWorkersDev("energon.example.com")).toBe(false);
  });

  it("tooLarge names this Energon's cap", () => {
    const err = tooLarge(6 * 1024 * 1024, "", 5 * 1024 * 1024);
    expect(err.status).toBe(413);
    expect(err.code).toBe("too_large");
    expect(err.message).toContain("5 MB");
    expect(err.message).not.toContain("25 MB");
    expect(err.extra.limit_bytes).toBe(5 * 1024 * 1024);
  });

  it("sandboxes HTML and SVG without allow-same-origin", () => {
    expect(isolationCsp("text/html; charset=utf-8")).toContain("sandbox");
    expect(isolationCsp("text/html")).not.toContain("allow-same-origin");
    expect(isolationCsp("image/svg+xml")).toContain("sandbox");
    expect(isolationCsp("text/plain")).toBeNull();
    expect(isolationCsp("application/javascript")).toBeNull();
  });

  it("sandboxes XML types, which browsers can render with script", () => {
    expect(isolationCsp("application/xml; charset=utf-8")).toContain("sandbox");
    expect(isolationCsp("text/xml")).toContain("sandbox");
    expect(isolationCsp("application/atom+xml")).toContain("sandbox");
    expect(isolationCsp("application/rss+xml")).not.toContain("allow-same-origin");
    expect(isolationCsp("application/json")).toBeNull();
  });

  it("locks diagram pages to the serving origin and serves the ESM under /static/pele/ and /static/mermaid/", () => {
    const csp = mermaidDocumentCsp("https://energon.example.com");
    expect(csp).toContain("sandbox");
    expect(csp).not.toContain("allow-same-origin");
    expect(csp).toContain("script-src https://energon.example.com 'unsafe-inline'");
    const { dependencies } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(dependencies.pele).toMatch(/^\d+\.\d+\.\d+$/);
    expect(dependencies["@mermaid-js/mermaid-max"]).toMatch(/^\d+\.\d+\.\d+$/);
    expect(PELE_SCRIPT_URL).toBe(`/static/pele/lazy.js?v=${dependencies.pele}`);
    expect(MERMAID_SCRIPT_URL).toBe(`/static/mermaid/mermaid.esm.min.mjs?v=${dependencies["@mermaid-js/mermaid-max"]}`);
    expect(isDiagramAssetPath(PELE_SCRIPT_PATH)).toBe(true);
    expect(isDiagramAssetPath("/static/pele/chunks/NV4XNBIS.js")).toBe(true);
    expect(isDiagramAssetPath(MERMAID_SCRIPT_PATH)).toBe(true);
    expect(isDiagramAssetPath(MD_EXPAND_SCRIPT_PATH)).toBe(true);
    expect(isDiagramAssetPath("/static/md-mermaid.mjs")).toBe(false);
    expect(isDiagramAssetPath("/static/pele.js")).toBe(false);
    expect(isDiagramAssetPath("/static/mermaid/chunks/diagram-flowchart.mjs")).toBe(true);
    expect(isDiagramAssetPath("/static/logo.svg")).toBe(false);
    expect(isDiagramAssetPath("/ada/s/docs/notes.md")).toBe(false);
    const wrangler = readFileSync(join(root, "wrangler.toml"), "utf8");
    expect(wrangler).toContain('"/static/pele/*"');
    expect(wrangler).toContain('"/static/mermaid/*"');
    expect(wrangler).toContain('"/static/md-expand.mjs"');
  });

  it("requires Origin on account mutations, not on GET", () => {
    expect(accountOriginRequired("POST", "/account/tokens")).toBe(true);
    expect(accountOriginRequired("PATCH", "/account/sites/demo")).toBe(true);
    expect(accountOriginRequired("GET", "/account/tokens/abc")).toBe(false);
    expect(accountOriginRequired("GET", "/account/data")).toBe(false);
    expect(accountOriginRequired("GET", "/account/files/abc/download")).toBe(false);
    const bad = new Request("http://127.0.0.1/account/tokens", { method: "POST" });
    expect(() => assertTrustedAccountOrigin(bad)).toThrow(/hub origin/);
    const cross = new Request("http://127.0.0.1/account/tokens", {
      method: "POST",
      headers: { origin: "https://energon.example.com" },
    });
    expect(() => assertTrustedAccountOrigin(cross)).toThrow(/hub origin/);
    const ok = new Request("http://127.0.0.1/account/tokens", {
      method: "POST",
      headers: { origin: "http://127.0.0.1" },
    });
    expect(() => assertTrustedAccountOrigin(ok)).not.toThrow();
  });
});

describe("display helpers", () => {
  it("formats bytes and counts the way Stats shows them", () => {
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(1024)).toBe("1 KB");
    expect(formatBytes(0)).toBe("0 B");
    expect(formatCount(180)).toBe("180");
  });
});

describe("R2 snapshot restore", () => {
  type Stored = {
    bytes: Uint8Array;
    httpMetadata?: R2HTTPMetadata;
    customMetadata?: Record<string, string>;
  };

  function memoryBucket() {
    const objects = new Map<string, Stored>();
    return {
      objects,
      async get(key: string) {
        const stored = objects.get(key);
        if (!stored) return null;
        return {
          httpMetadata: stored.httpMetadata,
          customMetadata: stored.customMetadata,
          bytes: async () => stored.bytes.slice(),
        };
      },
      async put(
        key: string,
        value: Uint8Array,
        options?: { httpMetadata?: R2HTTPMetadata; customMetadata?: Record<string, string> },
      ) {
        objects.set(key, {
          bytes: value instanceof Uint8Array ? value.slice() : new Uint8Array(value),
          httpMetadata: options?.httpMetadata,
          customMetadata: options?.customMetadata,
        });
      },
      async delete(key: string) {
        objects.delete(key);
      },
    };
  }

  it("snapshots missing keys as null and restores by deleting", async () => {
    const bucket = memoryBucket();
    await bucket.put("k", new Uint8Array([1, 2]), { httpMetadata: { contentType: "text/plain" } });
    expect(await snapshotR2Object(bucket as unknown as R2Bucket, "missing")).toBeNull();
    await restoreR2Object(bucket as unknown as R2Bucket, "k", null);
    expect(bucket.objects.has("k")).toBe(false);
  });

  it("round-trips bytes and metadata", async () => {
    const bucket = memoryBucket();
    await bucket.put("k", new Uint8Array([9, 8, 7]), {
      httpMetadata: { contentType: "application/octet-stream" },
      customMetadata: { via: "test" },
    });
    const snapshot = await snapshotR2Object(bucket as unknown as R2Bucket, "k");
    expect(snapshot?.httpMetadata?.contentType).toBe("application/octet-stream");
    expect(snapshot?.customMetadata).toEqual({ via: "test" });
    await bucket.put("k", new Uint8Array([0]), { httpMetadata: { contentType: "text/plain" } });
    await restoreR2Object(bucket as unknown as R2Bucket, "k", snapshot);
    const restored = bucket.objects.get("k");
    expect(Array.from(restored?.bytes ?? [])).toEqual([9, 8, 7]);
    expect(restored?.httpMetadata?.contentType).toBe("application/octet-stream");
    expect(restored?.customMetadata).toEqual({ via: "test" });
  });
});
