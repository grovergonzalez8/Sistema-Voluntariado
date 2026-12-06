import { useParams } from 'react-router-dom';

import {
  GroupCreatePage,
  GroupDetailPage,
  GroupsPage,
  type GroupManagementService,
} from '../../modules/groups';
import { useIdentity } from '../../modules/identity';

export function GroupsRoute({
  screen,
  service,
}: {
  readonly screen: 'list' | 'detail' | 'create';
  readonly service: GroupManagementService;
}) {
  const { id } = useParams();
  const { account, user, refreshAccountContext } = useIdentity();
  const canManage = account?.permissions.includes('group.manage') ?? false;
  const canReadVolunteerRegistry =
    account?.permissions.includes('volunteer_registry.read') ?? false;
  const scope = [
    user?.id,
    account?.accountId,
    account?.authorityVersion,
    canManage,
    canReadVolunteerRegistry,
  ].join(':');
  const props = {
    service,
    scope,
    canManage,
    canReadVolunteerRegistry,
    onForbidden: refreshAccountContext,
  };

  if (screen === 'create') return <GroupCreatePage key={scope} {...props} />;
  if (screen === 'detail')
    return (
      <GroupDetailPage
        key={scope + ':' + (id ?? '')}
        groupId={id ?? ''}
        {...props}
      />
    );
  return <GroupsPage key={scope} {...props} />;
}
