import { createServer, type Server } from "node:http";
import { pathToFileURL } from "node:url";

/** A tiny backend for the gateway to forward to. /fail always answers 500. */
export function createUpstream(): { server: Server; hits: () => number } {
  let hits = 0;
  const server = createServer((req, res) => {
    hits += 1;
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const status = req.url?.startsWith("/fail") ? 500 : 200;
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ method: req.method, path: req.url, body: Buffer.concat(chunks).toString() }));
    });
  });
  return { server, hits: () => hits };
}

// Run directly (npm run start:upstream, or the docker image).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 4000);
  createUpstream().server.listen(port, () => console.log(`upstream listening on :${port}`));
}
