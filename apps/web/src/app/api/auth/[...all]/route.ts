import { handleAuthRequest } from "@/server/auth";

// The auth instance is built per process on first request (it needs the environment).
// handleAuthRequest passes Better Auth the client address TRUST_PROXY lets us know, and nothing else.
export const GET = (req: Request) => handleAuthRequest(req);
export const POST = (req: Request) => handleAuthRequest(req);
