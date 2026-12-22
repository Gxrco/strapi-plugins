import * as React from 'react';

import { Button, Dialog, Flex, Typography } from '@strapi/design-system';

import type { RelationRef } from '../diffRegistry';
import { useText } from '../text';

export interface RestorePreview {
  fieldsToRestore: string[];
  fieldsKeptAsIs: string[];
  fieldsDropped: string[];
  crossLocaleFields: string[];
  unsupportedFields: string[];
  managedElsewhere: string[];
  brokenRelations: RelationRef[];
  missingMedia: RelationRef[];
  droppedSections: string[];
  droppedInside: string[];
  affectedLocales: string[];
  recreates: boolean;
}

/** Each thing once: an image used in five sections is still one image. */
const listed = (values: string[]): string => [...new Set(values)].join(', ');

/**
 * Asks before restoring, and says what the restore will not bring back.
 *
 * Named where the version recorded a name, because "2 linked items no longer
 * exist" leaves an editor with no way to find out which two - the answer is
 * precisely what deletion took away.
 */
export const RestoreDialog = ({
  preview,
  title,
  confirmLabel,
  loading,
  onCancel,
  onConfirm,
}: {
  preview: RestorePreview | null;
  title: string;
  confirmLabel: string;
  loading: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) => {
  const text = useText();

  const lost = [...(preview?.brokenRelations ?? []), ...(preview?.missingMedia ?? [])];
  const names = lost.map((ref) => ref.label).filter(Boolean) as string[];
  const unnamed = lost.length - names.length;
  const items = listed([
    ...names,
    ...(unnamed ? [text('confirm.unnamed', { count: unnamed })] : []),
  ]);

  const alarming = [
    preview?.crossLocaleFields.length
      ? text('confirm.locales', {
          count: preview.affectedLocales.length,
          locales: preview.affectedLocales.join(', '),
          fields: listed(preview.crossLocaleFields),
        })
      : null,
    lost.length ? text('confirm.missing', { items }) : null,
    preview?.droppedSections.length
      ? text('confirm.sections', { sections: listed(preview.droppedSections) })
      : null,
    preview?.droppedInside.length
      ? text('confirm.inside', { fields: listed(preview.droppedInside) })
      : null,
    preview?.fieldsDropped.length
      ? text('confirm.dropped', { fields: listed(preview.fieldsDropped) })
      : null,
  ].filter(Boolean);
  const quiet = [
    preview?.fieldsKeptAsIs.length
      ? text('confirm.kept', { fields: listed(preview.fieldsKeptAsIs) })
      : null,
    preview?.managedElsewhere.length
      ? text('confirm.elsewhere', { fields: listed(preview.managedElsewhere) })
      : null,
    preview?.unsupportedFields.length
      ? text('confirm.unsupported', { fields: listed(preview.unsupportedFields) })
      : null,
  ].filter(Boolean);

  return (
    <Dialog.Root open={preview !== null} onOpenChange={(open: boolean) => !open && onCancel()}>
      <Dialog.Content>
        <Dialog.Header>{title}</Dialog.Header>
        <Dialog.Body>
          <Flex direction="column" alignItems="flex-start" gap={2}>
            <Typography>
              {text(preview?.recreates ? 'confirm.recreate' : 'confirm.body')}
            </Typography>
            {alarming.map((line) => (
              <Typography key={line} textColor="danger600">
                {line}
              </Typography>
            ))}
            {quiet.map((line) => (
              <Typography key={line} variant="pi" textColor="neutral600">
                {line}
              </Typography>
            ))}
          </Flex>
        </Dialog.Body>
        <Dialog.Footer>
          <Dialog.Cancel>
            <Button variant="tertiary" disabled={loading}>
              {text('confirm.cancel')}
            </Button>
          </Dialog.Cancel>
          <Button onClick={onConfirm} loading={loading}>
            {confirmLabel}
          </Button>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
};
