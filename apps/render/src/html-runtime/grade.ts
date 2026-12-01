import type { VideoColorGrade } from "@repurposer/video-spec";
import { svg } from "./media";

let nextId = 0;

/** Grade presets arrive expanded to their numeric controls. A zero channel is an intentional override. */
export function gradeLayer(parent: HTMLElement, grade?: VideoColorGrade) {
  const id="grade"+nextId++;
  const container=svg("svg"), defs=svg("defs"), filter=svg("filter");
  Object.assign(container.style,{position:"absolute",width:"0",height:"0",pointerEvents:"none"});
  filter.id=id; filter.setAttribute("color-interpolation-filters","sRGB");
  const balance=svg("feColorMatrix"), motion=svg("feGaussianBlur"), glow=svg("feGaussianBlur"), blend=svg("feBlend");
  balance.setAttribute("type","matrix"); motion.setAttribute("edgeMode","duplicate"); motion.setAttribute("result","image");
  glow.setAttribute("in","image"); glow.setAttribute("result","glow");
  blend.setAttribute("in","image"); blend.setAttribute("in2","glow"); blend.setAttribute("mode","screen");
  filter.append(balance,motion); defs.append(filter); container.append(defs);
  document.body.append(container);
  const vignette=grade?.vignette ? document.createElement("div") : undefined;
  if(vignette) {
    Object.assign(vignette.style,{position:"absolute",inset:"0",zIndex:"2147483647",pointerEvents:"none",
      background:"radial-gradient(ellipse at center,transparent 44%,#000 100%)"}); parent.append(vignette);
  }
  const grain=grade?.grain ? svg("svg") : undefined;
  const noise=svg("feTurbulence");
  if(grain) {
    const grainFilter=svg("filter"), grey=svg("feColorMatrix"), rect=svg("rect");
    grainFilter.id=id+"noise"; noise.setAttribute("type","fractalNoise"); noise.setAttribute("baseFrequency","0.82");
    noise.setAttribute("numOctaves","2"); noise.setAttribute("stitchTiles","stitch");
    grey.setAttribute("type","saturate"); grey.setAttribute("values","0"); grainFilter.append(noise,grey); defs.append(grainFilter);
    rect.setAttribute("width","100%"); rect.setAttribute("height","100%"); rect.setAttribute("filter","url(#"+grainFilter.id+")");
    grain.append(rect); Object.assign(grain.style,{position:"absolute",inset:"0",zIndex:"2147483647",width:"100%",height:"100%",pointerEvents:"none",mixBlendMode:"overlay"});
    parent.append(grain);
  }
  return { draw(frame:number, intensity=grade?.intensity??0, saturation=grade?.saturation??0, blur=0, directional=0,bloom=0) {
    const temperature=(grade?.temperature??0)*intensity,tint=(grade?.tint??0)*intensity;
    const filters:string[]=[];
    if(grade || saturation) {
      filters.push("brightness("+(1+(grade?.exposure??0)*intensity*0.65)+")", "contrast("+(1+(grade?.contrast??0)*intensity*0.75)+")",
        "saturate("+Math.max(0,1+saturation*intensity)+")");
    }
    if(temperature || tint || directional || bloom) {
      balance.setAttribute("values",[1+temperature*.22-tint*.08,0,0,0,0,0,1+tint*.16,0,0,0,0,0,1-temperature*.22-tint*.08,0,0,0,0,0,1,0].join(" "));
      motion.setAttribute("stdDeviation",directional+" 0");
      if(bloom) {
        glow.setAttribute("stdDeviation",String(6+10*bloom));
        if(!glow.parentNode) filter.append(glow,blend);
      } else { glow.remove(); blend.remove(); }
      filters.push("url(#"+id+")");
    }
    if(blur) filters.push("blur("+blur+"px)");
    parent.style.filter=filters.join(" ");
    if(vignette) vignette.style.opacity=String(grade!.vignette*intensity*.82);
    if(grain) { noise.setAttribute("seed",String((frame*17+13)%97+1)); grain.style.opacity=String(grade!.grain*intensity*.42); }
  },dispose(){container.remove(); grain?.remove(); vignette?.remove();}};
}
