// Finds a graded slab in a photo, straightens it and measures how good the photo is. The app does it on the phone and
// the worker on the server, so there is nothing of Node and nothing of a browser in here.
export { type Detection, findOutline } from './detect.ts';
export { type Filled, fillSpots, type FillProblem } from './fill.ts';
export { findCard } from './find-card.ts';
export { findCut } from './find-cut.ts';
export { lookAround } from './find-edge.ts';
export { findSlab, type FoundSlab, scaleCorners, SMALL_SIDE } from './find-slab.ts';
export {
  type Around,
  type Matrix,
  type Plate,
  project,
  type Raster,
  rectangleToCorners,
} from './geometry.ts';
export { checkLight, evenLight, type Light, type LightCheck, lightOf, readLight } from './light.ts';
export {
  cardWidth,
  measure,
  measureBlur,
  type Measured,
  measureGlare,
  slabWidth,
  SMALL_CARD,
  warningsFor,
} from './measure.ts';
export {
  areUsable,
  cardSizes,
  placeOnStage,
  plateSize,
  type Shape,
  shapeOf,
  type Size,
  SLAB,
  STAGE,
} from './shape.ts';
export { findSpots, type Grid, isBurnt, readGrid, type Spot } from './spots.ts';
export { compose, present, type Staged, straighten } from './stage.ts';
export { warp } from './warp.ts';
