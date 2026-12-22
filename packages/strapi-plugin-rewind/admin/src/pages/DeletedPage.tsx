import * as React from 'react';

import { Layouts, Page, useFetchClient, useNotification } from '@strapi/admin/strapi-admin';
import {
  Button,
  EmptyStateLayout,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  Typography,
} from '@strapi/design-system';

import { RestoreDialog, type RestorePreview } from '../components/RestoreDialog';
import { PLUGIN_ID } from '../pluginId';
import { useFormatWhen, useText } from '../text';

interface DeletedEntry {
  id: number;
  contentTypeName: string;
  locale: string | null;
  label: string | null;
  createdAt: string;
  user: { id: number; name: string } | null;
}

const reasonOf = (cause: unknown): string | undefined => (cause as { message?: string })?.message;

/**
 * Where a deleted entry is found again. The history of an entry lives beside
 * its form, and a deleted entry has no form to open.
 */
export const DeletedPage = () => {
  const text = useText();
  const formatWhen = useFormatWhen();
  const { get, post } = useFetchClient();
  const { toggleNotification } = useNotification();

  const [entries, setEntries] = React.useState<DeletedEntry[] | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [restoring, setRestoring] = React.useState(false);
  const [pending, setPending] = React.useState<{
    entry: DeletedEntry;
    preview: RestorePreview;
  } | null>(null);

  const load = React.useCallback(
    () =>
      get<{ data: DeletedEntry[] }>(`/${PLUGIN_ID}/deleted`)
        .then(({ data }) => setEntries(data.data))
        .catch(() => setFailed(true)),
    [get]
  );
  React.useEffect(() => {
    void load();
  }, [load]);

  const nameOf = (entry: DeletedEntry) => entry.label || text('deleted.untitled');

  const ask = async (entry: DeletedEntry) => {
    try {
      const { data } = await get<{ data: RestorePreview }>(
        `/${PLUGIN_ID}/versions/${entry.id}/preview`
      );
      setPending({ entry, preview: data.data });
    } catch (cause) {
      toggleNotification({ type: 'danger', message: reasonOf(cause) ?? text('error.preview') });
    }
  };

  const recover = async () => {
    if (!pending) return;
    setRestoring(true);
    try {
      await post(`/${PLUGIN_ID}/versions/${pending.entry.id}/restore`, {});
      toggleNotification({
        type: 'success',
        message: text('deleted.done', { name: nameOf(pending.entry) }),
      });
      await load();
    } catch (cause) {
      toggleNotification({
        type: 'danger',
        message: text('error.restore', { reason: reasonOf(cause) ?? text('error.unknown') }),
      });
    } finally {
      setRestoring(false);
      setPending(null);
    }
  };

  if (failed) return <Page.Error />;
  if (!entries) return <Page.Loading />;

  return (
    <Page.Main>
      <Page.Title>{text('settings.deleted')}</Page.Title>
      <Layouts.Header title={text('settings.deleted')} subtitle={text('deleted.subtitle')} />
      <Layouts.Content>
        {entries.length === 0 ? (
          <EmptyStateLayout content={text('deleted.empty')} />
        ) : (
          <Table colCount={5} rowCount={entries.length + 1}>
            <Thead>
              <Tr>
                {(['deleted.entry', 'deleted.type', 'deleted.last', 'deleted.by'] as const).map(
                  (key) => (
                    <Th key={key}>
                      <Typography variant="sigma">{text(key)}</Typography>
                    </Th>
                  )
                )}
                <Th>
                  <Typography variant="sigma">{text('deleted.recover')}</Typography>
                </Th>
              </Tr>
            </Thead>
            <Tbody>
              {entries.map((entry) => (
                <Tr key={entry.id}>
                  <Td>
                    <Typography textColor="neutral800" fontWeight="bold">
                      {nameOf(entry)}
                    </Typography>
                  </Td>
                  <Td>
                    <Typography textColor="neutral800">
                      {[entry.contentTypeName, entry.locale].filter(Boolean).join(' · ')}
                    </Typography>
                  </Td>
                  <Td>
                    <Typography textColor="neutral800">{formatWhen(entry.createdAt)}</Typography>
                  </Td>
                  <Td>
                    <Typography textColor="neutral800">{entry.user?.name ?? '—'}</Typography>
                  </Td>
                  <Td>
                    <Button
                      variant="secondary"
                      size="S"
                      aria-label={text('deleted.recoverNamed', { name: nameOf(entry) })}
                      onClick={() => ask(entry)}
                    >
                      {text('deleted.recover')}
                    </Button>
                  </Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        )}
      </Layouts.Content>
      <RestoreDialog
        preview={pending?.preview ?? null}
        title={text('deleted.confirm')}
        confirmLabel={text('deleted.recover')}
        loading={restoring}
        onCancel={() => setPending(null)}
        onConfirm={recover}
      />
    </Page.Main>
  );
};
