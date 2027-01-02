// SPDX-License-Identifier: MPL-2.0

/**
 * Cinema cameras with their recording areas, and lens series with their focal lengths (decision
 * 0158). Every number is copied from the manufacturer's own document at `source`. A camera whose
 * manufacturer publishes no size in millimetres for what it records is left out, never filled in
 * from memory or from a shop: the person types it by hand instead. To add one, open the document,
 * copy its numbers as printed and put its address here.
 */
export interface CameraMode {
  /** As the manufacturer names it; unique within the camera. */
  name: string;
  /** The recorded area of the sensor in millimetres, before any desqueeze. */
  width: number;
  height: number;
}
export interface CatalogueCamera {
  /** Stable: packages and photos keep it. Never reuse or rename one. */
  id: string;
  maker: string;
  name: string;
  /** The full recording area first. */
  modes: readonly CameraMode[];
  source: string;
}
export interface LensSeries {
  id: string;
  maker: string;
  name: string;
  /** Focal lengths in millimetres, ascending. */
  focals: readonly number[];
  source: string;
}

const modes = (...list: [name: string, width: number, height: number][]): CameraMode[] =>
  list.map(([name, width, height]) => ({ name, width, height }));

const ARRI = 'https://www.arri.com/resource/blob';
const ARRI_MODELS = `${ARRI}/306128/405250fe8b0d89aea12c02edbc106a9d/1-0-0-camera-product-comparison-arri-camera-models-part-i-data.pdf`;
const ARRI_LENSES = `${ARRI}/73154/e6c443e63702df830a8d04ba3758bb13/3-2-0-arri-prime-lenses-spherical-data.pdf`;
const BLACKMAGIC = 'https://www.blackmagicdesign.com/products';
const SIGMA = 'https://www.sigma-global.com/en/cine-lenses/';

/** The two KOMODO models have the same sensor areas; each guide prints its own table. */
const KOMODO_MODES = modes(
  ['6K 17:9', 27.03, 14.26],
  ['6K 2:1', 27.03, 13.52],
  ['6K 2.4:1', 27.03, 11.4],
  ['6K 16:9', 25.34, 14.26],
  ['6K 1:1', 14.26, 14.26],
  ['6K 4:3 2x', 19.01, 14.26],
  ['6K 6:5 2x', 17.11, 14.26],
  ['6K 3:2 1.8x', 21.38, 14.26],
  ['5K 17:9', 22.53, 11.88],
  ['4K 17:9', 18.02, 9.5],
  ['4K 16:9', 16.9, 9.5],
  ['2K 17:9', 9.01, 4.75],
);

