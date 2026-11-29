import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import test from "node:test";
import { COMPONENT_DEPENDENCIES, type ComponentSourceBundle } from "./contract";
import { programDigest, validateComponent } from "./policy";

test("validates historical code and its exact Python numeric identity", () => {
  const source: ComponentSourceBundle = { producer:"remotion-project", program_digest:"", dependencies:COMPONENT_DEPENDENCIES,
    code:"export default () => null", parameters:{scale:1}, props_json:'{"scale":1.0}',
    output:{width:64,height:64,fps:30,duration_frames:15,background:"transparent"} };
  source.program_digest = programDigest(source);
  assert.deepEqual(validateComponent(source),source);
  assert.throws(() => validateComponent({...source,props_json:undefined}), /digest/);
  assert.throws(() => validateComponent({...source,code:"export default () => fetch('x')"}), /not available/);
  assert.throws(() => validateComponent({...source,code:"export default () => <"}), /syntax error/);
});

test("/component-validate returns repairable TSX diagnostics without a browser", async t => {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = (socket.address() as {port:number}).port;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const server = spawn(process.execPath, ["--import","tsx","src/server.ts"], {
    env:{...process.env, RENDER_PORT:String(port), COMPONENT_BAKE_ENABLED:"false", COMPONENT_BROWSER_EXECUTABLE:"/absent"},
    stdio:["ignore","pipe","inherit"],
  });
  try {
    await Promise.race([once(server.stdout,"data"), once(server,"exit").then(() => {throw new Error("server exited");})]);
    const url = `http://127.0.0.1:${port}/component-validate`;
    for (const [code, expected] of [["export default p => <div>{p.title}</div>",200],
      ["export default ()=>fetch('x')",422],["export default () => <",422]] as const) {
      const start = performance.now();
      const response = await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({
        producer:"remotion-project",program_digest:"a".repeat(64),dependencies:COMPONENT_DEPENDENCIES,code,
        resources:[],output:{width:64,height:64,fps:30,duration_frames:15,background:"transparent"},
      })});
      const payload = await response.json();
      assert.equal(response.status,expected);
      if (expected === 200) {
        assert.deepEqual(payload,{ok:true,program_digest:"a".repeat(64),dependencies:COMPONENT_DEPENDENCIES});
        t.diagnostic(`component validation HTTP round trip ${Math.round(performance.now()-start)} ms`);
      } else assert.equal(payload.source_repairable,true);
    }
  } finally { server.kill(); await once(server,"exit"); }
});
