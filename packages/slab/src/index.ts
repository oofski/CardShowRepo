// Finds a graded slab in a photo, straightens it and measures how good the photo is. The app does it on the phone and
// the worker on the server, so there is nothing of Node and nothing of a browser in here.
export { type Detection, findOutline } from './detect.ts';
export { areUsable, findSlab, type FoundSlab, scaleCorners, SMALL_SIDE } from './find-slab.ts';
export { type Matrix, project, type Raster, rectangleToCorners } from './geometry.ts';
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
export { placeOnStage, plateSize, type Shape, shapeOf, STAGE } from './shape.ts';
export { warp } from './warp.ts';
