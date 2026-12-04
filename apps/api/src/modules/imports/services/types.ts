import type { BoardExportArchive, ServiceImportManifest } from "@kanera/shared/dto";

export interface ServiceAnalysis {
  archive: BoardExportArchive;
  manifest: ServiceImportManifest;
  /** What was read, for the import row and the wizard header, e.g. "contoso / Fabrikam". */
  sourceName: string;
}
