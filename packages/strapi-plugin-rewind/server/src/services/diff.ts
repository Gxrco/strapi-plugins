import type { Core } from '@strapi/strapi';

import { hashable, isUnversioned, LABEL_KEY, MEDIA_UID, withoutNestedLabels } from './serializer';
import type { RelationRef } from './serializer';
import { VERSION_UID } from './snapshot';
import {
  collapseEqualSpans,
  diffWords,
  extractText,
  normaliseText,
  type DiffSpan,
} from '../utils/textDiff';
import { createFieldLabels } from '../utils/fieldLabels';
import { pairItems } from '../utils/pairItems';

export type ChangeKind = 'added' | 'removed' | 'changed';

/** One section of a dynamic zone, or one entry of a repeatable component. */
export interface ItemChange {
  kind: ChangeKind | 'moved';
  component: string;
  /** What the component is called in the admin panel. */
  name: string;
  /** The first text in it, which is how an editor tells two of them apart. */
  title: string | null;
  /** It changed and also swapped places with others. */
  moved: boolean;
  changes: FieldChange[];
}

export interface FieldChange {
  field: string;
  /** What the Content Manager calls the field, when somebody renamed it. */
  label?: string;
  /** The attribute's type in the live model, or 'unknown' if it is gone. */
  type: string;
  /**
   * A custom field's uid, when the attribute is one. Custom fields all report
   * their storage type - usually `json` - so this is the only thing specific
   * enough for the owning package to key a diff renderer on.
   */
  customField?: string;
  kind: ChangeKind;
  /** Scalars only - the values themselves, for a plain before/after. */
  before?: unknown;
  after?: unknown;
  /** Prose fields - a word-level diff of the readable text. */
  spans?: DiffSpan[];
  /** Relations and media - what was linked and unlinked. */
  linked?: RelationRef[];
  unlinked?: RelationRef[];
  /** Components and dynamic zones - what happened to each entry in them. */
  items?: ItemChange[];
}

export interface VersionDiff {
  from: { id: number; label: string | null; createdAt: string; origin: string } | null;
  to: { id: number; label: string | null; createdAt: string; origin: string };
  changes: FieldChange[];
  /** True when the two versions hold identical content. */
  identical: boolean;
}

const SCALAR_TYPES = new Set([
  'string',
  'text',
  'integer',
  'biginteger',
  'float',
  'decimal',
  'boolean',
  'date',
  'datetime',
  'time',
  'enumeration',
  'uid',
  'email',
]);

/** Fields whose value is prose worth diffing word by word rather than showing whole. */
const isProse = (type: string, value: unknown): boolean =>
  type === 'text' ||
  type === 'richtext' ||
  type === 'blocks' ||
  type === 'json' ||
  type === 'customField' ||
  (type === 'string' && typeof value === 'string' && value.length > 80);

const refKey = (ref: RelationRef): string => `${ref.targetUid}:${ref.documentId ?? ref.id}`;

