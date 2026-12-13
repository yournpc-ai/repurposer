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

test("Motion named imports and ctx.libs.motion can seek in either direction", async () => {
  const { smokeTestProgram } = await import("./programs/audit");
  const program = auditProgram({kind:"canvas2d", source:`
    import { transform, spring, easeOut } from "motion";
    const curve = transform([0, 3], [0, 90], {ease:easeOut});
    const bounce = spring({keyframes:[0,1], stiffness:140, damping:18});
    export function render({libs,localTime:t,ctx2d}) {
      const x = curve(t);
      const y = bounce.next(t*1000).value;
      if (!Number.isFinite(x+y) || x !== libs.motion.transform([0,3],[0,90],{ease:libs.motion.easeOut})(t))
        throw Error("Motion sampling mismatch");
      bounce.next(3000);
      if (y !== bounce.next(t*1000).value) throw Error("Non-repeatable spring");
      ctx2d.fillRect(x,y,2,2);
    }`});
  await smokeTestProgram(program);
  assert.match(compileProgram(program).source, /export/);
  for (const api of ["animate", "frame", "scroll", "delay"]) {
    assert.throws(() => auditProgram({kind:"html",source:
      "import {"+api+"} from 'motion';export function render(){}"}), /frame-driven Motion/);
  }
});

test("the renderer's internal math library is not an authoring API", async () => {
  const { smokeTestProgram } = await import("./programs/audit");
  assert.throws(() => auditProgram({kind:"svg", source:
    "import { speedGraph } from '@rookie/motion-math'; export function render(){}"}), /Unavailable program import/);
  await smokeTestProgram(auditProgram({kind:"canvas2d", source:
    "export function render({libs}){if ('motionMath' in libs || !libs.motion) throw Error('Wrong animation API')}"}));
});
