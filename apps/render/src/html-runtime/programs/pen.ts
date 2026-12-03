import { speedGraph } from "@rookie/motion-math";
import { svg } from "../media";
import type { triangleLayer } from "../particles";

type Surface = SVGSVGElement | HTMLCanvasElement | HTMLDivElement;
type MeshLayer = ReturnType<typeof triangleLayer>;
export type Paint = (pen: ReturnType<typeof makePen>, frame: number, width: number, height: number, ease: typeof speedGraph, bound: typeof coordinate) => void;

function coordinate(value:number) {
  if (!Number.isFinite(value) || Math.abs(value) > 100000) throw new RangeError("Drawing coordinate exceeds the surface budget");
  return value;
}

function makePen(surface: Surface, mesh?: MeshLayer) {
  const ctx = surface instanceof HTMLCanvasElement ? surface.getContext("2d") : null;
  if (surface instanceof HTMLCanvasElement && !ctx) throw new Error("Canvas unavailable");
  function node(tag: "rect" | "circle" | "line" | "text", attrs: Record<string,string | number>) {
    const el = svg(tag);
    el.style.pointerEvents = "visiblePainted";
    for (const [key,val] of Object.entries(attrs)) el.setAttribute(key,String(val));
    surface.append(el);
    return el;
  }
  function box(x:number,y:number,w:number,h:number,color:string) {
    const el = document.createElement("div");
    Object.assign(el.style,{pointerEvents:"auto",position:"absolute",left:x+"px",top:y+"px",width:w+"px",height:h+"px",backgroundColor:color});
    surface.append(el);
    return el;
  }
  return {
    rect(x:number,y:number,w:number,h:number,c:string) {
      if (ctx) { ctx.fillStyle=c; ctx.fillRect(x,y,w,h); }
      else if (surface instanceof SVGSVGElement) node("rect",{x,y,width:w,height:h,fill:c});
      else box(x,y,w,h,c);
    },
    circle(x:number,y:number,r:number,c:string) {
      if (ctx) { ctx.fillStyle=c; ctx.beginPath(); ctx.arc(x,y,r,0,2*Math.PI); ctx.fill(); }
      else if (surface instanceof SVGSVGElement) node("circle",{cx:x,cy:y,r,fill:c});
      else box(x-r,y-r,r*2,r*2,c).style.borderRadius="50%";
    },
    line(x1:number,y1:number,x2:number,y2:number,w:number,c:string) {
      if (ctx) { ctx.strokeStyle=c; ctx.lineWidth=w; ctx.beginPath(); ctx.moveTo(x1,y1); ctx.lineTo(x2,y2); ctx.stroke(); }
      else node("line",{x1,y1,x2,y2,stroke:c,"stroke-width":w});
    },
    text(x:number,y:number,size:number,label:string,c:string) {
      if (ctx) { ctx.fillStyle=c; ctx.font=size+"px sans-serif"; ctx.fillText(label,x,y); }
      else if (surface instanceof SVGSVGElement) node("text",{x,y,fill:c,"font-size":size}).textContent=label;
      else {
        const el = document.createElement("span");
        Object.assign(el.style,{pointerEvents:"auto",position:"absolute",left:x+"px",top:y+"px",fontSize:size+"px",color:c});
        el.textContent=label; surface.append(el);
      }
    },
    triangle(x1:number,y1:number,x2:number,y2:number,x3:number,y3:number,color:string) {
      if (!mesh) throw new Error("Missing WebGL surface");
      mesh.triangle(x1,y1,x2,y2,x3,y3,color);
    },
  };
}

export function authoredDraw(surface: Surface, width:number, height:number, paint:Paint, mesh?:MeshLayer) {
  const pen = makePen(surface,mesh);
  return (frame:number) => {
    if (mesh) mesh.begin();
    else if (surface instanceof HTMLCanvasElement) surface.getContext("2d")!.clearRect(0,0,width,height);
    else surface.replaceChildren();
    paint(pen,frame,width,height,speedGraph,coordinate);
    mesh?.commit();
  };
}