const diff = ({ strapi }: { strapi: Core.Strapi }) => {
  const summarise = (version: any) =>
    version && {
      id: version.id,
      label: version.label ?? null,
      createdAt: version.createdAt,
      origin: version.origin,
    };

  const load = async (id: number) => {
    const version = await strapi.db.query(VERSION_UID).findOne({ where: { id } });
    if (!version) throw new Error(`No version with id ${id}`);
    return version;
  };

  /** The version immediately before this one, for the same document and locale. */
  const previousTo = async (version: any) => {
    const [earlier] = await strapi.db.query(VERSION_UID).findMany({
      where: {
        contentType: version.contentType,
        relatedDocumentId: version.relatedDocumentId,
        locale: version.locale,
        id: { $lt: version.id },
      },
      orderBy: { id: 'desc' },
      limit: 1,
    });
    return earlier ?? null;
  };

  const labelsFor = createFieldLabels(strapi);

  /** A component as it is now or, once it is gone, as it was in the version. */
  const componentModel = (uid: string, schemas: any[]): Record<string, any> =>
    (strapi.components as any)[uid]?.attributes ??
    schemas.map((schema) => schema?.components?.[uid]).find(Boolean) ??
    {};

  const linksOf = (value: unknown, attribute: any): RelationRef[] =>
    (Array.isArray(value) ? value : [value]).filter(Boolean).map((entry: any) => ({
      ...(attribute.type === 'media' ? { id: entry.id } : { documentId: entry.documentId }),
      targetUid: attribute.type === 'media' ? MEDIA_UID : attribute.target,
      ...(entry[LABEL_KEY] ? { label: entry[LABEL_KEY] } : {}),
    }));

  const compareLinks = (before: RelationRef[], after: RelationRef[]) => {
    const [beforeKeys, afterKeys] = [new Set(before.map(refKey)), new Set(after.map(refKey))];
    return {
      linked: after.filter((ref) => !beforeKeys.has(refKey(ref))),
      unlinked: before.filter((ref) => !afterKeys.has(refKey(ref))),
    };
  };

  const titleOf = (entry: any, attributes: Record<string, any>): string | null => {
    for (const [name, attribute] of Object.entries(attributes)) {
      const value = entry?.[name];
      if (
        ['string', 'text'].includes(attribute.type) &&
        typeof value === 'string' &&
        value.trim()
      ) {
        return value.trim().slice(0, 80);
      }
    }
    return null;
  };

  const compareItems = async (
    before: unknown,
    after: unknown,
    attribute: any,
    schemas: any[]
  ): Promise<ItemChange[]> => {
    const listOf = (value: unknown) =>
      (Array.isArray(value) ? value : [value]).filter(Boolean) as Record<string, unknown>[];
    const uidOf = (entry: any): string => entry.__component ?? attribute.component;
    const likeness = (a: any, b: any): number => {
      const names = Object.keys({ ...a, ...b }).filter((name) => (a[name] ?? b[name]) != null);
      return names.length
        ? names.filter((name) => hashable(a[name]) === hashable(b[name])).length / names.length
        : 1;
    };

    const items: ItemChange[] = [];
    for (const pair of pairItems(listOf(before), listOf(after), uidOf, hashable, likeness)) {
      const uid = uidOf(pair.after ?? pair.before);
      const attributes = componentModel(uid, schemas);
      const changes =
        pair.before && pair.after
          ? await compareFields(pair.before, pair.after, attributes, uid, schemas)
          : [];
      if (pair.before && pair.after && changes.length === 0 && !pair.moved) continue;

      items.push({
        kind: !pair.before
          ? 'added'
          : !pair.after
            ? 'removed'
            : changes.length > 0
              ? 'changed'
              : 'moved',
        component: uid,
        name: (strapi.components as any)[uid]?.info?.displayName ?? uid,
        title: titleOf(pair.after ?? pair.before, attributes),
        moved: pair.moved,
        changes,
      });
    }
    return items;
  };

  /**
   * Compares two sets of fields: a whole document, or one section of it.
   *
   * The same rules all the way down, so an image swapped inside a section reads
   * exactly like an image swapped on the document.
   */
  const compareFields = async (
    fromData: Record<string, unknown>,
    toData: Record<string, unknown>,
    attributes: Record<string, any>,
    uid: string,
    schemas: any[]
  ): Promise<FieldChange[]> => {
    const labels = await labelsFor(uid);
    const changes: FieldChange[] = [];

    for (const field of new Set([...Object.keys(fromData), ...Object.keys(toData)])) {
      if (field === '__component' || field === 'id') continue;
      const attribute = attributes?.[field];
      // Versions from before these were left out may still hold them.
      if (attribute && isUnversioned(attribute)) continue;

      const before = fromData[field];
      const after = toData[field];
      if (hashable(before) === hashable(after)) continue;

      const type: string = attribute?.type ?? 'unknown';
      const change: FieldChange = {
        field,
        ...(labels[field] ? { label: labels[field] } : {}),
        type,
        customField: attribute?.customField,
        kind: before === undefined ? 'added' : after === undefined ? 'removed' : 'changed',
      };

      if (type === 'component' || type === 'dynamiczone') {
        const items = await compareItems(before, after, attribute, schemas);
        if (items.length > 0) changes.push({ ...change, items });
        continue;
      }

      if (type === 'relation' || type === 'media') {
        const links = compareLinks(linksOf(before, attribute), linksOf(after, attribute));
        if (links.linked.length || links.unlinked.length) changes.push({ ...change, ...links });
        continue;
      }

      const plain = (value: unknown) => withoutNestedLabels(value);
      if (SCALAR_TYPES.has(type) && !isProse(type, before ?? after)) {
        changes.push({ ...change, before: plain(before), after: plain(after) });
        continue;
      }

      const beforeText = normaliseText(extractText(plain(before)));
      const afterText = normaliseText(extractText(plain(after)));

      if (beforeText === afterText) {
        // The readable text is the same, so whatever moved was structure or
        // formatting. Saying so is more honest than showing an empty diff.
        changes.push({ ...change, before: undefined, after: undefined });
        continue;
      }

      changes.push({
        ...change,
        // Collapsed here rather than in the panel: sending an entire article
        // to highlight one word wastes the payload as well as the reader's
        // attention.
        spans: collapseEqualSpans(diffWords(beforeText, afterText)),
      });
    }
    return changes;
  };

  return {
    /**
     * What changed between a version and the one before it.
     *
     * Comparing against the previous version - rather than against the document
     * as it stands - is what makes a history readable: each entry answers "what
     * did this edit do?". The other question, "what would restoring this
     * change?", is what `restore.preview()` already answers.
     */
    async between(versionId: number, againstId?: number): Promise<VersionDiff> {
      const requested = await load(versionId);
      const other = againstId ? await load(againstId) : null;

      // Two versions of different documents have nothing to say to each other,
      // and the diff would happily describe one turning into the other. The
      // panel only ever offers versions of the document it is open on, so this
      // guards the endpoint rather than the UI.
      if (
        other &&
        (other.contentType !== requested.contentType ||
          other.relatedDocumentId !== requested.relatedDocumentId ||
          other.locale !== requested.locale)
      ) {
        throw new Error('Those two versions are not of the same document and locale.');
      }

      let from: any;
      let to: any;

      if (other) {
        // Whichever end the reader picked first, a diff reads oldest to newest.
        // Without this, choosing the older one second would report every
        // addition as a removal.
        from = other.id < requested.id ? other : requested;
        to = other.id < requested.id ? requested : other;
      } else {
        from = await previousTo(requested);
        to = requested;
      }

      const attributes = (strapi.getModel(to.contentType as never) as any)?.attributes as Record<
        string,
        any
      >;

      const toData = (to.data ?? {}) as Record<string, unknown>;
      const fromData = (from?.data ?? {}) as Record<string, unknown>;
      const toRelations = (to.relations ?? {}) as Record<string, RelationRef[]>;
      const fromRelations = (from?.relations ?? {}) as Record<string, RelationRef[]>;

      const schemas = [to.schemaSnapshot, from?.schemaSnapshot];
      const changes = await compareFields(fromData, toData, attributes, to.contentType, schemas);
      const labels = await labelsFor(to.contentType);

      for (const field of new Set([...Object.keys(fromRelations), ...Object.keys(toRelations)])) {
        if (attributes?.[field] && isUnversioned(attributes[field])) continue;
        const links = compareLinks(fromRelations[field] ?? [], toRelations[field] ?? []);
        if (links.linked.length === 0 && links.unlinked.length === 0) continue;

        changes.push({
          field,
          ...(labels[field] ? { label: labels[field] } : {}),
          type: attributes?.[field]?.type ?? 'relation',
          kind: 'changed',
          ...links,
        });
      }

      return {
        from: from ? summarise(from) : null,
        to: summarise(to),
        changes,
        identical: changes.length === 0,
      };
    },
  };
};

export default diff;
