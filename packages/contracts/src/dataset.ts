import type { MovieCatalogItem } from "./catalog.js";
import type { UserRecord } from "./user-record.js";

export interface Dataset {
  readonly user_id: string;
  readonly dataset_version: number;
  readonly rows: readonly { record: UserRecord; movie: MovieCatalogItem | null }[];
}

export interface DatasetReader {
  readDataset(userId: string): Dataset;
}