export const CAMERAS: readonly CatalogueCamera[] = [
  {
    id: 'arri-alexa-35',
    maker: 'ARRI',
    name: 'ALEXA 35',
    modes: modes(
      ['4.6K 3:2 Open Gate', 27.99, 19.22],
      ['4.6K 16:9', 27.99, 15.75],
      ['4K 16:9', 24.88, 14],
      ['4K 2:1', 24.88, 12.44],
      ['3.8K 16:9', 23.33, 13.12],
      ['3.3K 6:5', 20.22, 16.95],
      ['3K 1:1', 18.66, 18.66],
      ['2.7K 8:9', 16.66, 18.75],
      ['2K 16:9 S16', 12.44, 7],
    ),
    source: `${ARRI}/296424/88454a5a3dee9fe1d3fd68e75aa3411e/alexa-35-recording-format-poster-data.pdf`,
  },
  {
    id: 'arri-alexa-35-xtreme',
    maker: 'ARRI',
    name: 'ALEXA 35 Xtreme',
    modes: modes(
      ['4.6K 3:2 Open Gate', 27.99, 19.22],
      ['4.6K 16:9', 27.99, 15.75],
      ['4K 16:9', 24.88, 14],
      ['3.8K 16:9', 23.33, 13.12],
      ['3.8K 2.39:1', 23.33, 9.77],
      ['3.3K 6:5', 20.22, 16.95],
      ['2K 16:9 S16', 12.44, 7],
      ['HD 16:9 S16', 11.66, 6.56],
    ),
    source: `${ARRI}/400322/3ccb33a431efbe7eb9223444c0468cac/recording-formats-poster-data.pdf`,
  },
  {
    id: 'arri-alexa-mini-lf',
    maker: 'ARRI',
    name: 'ALEXA Mini LF',
    modes: modes(
      ['4.5K LF 3:2 Open Gate', 36.7, 25.54],
      ['4.5K LF 2.39:1', 36.7, 15.31],
      ['4.3K LF 16:9', 35.64, 20.05],
      ['3.8K LF 16:9', 31.68, 17.82],
      ['2.8K LF 1:1', 23.76, 23.76],
      ['3.4K S35 3:2', 28.25, 18.17],
      ['3.2K S35 16:9', 26.4, 14.85],
      ['2.8K S35 4:3', 23.76, 17.82],
      ['2.8K S35 16:9', 23.76, 13.37],
    ),
    source: `${ARRI}/306446/d7bf94ecd6bc57c4b430b360b7cdc7e6/alexa-mini-lf-recording-formats-sheet-din-a4-size-pdf-data.pdf`,
  },
  {
    id: 'arri-alexa-lf',
    maker: 'ARRI',
    name: 'ALEXA LF',
    modes: modes(['LF Open Gate', 36.7, 25.54]),
    source: ARRI_MODELS,
  },
  {
    id: 'arri-alexa-xt',
    maker: 'ARRI',
    name: 'ALEXA XT',
    modes: modes(
      ['Open Gate', 28.17, 18.13],
      ['4:3 Full', 23.76, 17.82],
      ['4:3 Cropped', 21.27, 17.82],
      ['16:9 ProRes 3.2K', 26.1, 14.67],
      ['16:9', 23.76, 13.37],
    ),
    source: `${ARRI}/178012/d6a32bdbaee788486bce45ec1de9e4f1/alexa-classic-and-xt-recording-areas-surround-views-framelines-sup-11-data.pdf`,
  },
  {
    id: 'arri-amira',
    maker: 'ARRI',
    name: 'AMIRA',
    modes: modes(['3.2K 16:9', 26.4, 14.85]),
    source: ARRI_MODELS,
  },
  {
    id: 'red-v-raptor-8k-vv',
    maker: 'RED',
    name: 'V-RAPTOR 8K VV',
    modes: modes(
      ['8K 17:9', 40.96, 21.6],
      ['8K 2:1', 40.96, 20.48],
      ['8K 2.4:1', 40.96, 17.28],
      ['8K 16:9', 38.4, 21.6],
      ['8K 1:1', 21.6, 21.6],
      ['8K 4:3 2x', 28.8, 21.6],
      ['8K 6:5 2x', 25.92, 21.6],
      ['8K 3:2 1.8x', 32.4, 21.6],
      ['7K 4:3 2x', 25.2, 18.9],
      ['7K 6:5 2x', 22.68, 18.9],
      ['7K 1:1 2x', 18.9, 18.9],
      ['7K 3:2 1.8x', 28.35, 18.9],
      ['6K 17:9', 30.72, 16.2],
      ['6K 2:1', 30.72, 15.36],
      ['6K 2.4:1', 30.72, 12.87],
      ['6K 16:9', 28.8, 16.2],
      ['6K 1:1', 16.2, 16.2],
      ['3K 17:9', 15.36, 8.1],
      ['3K 2:1', 15.36, 7.68],
      ['3K 2.4:1', 15.36, 6.48],
      ['3K 16:9', 14.4, 8.1],
      ['3K 1:1', 8.1, 8.1],
    ),
    source:
      'https://docs.red.com/955-0198/955-0198_V2.1%20Rev-A%20RED%20PS%2C%20V-RAPTOR%208K%20VV%206K%20S35%20%28Dual%20Format%29%20Operation%20Guide.pdf',
  },
  {
    id: 'red-v-raptor-xe',
    maker: 'RED',
    name: 'V-RAPTOR XE',
    modes: modes(['8K 17:9', 40.96, 21.6]),
    source:
      'https://docs.red.com/955-0233/955-0233_V2.1%20Rev-A%20RED%20PS,%20V-RAPTOR%20XE%20Operation%20Guide%20HTML/Content/B_TechSpecs/Specs_V-RAPTOR%20XE.htm',
  },
  {
    id: 'red-komodo-x',
    maker: 'RED',
    name: 'KOMODO-X',
    modes: [...KOMODO_MODES, ...modes(['5K 16:9', 21.12, 11.88])],
    source:
      'https://docs.red.com/955-0218/955-0218_V1.0_ES%20Rev-B%20RED%20PS,%20KOMODO-X%20Operation%20Guide%20Spanish.pdf',
  },
  {
    id: 'red-komodo',
    maker: 'RED',
    name: 'KOMODO',
    modes: KOMODO_MODES,
    source:
      'https://docs.red.com/955-0190/955-0190_V1.7_FR%20Rev-C%20RED%20PS%2C%20KOMODO%20Operation%20Guide%20French.pdf',
  },
  // Blackmagic prints the size of the whole sensor only, not of its crops.
  {
    id: 'blackmagic-ursa-cine-17k-65',
    maker: 'Blackmagic Design',
    name: 'URSA Cine 17K 65',
    modes: modes(['Full sensor', 50.81, 23.32]),
    source: `${BLACKMAGIC}/blackmagicursacine/techspecs`,
  },
  {
    id: 'blackmagic-ursa-cine-12k-lf',
    maker: 'Blackmagic Design',
    name: 'URSA Cine 12K LF',
    modes: modes(['Full sensor', 35.64, 23.32]),
    source: `${BLACKMAGIC}/blackmagicursacine/techspecs`,
  },
  {
    id: 'blackmagic-ursa-mini-pro-12k',
    maker: 'Blackmagic Design',
    name: 'URSA Mini Pro 12K',
    modes: modes(['Full sensor', 27.03, 14.25]),
    source: `${BLACKMAGIC}/blackmagicursaminipro/techspecs`,
  },
  {
    id: 'blackmagic-ursa-mini-pro-4-6k-g2',
    maker: 'Blackmagic Design',
    name: 'URSA Mini Pro 4.6K G2',
    modes: modes(['Full sensor', 25.34, 14.25]),
    source: `${BLACKMAGIC}/blackmagicursaminipro/techspecs`,
  },
  {
    id: 'blackmagic-pyxis-12k',
    maker: 'Blackmagic Design',
    name: 'PYXIS 12K',
    modes: modes(['Full sensor', 35.64, 23.32]),
    source: `${BLACKMAGIC}/blackmagicpyxis/techspecs`,
  },
  {
    id: 'blackmagic-pyxis-6k',
    maker: 'Blackmagic Design',
    name: 'PYXIS 6K',
    modes: modes(['Full sensor', 36, 24]),
    source: `${BLACKMAGIC}/blackmagicpyxis/techspecs`,
  },
  {
    id: 'blackmagic-cinema-camera-6k',
    maker: 'Blackmagic Design',
    name: 'Cinema Camera 6K',
    modes: modes(['Full sensor', 36, 24]),
    source: `${BLACKMAGIC}/blackmagiccinemacamera/techspecs`,
  },
  {
    id: 'blackmagic-pocket-cinema-camera-6k',
    maker: 'Blackmagic Design',
    name: 'Pocket Cinema Camera 6K G2 and 6K Pro',
    modes: modes(['Full sensor', 23.1, 12.99]),
    source: `${BLACKMAGIC}/blackmagicpocketcinemacamera/techspecs`,
  },
  {
    id: 'blackmagic-pocket-cinema-camera-4k',
    maker: 'Blackmagic Design',
    name: 'Pocket Cinema Camera 4K',
    modes: modes(['Full sensor', 18.96, 10]),
    source: `${BLACKMAGIC}/blackmagicpocketcinemacamera/techspecs`,
  },
];

