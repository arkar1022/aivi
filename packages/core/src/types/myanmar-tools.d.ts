// `myanmar-tools` (Google's Zawgyi detector/converter) ships no type
// declarations and no `@types/myanmar-tools` package exists (confirmed via
// `npm view @types/myanmar-tools` -> 404). This is the minimal ambient
// declaration for the two classes/methods burmeseNormalize.ts uses, per the
// library's own README and src/zawgyi_detector.ts / src/zawgyi_converter.ts.
//
// Loaded via a triple-slash reference from burmeseNormalize.ts (the one
// file that imports this package), not relied on via tsconfig#include --
// see that file's comment for why a bare sibling .d.ts isn't picked up by
// a consuming package's own compilation otherwise.
declare module "myanmar-tools" {
  export class ZawgyiDetector {
    getZawgyiProbability(input: string): number;
  }

  export class ZawgyiConverter {
    zawgyiToUnicode(input: string): string;
    unicodeToZawgyi(input: string): string;
  }
}
