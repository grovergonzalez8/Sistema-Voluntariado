import { useId, useState, type SyntheticEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import {
  Button,
  EmptyState,
  Field,
  LoadingState,
  PageHeader,
  TableRegion,
} from '@sistema-voluntariado/ui';

import { groupStatuses, type GroupStatus } from '../domain/volunteer-group';
import {
  GroupDate,
  GroupFields,
  GroupNotice,
  GroupPagination,
  GroupStatusBadge,
} from './group-controls';
import {
  codeOf,
  groupsPath,
  useGroupAction,
  useGroupPaging,
  useGroupRead,
  type GroupScreenProps,
} from './group-state';

export function GroupsPage({
  service,
  scope,
  canManage,
  onForbidden,
}: GroupScreenProps) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [filter, setFilter] = useState<{
    search: string;
    status: GroupStatus | undefined;
    request: number;
  }>({ search: '', status: undefined, request: 0 });
  const statusId = useId();
  const paging = useGroupPaging();
  const query = useGroupRead(
    [scope, 'list', filter, paging.afterId],
    () =>
      service.list({
        search: filter.search,
        status: filter.status,
        afterId: paging.afterId,
      }),
    onForbidden,
  );

  function search(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (query.isFetching && filter.search === text && paging.page === 1) return;
    paging.first();
    setFilter((current) => ({
      ...current,
      search: text,
      request: current.request + 1,
    }));
  }

  return (
    <section className="admin-page">
      <PageHeader
        title={t('groups.title')}
        eyebrow={t('admin.eyebrow')}
        actions={
          canManage ? (
            <Link className="button button--primary" to={groupsPath + '/new'}>
              {t('groups.create')}
            </Link>
          ) : null
        }
      />
      <form className="toolbar-form search-row" onSubmit={search}>
        <Field
          label={t('groups.search')}
          name="groupSearch"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
          }}
        />
        <div className="field">
          <label htmlFor={statusId}>{t('common.status')}</label>
          <select
            id={statusId}
            value={filter.status ?? ''}
            onChange={(event) => {
              const status = groupStatuses.find(
                (value) => value === event.target.value,
              );
              paging.first();
              setFilter((current) => ({
                ...current,
                status,
                request: current.request + 1,
              }));
            }}
          >
            <option value="">{t('groups.all')}</option>
            {groupStatuses.map((status) => (
              <option key={status} value={status}>
                {t('groups.status.' + status)}
              </option>
            ))}
          </select>
        </div>
        <Button type="submit" variant="primary">
          {t('groups.searchAction')}
        </Button>
      </form>
      {query.isFetching ? (
        <LoadingState>{t('common.loading')}</LoadingState>
      ) : null}
      {query.error ? <GroupNotice code={codeOf(query.error)} /> : null}
      {query.data && !query.error ? (
        <>
          {query.data.items.length ? (
            <TableRegion aria-label={t('groups.title')}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>{t('groups.name')}</th>
                    <th>{t('common.status')}</th>
                    <th>{t('groups.createdAt')}</th>
                  </tr>
                </thead>
                <tbody>
                  {query.data.items.map((item) => (
                    <tr key={item.id}>
                      <td className="table-primary-cell">
                        <Link
                          to={groupsPath + '/' + item.id}
                          aria-describedby={'group-' + item.id}
                        >
                          {item.name}
                        </Link>
                        <div id={'group-' + item.id} className="muted">
                          {item.id}
                        </div>
                      </td>
                      <td>
                        <GroupStatusBadge status={item.status} />
                      </td>
                      <td>
                        <GroupDate value={item.createdAt} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableRegion>
          ) : (
            <EmptyState title={t('groups.noGroups')} />
          )}
          <GroupPagination
            paging={paging}
            nextId={query.data.nextId}
            disabled={query.isFetching}
          />
        </>
      ) : null}
    </section>
  );
}

export function GroupCreatePage({ service, onForbidden }: GroupScreenProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const action = useGroupAction(onForbidden);
  const uncertain = action.error === 'mutation-uncertain';

  return (
    <section className="admin-page">
      <PageHeader title={t('groups.create')} />
      <Link to={groupsPath}>{t('groups.back')}</Link>
      {action.error ? <GroupNotice code={action.error} /> : null}
      {uncertain ? (
        <Link to={groupsPath} target="_blank" rel="noreferrer">
          {t('groups.reviewList')}
        </Link>
      ) : null}
      {action.error === 'forbidden' ? null : (
        <form
          className="form-grid"
          onSubmit={(event) => {
            event.preventDefault();
            if (!uncertain)
              void action.run(
                () => service.create({ name, description }),
                (result) => {
                  if (result.ok)
                    void navigate(groupsPath + '/' + result.value.id, {
                      replace: true,
                    });
                },
              );
          }}
        >
          <GroupFields
            name={name}
            description={description}
            onName={setName}
            onDescription={setDescription}
            readOnly={action.pending || uncertain}
          />
          <Button
            type="submit"
            variant="primary"
            disabled={action.pending || uncertain}
          >
            {t('groups.save')}
          </Button>
        </form>
      )}
    </section>
  );
}
