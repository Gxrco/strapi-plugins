import * as React from 'react';

import {
  Badge,
  Box,
  Button,
  Flex,
  Loader,
  Modal,
  SingleSelect,
  SingleSelectOption,
  Typography,
} from '@strapi/design-system';

import {
  getDiffRenderer,
  type DiffSpan,
  type FieldChange,
  type ItemChange,
  type RelationRef,
} from '../diffRegistry';
import { useText, type Translate } from '../text';

export interface VersionDiff {
  from: { id: number; label: string | null; origin: string } | null;
  to: { id: number; label: string | null; origin: string };
  changes: FieldChange[];
  identical: boolean;
}

/** Added and removed words shown inline, the way prose edits are read. */
const Spans = ({ spans }: { spans: DiffSpan[] }) => (
  <Typography variant="omega" tag="p">
    {spans.map((span, index) => {
      if (span.op === 'equal') {
        return (
          <Typography key={index} variant="omega" textColor="neutral600">
            {span.value}
          </Typography>
        );
      }

      return (
        <Typography
          key={index}
          variant="omega"
          textColor={span.op === 'added' ? 'success600' : 'danger600'}
          style={span.op === 'removed' ? { textDecoration: 'line-through' } : { fontWeight: 600 }}
        >
          {span.value}
        </Typography>
      );
    })}
  </Typography>
);

/**
 * What was linked or unlinked, named where the version knows the name.
 *
 * A relation reads as "the author changed to Jane Doe", not as "one relation
 * changed", and the point of storing the name at snapshot time is that it
 * survives the target being deleted. Versions taken before Rewind recorded
 * names have none, so this falls back to counting rather than listing ids -
 * a row of documentIds tells a reader less than the number does.
 */
const describeRefs = (refs: RelationRef[], text: Translate): string => {
  const named = refs.map((ref) => ref.label).filter(Boolean) as string[];
  if (named.length === 0) return text('changes.items', { count: refs.length });

  const unnamed = refs.length - named.length;
  return unnamed
    ? text('changes.andMore', { names: named.join(', '), count: unnamed })
    : named.join(', ');
};

const asText = (value: unknown, text: Translate): string => {
  if (value === null || value === undefined || value === '') return text('changes.empty');
  if (typeof value === 'boolean') return text(value ? 'changes.yes' : 'changes.no');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
};

const KIND_COLOUR = {
  added: ['success100', 'success700'],
  removed: ['danger100', 'danger700'],
  changed: ['warning100', 'warning700'],
  moved: ['neutral150', 'neutral700'],
} as const;

/** One section: what happened to it, which one it is, and what is different. */
const Item = ({ item }: { item: ItemChange }) => {
  const text = useText();
  const kinds =
    item.moved && item.kind === 'changed' ? (['changed', 'moved'] as const) : [item.kind];

  return (
    <Box
      paddingLeft={3}
      style={{ borderInlineStart: '2px solid', borderColor: 'rgba(128, 128, 160, 0.35)' }}
    >
      <Flex gap={2} alignItems="center" wrap="wrap">
        {kinds.map((kind) => (
          <Badge key={kind} backgroundColor={KIND_COLOUR[kind][0]} textColor={KIND_COLOUR[kind][1]}>
            {text(`kind.${kind}`)}
          </Badge>
        ))}
        <Typography fontWeight="bold">{item.name}</Typography>
        {item.title ? <Typography textColor="neutral600">{item.title}</Typography> : null}
      </Flex>
      {item.changes.length > 0 ? (
        <Box paddingTop={2}>
          <Changes changes={item.changes} />
        </Box>
      ) : null}
    </Box>
  );
};

const Changes = ({ changes }: { changes: FieldChange[] }) => (
  <Flex direction="column" alignItems="stretch" gap={4}>
    {changes.map((change) => (
      <Box key={change.field}>
        {/* As the form shows it: capitals are for headings, not for a label. */}
        <Typography variant="pi" fontWeight="bold" textColor="neutral600">
          {change.label ?? change.field}
        </Typography>
        <Box paddingTop={1}>
          <Change change={change} />
        </Box>
      </Box>
    ))}
  </Flex>
);

