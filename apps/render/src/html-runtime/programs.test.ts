import test from "node:test";
import assert from "node:assert/strict";
import { auditProgram, compileProgram } from "./programs/audit";

test("scene modules accept frame-driven JavaScript and reject external effects", () => {
  const wrap = (statement:string) => "export function render({root, frame}){" + statement + "}";
  for (const source of [
    "import x from 'other';" + wrap(""), "import 'three';" + wrap(""),
    ...["fetch('x')","Date.now()","Math.random()","setTimeout(fn)","eval('x')","import('x')",
        "new WebSocket('wss://outside.test')","window.open('about:blank')","navigator.sendBeacon('x')",
        "crypto.getRandomValues(bytes)","requestAnimationFrame(fn)","performance.now()","new Function('x')",
        "root.src='//outside.test/x'", "root.src=`https://outside.test/x`"].map(wrap),
  ]) assert.throws(() => auditProgram({kind:"svg",source}));
  const program = compileProgram(auditProgram({kind:"svg",source:
    "import {line} from 'd3';" + wrap("for(let i=0;i<frame;i++) root.setAttribute('d',line()([[i,0],[1,2]]))")}));
  assert.match(program.source,/export/);
  assert.doesNotMatch(program.source,/WebGLRenderer/);
});
