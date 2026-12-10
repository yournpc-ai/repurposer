import { API_URL } from "./api"

export function publicApiOrigin(): string {
  const trimmed = API_URL.trim().replace(/\/+$/, "")
  if (trimmed && !trimmed.includes("localhost") && !trimmed.includes("127.0.0.1")) {
    return trimmed
  }
  if (
    typeof window !== "undefined" &&
    window.location?.origin &&
    !window.location.origin.includes("localhost") &&
    !window.location.origin.includes("127.0.0.1")
  ) {
    return window.location.origin
  }
  return trimmed || "http://localhost:8000"
}

export function rookieMcpConfig(origin: string, token: string): string {
  return JSON.stringify({
    mcpServers: {
      rookie: {
        url: `${origin}/api/v1/mcp`,
        headers: { Authorization: `Bearer ${token}` },
      },
    },
  }, null, 2)
}
