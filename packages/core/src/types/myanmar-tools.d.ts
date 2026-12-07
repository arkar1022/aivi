// `myanmar-tools` (Google's Zawgyi detector/converter) ships no type
// declarations and no `@types/myanmar-tools` package exists (confirmed via
// `npm view @types/myanmar-tools` -> 404). This is the minimal ambient
// declaration for the two classes/methods burmeseNormalize.ts uses, per the
// library's own README and src/zawgyi_detector.ts / src/zawgyi_converter.ts.
declare module "myanmar-tools" {
  export class ZawgyiDetector {
    getZawgyiProbability(input: string): number;
  }

  export class ZawgyiConverter {
    zawgyiToUnicode(input: string): string;
    unicodeToZawgyi(input: string): string;
  }
}
