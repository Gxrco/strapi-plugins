import type { Core } from '@strapi/strapi';

import { VERSION_UID } from './snapshot';

export interface DeletedEntry {
  /** The last version of the entry, which is the one to restore. */
  id: number;
  contentType: string;
  contentTypeName: string;
  relatedDocumentId: string;
  locale: string | null;
  label: string | null;
  createdAt: string;
  userId: number | null;
}

/** More than anybody reads, and few enough to check permissions one by one. */
const LIMIT = 100;
const LOOKUP_BATCH = 500;

/**
 * Entries that have a history but are gone.
 *
 * Worked out from what exists rather than from who pressed delete, so an entry
 * removed by a script, or before deletions were recorded, is found as well.
 */
const deleted = ({ strapi }: { strapi: Core.Strapi }) => ({
  async list(): Promise<DeletedEntry[]> {
    const { tableName } = strapi.db.metadata.get(VERSION_UID) as { tableName: string };
    const latest: any[] = await strapi.db
      .connection(tableName)
      .select('content_type as uid', 'related_document_id as documentId', 'locale')
      .max('id as id')
      .groupBy('content_type', 'related_document_id', 'locale');

    const gone: number[] = [];
    for (const uid of new Set(latest.map((row) => row.uid))) {
      // A type that left the project has nowhere to be restored to.
      if (!strapi.contentTypes[uid as never]) continue;
      const rows = latest.filter((row) => row.uid === uid);
      const alive = new Set<string>();
      for (let i = 0; i < rows.length; i += LOOKUP_BATCH) {
        const ids = rows.slice(i, i + LOOKUP_BATCH).map((row) => row.documentId);
        const found = await strapi.db
          .query(uid as string)
          .findMany({ where: { documentId: { $in: ids } } });
        for (const { documentId, locale } of found) alive.add(`${documentId}:${locale ?? ''}`);
      }
      gone.push(
        ...rows
          .filter((row) => !alive.has(`${row.documentId}:${row.locale ?? ''}`))
          .map((row) => Number(row.id))
      );
    }

    const newest = gone.sort((a, b) => b - a).slice(0, LIMIT);
    if (newest.length === 0) return [];
    const versions = await strapi.db.query(VERSION_UID).findMany({
      select: ['id', 'contentType', 'relatedDocumentId', 'locale', 'label', 'createdAt', 'userId'],
      where: { id: { $in: newest } },
      orderBy: { id: 'desc' },
    });
    return versions.map((version: any) => ({
      ...version,
      contentTypeName:
        strapi.contentTypes[version.contentType as never]?.info?.displayName ?? version.contentType,
    }));
  },
});

export default deleted;
