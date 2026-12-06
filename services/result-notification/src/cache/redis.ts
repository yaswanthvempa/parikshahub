import net from "node:net";

function getRedisEndpoint(): { host: string; port: number } | null {
  const urlText = process.env.REDIS_URL;
  if (urlText) {
    try {
      const parsed = new URL(urlText);
      return {
        host: parsed.hostname || "localhost",
        port: Number(parsed.port || 6379),
      };
    } catch {
      return null;
    }
  }
  const host = process.env.REDIS_HOST;
  if (!host) {
    return null;
  }
  return {
    host,
    port: Number(process.env.REDIS_PORT ?? 6379),
  };
}

function encodeCommand(args: string[]): Buffer {
  const parts: string[] = [`*${args.length}\r\n`];
  for (const arg of args) {
    const byteLen = Buffer.byteLength(arg, "utf8");
    parts.push(`$${byteLen}\r\n${arg}\r\n`);
  }
  return Buffer.from(parts.join(""), "utf8");
}

function parseRespReply(buf: Buffer): { done: boolean; value: string | null } {
  const text = buf.toString("utf8");
  if (!text.includes("\r\n")) {
    return { done: false, value: null };
  }
  const firstChar = text[0];
  if (firstChar === "+" || firstChar === ":" || firstChar === "-") {
    const idx = text.indexOf("\r\n");
    return { done: true, value: text.slice(1, idx) };
  }
  if (firstChar === "$") {
    const firstEnd = text.indexOf("\r\n");
    const len = Number(text.slice(1, firstEnd));
    if (len === -1) {
      return { done: true, value: null };
    }
    const bodyStart = firstEnd + 2;
    const bodyBuf = buf.subarray(bodyStart);
    if (bodyBuf.length < len + 2) {
      return { done: false, value: null };
    }
    return {
      done: true,
      value: bodyBuf.subarray(0, len).toString("utf8"),
    };
  }
  return { done: true, value: null };
}

async function sendRedisCommand(args: string[]): Promise<string | null> {
  const endpoint = getRedisEndpoint();
  if (!endpoint || process.env.REDIS_CACHE_DISABLED === "true") {
    return null;
  }

  return new Promise((resolve) => {
    const socket = net.createConnection({
      host: endpoint.host,
      port: endpoint.port,
    });
    const chunks: Buffer[] = [];
    let settled = false;

    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };

    socket.setTimeout(350, () => finish(null));
    socket.on("error", () => finish(null));
    socket.on("connect", () => {
      socket.write(encodeCommand(args));
    });
    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      const parsed = parseRespReply(Buffer.concat(chunks));
      if (parsed.done) {
        finish(parsed.value);
      }
    });
  });
}

export async function getCachedJson<T>(key: string): Promise<T | null> {
  try {
    const raw = await sendRedisCommand(["GET", key]);
    if (!raw) {
      return null;
    }
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function setCachedJson(
  key: string,
  value: unknown,
  ttlSeconds = 60,
): Promise<void> {
  try {
    await sendRedisCommand(["SET", key, JSON.stringify(value), "EX", String(ttlSeconds)]);
  } catch {
    // Graceful degradation when Redis is unavailable
  }
}

export async function deleteCachedKeys(keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  try {
    await sendRedisCommand(["DEL", ...keys]);
  } catch {
    // Graceful degradation
  }
}
