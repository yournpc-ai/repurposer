import assert from "node:assert/strict";
import test from "node:test";
import { auditProgram } from "./programs/audit";

test("authored modules accept only bounded numerical expressions and surface operations", () => {
  const wrap = (statement:string) => "export function draw(pen,frame,width,height){" + statement + "}";
  for (const source of [
    "import {speedGraph} from 'other';" + wrap("pen.circle(0,0,1,'#123456')"),
    wrap("while(frame){}"), wrap("pen.rect(0,0,width,height,frame)"),
    wrap("pen.circle(0,0,Date.now(),'#123456')"), wrap("pen.clear()"),
    wrap("const x = 1;".repeat(129)), wrap("pen.text(0,0,10,'ok','#123456'); return frame"),
  ]) assert.throws(() => auditProgram({kind:"svg",source}));
  assert.throws(() => auditProgram({kind:"html",source:wrap("pen.line(0,0,1,1,2,'#123456')")}));
  assert.throws(() => auditProgram({kind:"webgl",source:wrap("pen.circle(0,0,2,'#123456')")}));
  const label = auditProgram({kind:"html",source:wrap("pen.text(0,0,10,'</script>','#abcdef')")});
  assert.ok(!label.code.includes("<"));
});
