// Заглушка Google siteverify для Playwright в CI (см. base.ts).
// Принимает только токены `e2e:<action>` от заглушки api.js и отвечает как reCAPTCHA v3.
import { createServer } from "node:http";

const port = Number(process.env.CAPTCHA_STUB_PORT ?? 9999);
const hostname = process.env.CAPTCHA_STUB_HOSTNAME ?? "myapp.local";

createServer((req, res) => {
  let body = "";

  req.on("data", (chunk) => {
    body += chunk;
  });
  req.on("end", () => {
    const token = new URLSearchParams(body).get("response") ?? "";
    const ok = req.method === "POST" && token.startsWith("e2e:");
    const payload = ok
      ? {
          success: true,
          score: 0.9,
          action: token.slice("e2e:".length),
          hostname,
          challenge_ts: new Date().toISOString(),
        }
      : { success: false, "error-codes": ["invalid-input-response"] };

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(payload));
  });
}).listen(port, "127.0.0.1", () => {
  console.log(`captcha stub on http://127.0.0.1:${port}`);
});
