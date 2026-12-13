// Expose Motion's seekable primitives. Wall-clock animation, DOM effects and
// frame schedulers would keep advancing after render(ctx) has returned.
export {
  transform, interpolate, mix, mixColor, mixComplex, progress, clamp, wrap,
  spring, keyframes, stagger, steps, cubicBezier, easeIn, easeOut, easeInOut,
  circIn, circOut, circInOut, backIn, backOut, backInOut, anticipate,
} from "motion";
