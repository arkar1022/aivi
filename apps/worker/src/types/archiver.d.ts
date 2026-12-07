// Minimal ambient typing for `archiver@8.0.0`'s real (ESM, class-based) API
// -- NOT the old factory-function API (`archiver(format, options)`) that
// `@types/archiver@6.x` (npm's published types package) still models;
// archiver's own 8.0.0 rewrite dropped that factory entirely in favor of a
// `ZipArchive`/`TarArchive`/`JsonArchive` class per format (verified by
// reading `node_modules/.pnpm/archiver@8.0.0.../archiver/index.js` and
// `lib/core.js` directly, since the installed package ships no `.d.ts` of
// its own). Only the subset this module's `zip.ts` actually calls is typed
// here -- not an exhaustive re-typing of the package.
declare module "archiver" {
  import { Transform } from "node:stream";

  export interface ZipArchiveOptions {
    comment?: string;
    forceLocalTime?: boolean;
    forceZip64?: boolean;
    namePrependSlash?: boolean;
    store?: boolean;
    zlib?: { level?: number };
  }

  export interface EntryData {
    name: string;
    date?: Date | string;
    mode?: number;
    prefix?: string;
  }

  export class Archiver extends Transform {
    constructor(options?: ZipArchiveOptions);
    append(source: Buffer | NodeJS.ReadableStream | string, data: EntryData): this;
    finalize(): Promise<void>;
  }

  export class ZipArchive extends Archiver {}
}
