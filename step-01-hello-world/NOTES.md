Live MCP URL: https://learn-mcp-step-01.alihaider-mcp.workers.dev/mcp

# Step 01 notes: Hello World MCP server

Stockroom's first remote MCP server, running on Cloudflare Workers. It has two tools:

- `greet`: takes a required `name` and returns a friendly greeting.
- `get_time`: takes an optional IANA `timezone` (for example `Asia/Karachi`) and returns the current time. With no timezone it uses UTC.

It uses Cloudflare's stateless `createMcpHandler`. A factory builds a new `McpServer` for every request, so no request data is kept in memory between calls.

## Run locally

Run these from inside `step-01-hello-world`:

```powershell
npm install
npm run dev
```

The server runs at `http://localhost:8787/mcp`. To try it in the MCP Inspector, open a second terminal and run:

```powershell
npx @modelcontextprotocol/inspector
```

In the Inspector page, choose Transport Type **Streamable HTTP**, enter the URL `http://localhost:8787/mcp` and click **Connect**. Then go to **Tools**, click **List Tools** and run a tool.

## Test

```powershell
npm run typecheck
npm test
```

- `typecheck` creates the Worker types (`wrangler types`) and then checks all the TypeScript, including the test.
- `npm test` runs Vitest inside the real Workers runtime. The test sends 20 `greet` calls at the same time, and each reply must contain its own name and no one else's.

## Deploy

```powershell
npx wrangler login
npx wrangler deploy
```

- `wrangler login` opens the browser so you can approve access to your Cloudflare account. You only need to do it once.
- `wrangler deploy` publishes the Worker as `learn-mcp-step-01` on my workers.dev subdomain, `alihaider-mcp`. I registered that subdomain once, in the Cloudflare dashboard.
- Clients must use the URL that ends in `/mcp`. Opening it in a browser shows "Method not allowed". That's normal: a browser sends GET, and MCP clients use POST.

## Connect to clients

- **Claude:** go to Customize → Connectors → + Add → Add custom connector. Paste the `/mcp` URL and choose **No sign-in**. Then, in a chat, switch the connector on with **+** → Connectors.
- **ChatGPT:** go to chatgpt.com/plugins → + → Add custom MCP server. Paste the `/mcp` URL and choose **No authentication**. Then, in a chat, type `@` and pick the plugin.
- Screenshots of `greet` being called are saved in this folder as `claude.png` and `chatgpt.png`.

## Practice

Practice: 1C, 2D, 3A, 4D, 5A, 6C, 7B, 8A, 9B, 10C (7/10; missed 1, 4, 8)

## Reflection

- What I learned: How to create a remote MCP server, why this server is stateless (a new server for every request, nothing kept in memory between calls), and how to set up a Cloudflare account to deploy it.
- What was hard and how I got past it: All of these concepts were new to me, so understanding them was tough. Working through them step by step, building, testing and deploying the server, gave me a much better understanding of how an MCP server is built.
- What I will learn next on my own: I want to go deeper into building MCP servers, starting with book lesson 17.4 on stateless servers (I missed practice questions 1 and 4) and lesson 12.2 on where Claude Code sessions run (question 8).