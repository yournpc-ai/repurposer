// Public contract surface of the video-spec family. This package never
// imports React/Remotion — renderer adapters consume it from the outside.
export {
  tokenizeLine,
  transitionKinds,
  motionBlockIds,
  stylePresetIds,
  backdropStyles,
  cardTreatments,
  headlineTreatments,
  textBackgroundModes,
  textTransforms,
  blendModes,
  maskShapes,
  colorGradePresetIds,
  colorGradeSchema,
  visualMaskSchema,
  videoStyleSchema,
  videoSpecSchema,
  resolveAudioBus,
  sourceTimeCurveSchema,
} from "./schema";
export type {
  SourceTimeCurve,
  AudioBus,
  VideoStyle,
  VideoColorGrade,
  VideoVisualMask,
  VideoSpec,
  VideoClip,
  InteractiveBlockProps,
  VideoAnimation,
  VideoKeyframe,
  VideoTextObject,
  VideoTextPart,
  VideoMotionBlockObject,
} from "./schema";
export { ticksToFrames, secondsToTicks, ticksToSeconds, evaluateSourceTicksAtFrame, SOURCE_TICKS_PER_SECOND } from "./timing";
export type { SourceTimeMapping } from "./timing";
export { evaluateKeyframes, evaluateProperty } from "./animation";
export type { AnimValue } from "./animation";
export { deriveTextParts, deriveTextPartFamilies, SEGMENTATION_VERSION, LAYOUT_VERSION } from "./text";
export type { TextPart, TextPartKind, TextRange } from "./text";
