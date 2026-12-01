import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

async function executablePath(file: string) {
  if (path.isAbsolute(file)) return file;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    const candidate = path.resolve(dir, file);
    try { await fs.access(candidate, constants.X_OK); return candidate; }
    catch (error) {
      if (!["ENOENT", "EACCES", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code!)) throw error;
    }
  }
  throw new Error("Missing media executable: " + file);
}

const pinnedDigests = new Map<string, { stamp: string; digest: Promise<string> }>();
export async function binaryDigest(binary: string) {
  const file = await executablePath(binary);
  const st = await fs.stat(file, { bigint: true });
  const stamp = [st.dev, st.ino, st.ctimeNs, st.size].join("/");
  const cached = pinnedDigests.get(file);
  if (cached?.stamp === stamp) return cached.digest;
  const digest = (async () => {
    const hash = createHash("sha256");
    for await (const block of createReadStream(file)) hash.update(block);
    return hash.digest("hex");
  })();
  pinnedDigests.set(file, { stamp, digest });
  try { return await digest; }
  catch (error) { if (pinnedDigests.get(file)?.digest === digest) pinnedDigests.delete(file); throw error; }
}
