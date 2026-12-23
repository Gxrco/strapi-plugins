import * as React from 'react';

import { useFetchClient, useForm } from '@strapi/admin/strapi-admin';
import {
  Badge,
  Box,
  Button,
  Divider,
  Flex,
  IconButton,
  Loader,
  TextButton,
  Typography,
} from '@strapi/design-system';
import { Pin } from '@strapi/icons';

import { ChangesDialog, type VersionDiff } from './ChangesDialog';

import { RestoreDialog, type RestorePreview } from './RestoreDialog';

import { PLUGIN_ID } from '../pluginId';
import { useFormatWhen, useText } from '../text';

interface VersionRow {
  id: number;
  locale: string | null;
  status: 'draft' | 'published' | 'modified';
  /** The entry's title at that point, so a row says what is inside it. */
  label: string | null;
  origin: string;
  pinned: boolean;
  createdAt: string;
  user: { id: number; name: string } | null;
}

/**
 * The origins that have a name in the panel.
 *
 * The names say what happened to the document, not what the plugin did.
 * "Replaced by restore" in particular: that version holds the state a restore
 * was about to overwrite, so it is the undo point for that restore.
 */
const ORIGINS = [
  'create',
  'update',
  'clone',
  'publish',
  'unpublish',
  'discardDraft',
  'restore',
  'delete',
  'baseline',
] as const;

/**
 * Anchors are shown in a stronger colour: they are the points an editor
 * navigates by, and the ones that survive both deduplication and thinning.
 */
const ANCHOR_ORIGINS = new Set(['publish', 'unpublish', 'discardDraft', 'restore', 'delete']);

const PAGE_SIZE = 10;

