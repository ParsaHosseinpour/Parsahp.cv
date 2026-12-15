import type { RoundIndex } from '../../shared';
import { AngleStage } from './angle-stage';
import { ApertureStage } from './aperture-stage';
import { BisectStage } from './bisect-stage';
import { ChronoStage } from './chrono-stage';
import { FulcrumStage } from './fulcrum-stage';
import type { StageController } from './types';

export * from './types';
export { drawTouchLoupe } from './loupe';
export type { LoupeOptions } from './loupe';
export { BisectStage } from './bisect-stage';
export { AngleStage } from './angle-stage';
export { FulcrumStage } from './fulcrum-stage';
export { ChronoStage } from './chrono-stage';
export { ApertureStage } from './aperture-stage';

/**
 * Factory creating the high-DPI Canvas 2D metrology instrument controller for a given round.
 */
export function createStageController(roundIdx: RoundIndex): StageController {
  switch (roundIdx) {
    case 0:
      return new BisectStage();
    case 1:
      return new AngleStage();
    case 2:
      return new FulcrumStage();
    case 3:
      return new ChronoStage();
    case 4:
      return new ApertureStage();
  }
}
