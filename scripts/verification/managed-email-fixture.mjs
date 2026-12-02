import assert from "node:assert/strict";
import http from "node:http";

export async function startManagedEmailFixture() {
  const jobs = new Map();
  const calls = [];
  const server = http.createServer(async (request, response) => {
    try {
      assert.match(request.headers.authorization ?? "", /Credential=wiki-test-scheduler-key\/\d{8}\/ap-south-1\/execute-api\/aws4_request/);
      const method = request.method;
      const key = method === "POST" ? request.headers["idempotency-key"] : request.url?.match(/^\/v1\/send\/([A-Za-z0-9._:~-]+)$/)?.[1];
      assert.match(key, /^wiki-(invite|reset|notification)-[A-Za-z0-9-]+$/);
      calls.push({ method, key });
      const previous = jobs.get(key);
      if (method === "GET" && !previous) return response.writeHead(404).end();
      if (method === "GET") return response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ status: "accepted", provider_message_id: "fixture-" + key }));
      assert.equal(method, "POST");
      assert.equal(request.url, "/v1/send");
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const bytes = Buffer.concat(chunks).toString();
      const message = JSON.parse(bytes);
      assert.match(message.to, /@pages\.test$/);
      assert.ok(message.subject && message.text && message.html);
      if (previous && previous.bytes !== bytes) return response.writeHead(409).end();
      if (!previous) jobs.set(key, { bytes, message });
      return response.writeHead(previous ? 200 : 202, { "Content-Type": "application/json" }).end('{"status":"queued"}');
    } catch (error) {
      console.error("Managed mail fixture received an invalid request:", error.message);
      response.writeHead(400).end();
    }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  return { server, jobs, calls };
}
