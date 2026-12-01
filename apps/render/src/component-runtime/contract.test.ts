import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import test from "node:test";
import { COMPONENT_DEPENDENCIES, type ComponentSourceBundle } from "./contract";
import { programDigest, validateComponent } from "./policy";

function projectSource(scene: string): ComponentSourceBundle {
  const files = [
    { path: "src/Root.tsx", content: 'import {Composition,registerRoot} from "remotion"; import Scene from "./Scene"; registerRoot(() => <Composition id="Scene" component={Scene}/>);' },
    { path: "src/Scene.tsx", content: scene },
  ].map(file => ({ ...file, digest: createHash("sha256").update(file.content).digest("hex") }));
  const source: ComponentSourceBundle = {
    producer: "remotion-project", program_digest: "", dependencies: COMPONENT_DEPENDENCIES,
    output: { width: 64, height: 64, fps: 30, duration_frames: 15, background: "transparent" },
    props_json: '{"scale":1.0}',
    project: {
      schema_version: 1, entry: files[0].path, composition_id: "Scene",
      dependencies: COMPONENT_DEPENDENCIES, files, resources: [], props: { scale: 1 },
      props_schema: { type: "object", additionalProperties: false, properties: { scale: { type: "number" } } },
    },
  };
  source.program_digest = programDigest(source);
  return source;
}

test("validates complete projects with their exact Python numeric identity", () => {
  const source = projectSource("export default () => null");
  assert.deepEqual(validateComponent(source), source);
  assert.throws(() => validateComponent({ ...source, props_json: undefined }), /digest/);
  assert.throws(() => validateComponent({ ...source, project: undefined }));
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
        ...projectSource(code), program_digest:"a".repeat(64), resources:[],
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