export const LENS_SERIES: readonly LensSeries[] = [
  {
    id: 'arri-signature-prime',
    maker: 'ARRI',
    name: 'Signature Prime',
    focals: [12, 15, 18, 21, 25, 29, 35, 40, 47, 58, 75, 95, 125, 150, 200, 280],
    source: ARRI_LENSES,
  },
  {
    id: 'arri-zeiss-master-prime',
    maker: 'ARRI/ZEISS',
    name: 'Master Prime',
    focals: [12, 14, 16, 18, 21, 25, 27, 32, 35, 40, 50, 65, 75, 100, 135, 150],
    source: ARRI_LENSES,
  },
  {
    id: 'arri-zeiss-ultra-prime',
    maker: 'ARRI/ZEISS',
    name: 'Ultra Prime',
    focals: [8, 12, 14, 16, 20, 24, 28, 32, 40, 50, 65, 85, 100, 135, 180],
    source: ARRI_LENSES,
  },
  {
    id: 'arri-zeiss-ultra-16',
    maker: 'ARRI/ZEISS',
    name: 'Ultra 16',
    focals: [6, 8, 9.5, 12, 14, 18, 25, 35, 50],
    source: ARRI_LENSES,
  },
  {
    id: 'sigma-ff-high-speed-prime',
    maker: 'Sigma',
    name: 'FF High Speed Prime',
    focals: [14, 20, 24, 28, 35, 40, 50, 65, 85, 105, 135],
    source: SIGMA,
  },
  {
    id: 'sigma-ff-classic-prime',
    maker: 'Sigma',
    name: 'FF Classic Prime',
    focals: [14, 20, 24, 28, 35, 40, 50, 65, 85, 105, 135],
    source: SIGMA,
  },
  {
    id: 'sigma-aizu-prime',
    maker: 'Sigma',
    name: 'Aizu Prime',
    focals: [21, 25, 27, 32, 35, 40, 50, 65, 75, 100, 125],
    source: SIGMA,
  },
];
