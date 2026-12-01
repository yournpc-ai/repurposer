import { sceneDigestInputSchema, type SceneDigestInput } from "./schema";

// ECMAScript JSON scalar encoding, UTF-16 ordinal object keys. Serialize keys
// directly so that numeric-looking keys do not get reordered by JSON.stringify.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return "{" + Object.keys(obj).sort().map(k => JSON.stringify(k) + ":" + canonical(obj[k])).join(",") + "}";
  }
  return JSON.stringify(value);
}

export async function computeSceneDigest(input: SceneDigestInput): Promise<string> {
  const data = sceneDigestInputSchema.parse(input);
  delete data.scene.editorial_note;
  data.assets.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const bytes = new TextEncoder().encode(canonical(data));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
}