const Change = ({ change }: { change: FieldChange }) => {
  const text = useText();
  // A package that owns this field type can render it far better than a word
  // diff can - see diffRegistry. The custom field uid wins over the storage
  // type, because every custom field stores itself as `json` and a renderer
  // registered for `json` would claim all of them.
  const Custom =
    (change.customField ? getDiffRenderer(change.customField) : undefined) ??
    getDiffRenderer(change.type);
  if (Custom) return <Custom change={change} />;

  if (change.items) {
    return (
      <Flex direction="column" alignItems="stretch" gap={3}>
        {change.items.map((item, index) => (
          <Item key={index} item={item} />
        ))}
      </Flex>
    );
  }

  if (change.spans) return <Spans spans={change.spans} />;

  if (change.linked || change.unlinked) {
    return (
      <Flex direction="column" alignItems="flex-start" gap={1}>
        {change.linked?.length ? (
          <Typography variant="pi" textColor="success600">
            + {describeRefs(change.linked, text)}
          </Typography>
        ) : null}
        {change.unlinked?.length ? (
          <Typography variant="pi" textColor="danger600">
            − {describeRefs(change.unlinked, text)}
          </Typography>
        ) : null}
      </Flex>
    );
  }

  if (change.before !== undefined || change.after !== undefined) {
    return (
      <Flex gap={2} alignItems="center" wrap="wrap">
        <Typography
          variant="omega"
          textColor="danger600"
          style={{ textDecoration: 'line-through' }}
        >
          {asText(change.before, text)}
        </Typography>
        <Typography variant="omega" textColor="neutral500">
          →
        </Typography>
        <Typography variant="omega" textColor="success600">
          {asText(change.after, text)}
        </Typography>
      </Flex>
    );
  }

  // The stored value moved but the readable text did not: a mark was applied,
  // a block was reordered, something changed that this diff cannot describe.
  return (
    <Typography variant="pi" textColor="neutral600">
      {text('changes.structure')}
    </Typography>
  );
};

/** The select's value for "compare with whatever came immediately before". */
const PREVIOUS = 'previous';

/**
 * The comparison target lives here rather than in the panel.
 *
 * Picking two versions needs somewhere to put the second choice, and the panel
 * is a narrow column whose rows already carry a badge, a title, a timestamp, a
 * pin and a Restore button. Putting the choice beside the result also means the
 * common case - compare with the one before - stays a single click, and the
 * other question only costs a dropdown once you are already looking at a diff.
 */
export const ChangesDialog = ({
  diff,
  loading,
  onClose,
  subject,
  options,
  againstId,
  onChangeAgainst,
  hasUnloadedVersions,
  failure,
}: {
  diff: VersionDiff | null;
  loading: boolean;
  onClose: () => void;
  /** How the version this was opened from reads, e.g. "Edited · 2 min ago". */
  subject: string;
  /**
   * Every other loaded version of the same document, already described. Left
   * out where there is no list to choose from, which leaves out the choice.
   */
  options?: Array<{ id: number; name: string }>;
  /** null means the version saved immediately before the subject. */
  againstId?: number | null;
  onChangeAgainst?: (againstId: number | null) => void;
  /** Whether the panel is still holding older versions back behind its pager. */
  hasUnloadedVersions?: boolean;
  /** Said when there is no comparison to show. */
  failure?: string;
}) => {
  const text = useText();
  return (
    <Modal.Root open onOpenChange={onClose}>
      <Modal.Content>
        <Modal.Header>
          <Modal.Title>{text('changes.title')}</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <Flex direction="column" alignItems="stretch" gap={2} paddingBottom={4}>
            <Typography variant="pi" textColor="neutral600">
              {text(options ? 'changes.with' : 'changes.withPrevious', { subject })}
            </Typography>
            {/*
            Every value here is a string, including the ids.

            Mixing the "previous" sentinel with numeric ids leaves the select
            unable to match its own value back to an option: picking a version
            and then returning to the default renders the trigger blank, with
            the right diff underneath it.
          */}
            {options ? (
              <SingleSelect
                aria-label={text('changes.select')}
                size="S"
                value={againstId ? String(againstId) : PREVIOUS}
                onChange={(value) =>
                  onChangeAgainst?.(String(value) === PREVIOUS ? null : Number(value))
                }
              >
                <SingleSelectOption value={PREVIOUS}>{text('changes.previous')}</SingleSelectOption>
                {options.map((option) => (
                  <SingleSelectOption key={option.id} value={String(option.id)}>
                    {option.name}
                  </SingleSelectOption>
                ))}
              </SingleSelect>
            ) : null}
            {hasUnloadedVersions ? (
              <Typography variant="pi" textColor="neutral600">
                {text('changes.unloaded')}
              </Typography>
            ) : null}
          </Flex>

          {loading ? (
            <Flex justifyContent="center" padding={4}>
              <Loader small>{text('changes.loading')}</Loader>
            </Flex>
          ) : !diff ? (
            <Typography textColor="danger600">{failure ?? text('error.compare')}</Typography>
          ) : (
            <Flex direction="column" alignItems="stretch" gap={4}>
              {!diff.from ? (
                <Typography variant="pi" textColor="neutral600">
                  {text('changes.earliest')}
                </Typography>
              ) : null}

              {diff.identical ? (
                <Typography textColor="neutral600">{text('changes.identical')}</Typography>
              ) : (
                <Changes changes={diff.changes} />
              )}
            </Flex>
          )}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="tertiary" onClick={onClose}>
            {text('changes.close')}
          </Button>
        </Modal.Footer>
      </Modal.Content>
    </Modal.Root>
  );
};
