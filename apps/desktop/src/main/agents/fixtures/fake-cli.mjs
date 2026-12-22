// Stand-in CLI for runner tests. Modes:
//   stream  -> prints an agy-like stream and exits 0
//   hang    -> spawns a grandchild, prints both pids, then never exits
import { spawn } from "node:child_process"

const mode = process.argv[2]
if (mode === "stream") {
  console.log(JSON.stringify({ event: "init", conversation_id: "fake" }))
  console.log(JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "ok", structured_output: { ok: true } } }))
} else if (mode === "hang") {
  const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" })
  console.log(JSON.stringify({ pids: [process.pid, grandchild.pid] }))
  setInterval(() => {}, 1000)
} else if (mode === "env") {
  console.log(JSON.stringify({ event: "result", result: { status: "SUCCESS", structured_output: process.env } }))
}