const PanelContent = ({
  model,
  documentId,
  /**
   * Changes whenever the Content Manager re-reads the document, which is what
   * it does after a save. Used purely as a refresh signal: without it the panel
   * fetches once on mount and then quietly goes stale, so the version you just
   * created by saving does not show up until the page is reloaded.
   */
  updatedAt,
}: {
  model: string;
  documentId: string;
  updatedAt?: string;
}) => {
  const { get, post, put } = useFetchClient();
  const text = useText();
  const formatWhen = useFormatWhen();
  /** A restore reloads the page, which would throw away what is being typed. */
  const hasUnsavedChanges = useForm('RewindHistoryPanel', (form) => form.modified, false) ?? false;

  const originName = (origin: string): string => {
    const known = ORIGINS.find((name) => name === origin);
    return known ? text(`origin.${known}`) : origin;
  };
  /** How a version reads when it is named rather than shown as a row. */
  const describe = (version: { origin: string; createdAt: string }): string =>
    `${originName(version.origin)} · ${formatWhen(version.createdAt)}`;

  const [versions, setVersions] = React.useState<VersionRow[]>([]);
  const [total, setTotal] = React.useState(0);
  const [page, setPage] = React.useState(1);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const [pending, setPending] = React.useState<{
    version: VersionRow;
    preview: RestorePreview;
  } | null>(null);
  const [restoring, setRestoring] = React.useState(false);

  /** The version the diff was opened from; null when the dialog is closed. */
  const [changesFor, setChangesFor] = React.useState<VersionRow | null>(null);
  /** The other end of the comparison; null means the version before it. */
  const [changesAgainst, setChangesAgainst] = React.useState<number | null>(null);
  const [changes, setChanges] = React.useState<VersionDiff | null>(null);
  const [changesLoading, setChangesLoading] = React.useState(false);

  const loadFailed = text('error.load');
  const load = React.useCallback(
    async (nextPage: number) => {
      setLoading(true);
      setError(null);
      try {
        const { data } = await get<{
          data: VersionRow[];
          meta: { total: number };
        }>(`/${PLUGIN_ID}/versions`, {
          params: {
            contentType: model,
            documentId,
            page: nextPage,
            pageSize: PAGE_SIZE,
          },
        });
        setVersions((rows) => (nextPage === 1 ? data.data : [...rows, ...data.data]));
        setTotal(data.meta.total);
        setPage(nextPage);
      } catch {
        setError(loadFailed);
      } finally {
        setLoading(false);
      }
    },
    [get, model, documentId, loadFailed]
  );

  React.useEffect(() => {
    load(1);
  }, [load, updatedAt]);

  const loadDiff = async (version: VersionRow, againstId: number | null) => {
    setChangesLoading(true);
    setChanges(null);
    try {
      const { data } = await get<{ data: VersionDiff }>(
        `/${PLUGIN_ID}/versions/${version.id}/diff`,
        againstId === null ? undefined : { params: { against: againstId } }
      );
      setChanges(data.data);
    } catch {
      setChanges(null);
    } finally {
      setChangesLoading(false);
    }
  };

  const showChanges = (version: VersionRow) => {
    setChangesFor(version);
    setChangesAgainst(null);
    void loadDiff(version, null);
  };

  const compareWith = (againstId: number | null) => {
    if (!changesFor) return;
    setChangesAgainst(againstId);
    void loadDiff(changesFor, againstId);
  };

  /**
   * Optimistic, and reverted on failure.
   *
   * Pinning has no visible consequence until a prune runs weeks later, so a
   * spinner on the button would be the only feedback there is - and a pin that
   * waits for a round trip before it looks pinned reads as a broken button.
   */
  const togglePin = async (version: VersionRow) => {
    const pinned = !version.pinned;

    setVersions((rows) => rows.map((row) => (row.id === version.id ? { ...row, pinned } : row)));

    try {
      await put(`/${PLUGIN_ID}/versions/${version.id}/pin`, { pinned });
    } catch {
      setVersions((rows) =>
        rows.map((row) => (row.id === version.id ? { ...row, pinned: !pinned } : row))
      );
      setError(text(pinned ? 'error.pin' : 'error.unpin'));
    }
  };

  const askToRestore = async (version: VersionRow) => {
    try {
      const { data } = await get<{ data: RestorePreview }>(
        `/${PLUGIN_ID}/versions/${version.id}/preview`
      );
      setPending({ version, preview: data.data });
    } catch (cause) {
      // "You may not edit: notes" helps; a made-up reason would not.
      const refusal = cause as { status?: number; message?: string };
      setError(refusal.status === 403 && refusal.message ? refusal.message : text('error.preview'));
    }
  };

  const confirmRestore = async () => {
    if (!pending) return;
    setRestoring(true);
    try {
      await post(`/${PLUGIN_ID}/versions/${pending.version.id}/restore`, {});
      // The edit view holds the old values in its own form state, so the
      // document has to be re-read rather than merely re-rendered.
      window.location.reload();
    } catch (cause) {
      // Strapi says what stands in the way, and only the editor can fix it.
      const reason = (cause as { message?: string }).message;
      setError(text('error.restore', { reason: reason ?? text('error.unknown') }));
      setRestoring(false);
      setPending(null);
    }
  };

  if (loading && versions.length === 0) {
    return (
      <Flex justifyContent="center" padding={4}>
        <Loader small>{text('panel.loading')}</Loader>
      </Flex>
    );
  }

  if (error && versions.length === 0) {
    return (
      <Typography variant="pi" textColor="danger600">
        {error}
      </Typography>
    );
  }

  if (versions.length === 0) {
    return (
      <Typography variant="pi" textColor="neutral600">
        {text('panel.empty')}
      </Typography>
    );
  }

  return (
    <Flex direction="column" alignItems="stretch" gap={2} width="100%">
      {hasUnsavedChanges ? (
        <Typography variant="pi" textColor="neutral600">
          {text('panel.unsaved')}
        </Typography>
      ) : null}
      {versions.map((version) => (
        <Box key={version.id} paddingBottom={2}>
          <Flex justifyContent="space-between" alignItems="center" gap={2}>
            {/*
              minWidth 0 is what makes the title truncate instead of growing:
              a flex child defaults to min-width auto, so a long title widens
              this column and pushes the Restore button out of the panel.
            */}
            <Flex direction="column" alignItems="flex-start" gap={1} grow={1} minWidth={0}>
              <Flex gap={2} alignItems="center">
                <Badge
                  backgroundColor={ANCHOR_ORIGINS.has(version.origin) ? 'primary100' : 'neutral150'}
                  textColor={ANCHOR_ORIGINS.has(version.origin) ? 'primary600' : 'neutral600'}
                >
                  {originName(version.origin)}
                </Badge>
                {version.locale ? (
                  <Typography variant="pi" textColor="neutral500">
                    {version.locale}
                  </Typography>
                ) : null}
              </Flex>
              {version.label ? (
                <Box width="100%">
                  <Typography variant="omega" textColor="neutral800" ellipsis>
                    {version.label}
                  </Typography>
                </Box>
              ) : null}
              <Typography variant="pi" textColor="neutral600">
                {formatWhen(version.createdAt)}
                {version.user ? ` · ${version.user.name}` : ''}
              </Typography>
              {/*
                The pin icon alone says this in colour, on sixteen pixels. That
                is not enough on its own - not for a glance down a list of ten
                rows, and not for anyone who does not separate those two colours
                - so the state is spelled out here as well.

                On its own line rather than appended to the one above. The panel
                is narrow enough that a date, a name and " · Pinned" do not fit
                on one line, and the wrap put the separator at the end of the
                previous line with nothing after it.
              */}
              {version.pinned ? (
                <Typography variant="pi" textColor="primary600" fontWeight="bold">
                  {text('panel.pinned')}
                </Typography>
              ) : null}
              <TextButton onClick={() => showChanges(version)}>
                {text('panel.whatChanged')}
              </TextButton>
            </Flex>

            <Flex shrink={0} gap={1} alignItems="center">
              <IconButton
                size="S"
                variant="ghost"
                label={text(version.pinned ? 'panel.unpin' : 'panel.pin')}
                onClick={() => togglePin(version)}
              >
                <Pin fill={version.pinned ? 'primary600' : 'neutral500'} />
              </IconButton>
              <Button
                size="S"
                variant="tertiary"
                disabled={hasUnsavedChanges}
                onClick={() => askToRestore(version)}
              >
                {text('panel.restore')}
              </Button>
            </Flex>
          </Flex>
          <Box paddingTop={2}>
            <Divider />
          </Box>
        </Box>
      ))}

      {versions.length < total ? (
        <Button size="S" variant="tertiary" loading={loading} onClick={() => load(page + 1)}>
          {text('panel.older')}
        </Button>
      ) : null}

      {error ? (
        <Typography variant="pi" textColor="danger600">
          {error}
        </Typography>
      ) : null}

      {changesFor ? (
        <ChangesDialog
          diff={changes}
          loading={changesLoading}
          subject={describe(changesFor)}
          options={versions
            .filter((version) => version.id !== changesFor.id)
            .map((version) => ({ id: version.id, name: describe(version) }))}
          againstId={changesAgainst}
          onChangeAgainst={compareWith}
          hasUnloadedVersions={versions.length < total}
          onClose={() => setChangesFor(null)}
        />
      ) : null}

      <RestoreDialog
        preview={pending?.preview ?? null}
        title={text('confirm.title')}
        confirmLabel={text('panel.restore')}
        loading={restoring}
        onCancel={() => setPending(null)}
        onConfirm={confirmRestore}
      />
    </Flex>
  );
};

/**
 * The panel itself.
 *
 * Returning null while there is no `documentId` keeps it out of the way on the
 * create screen, where there is nothing to have a history of yet.
 */
export const HistoryPanel = ({
  model,
  documentId: openedId,
  document,
}: {
  model: string;
  documentId?: string;
  document?: { documentId?: string; updatedAt?: string };
}) => {
  // Strapi renders this as a component, so it may use hooks like one.
  const text = useText();
  // A single type is opened by its name alone, so only its document has the id.
  const documentId = openedId ?? document?.documentId;
  if (!documentId) return null;

  return {
    title: text('panel.title'),
    content: <PanelContent model={model} documentId={documentId} updatedAt={document?.updatedAt} />,
  };
};
