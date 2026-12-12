import type { AuthInfo } from "@modelcontextprotocol/server";

// Who is calling, worked out once per request by the /mcp guard in index.ts
// and handed to the tools. Tools never take a user or company as an argument:
// the model could put anything there.
export interface Caller {
  /** The signed-in user (the token's `sub`). */
  userId: string;
  /** The company they chose when they connected (the token's `org_id`). */
  orgId: string;
  /** Their role in that company right now, read from D1 on this request. */
  role: "admin" | "member";
}

// The guard puts the caller in AuthInfo.extra; the MCP handler passes AuthInfo
// to the server factory, so createServer can read it here.
export function callerFrom(authInfo: AuthInfo | undefined): Caller {
  const caller = authInfo?.extra?.caller as Caller | undefined;
  // Never happens: /mcp only reaches the MCP server after the guard. If it
  // ever did, failing is safer than running tools with no identity.
  if (!caller) throw new Error("No signed-in caller for this request.");
  return caller;
}
