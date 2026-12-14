export type PolicyOverride = {
  subject_type: string;
  subject_id: string;
  view: number;
  send: number;
  join_voice: number;
};
type Field = 'view' | 'send' | 'join_voice';

function applyLayer(
  rows: PolicyOverride[],
  roles: Set<string>,
  userId: string,
  field: Field,
  inherited: boolean,
) {
  let value = inherited;
  const everyone = rows.find((row) => row.subject_type === 'everyone')?.[field] ?? -1;
  if (everyone !== -1) value = everyone === 1;
  const roleValues = rows
    .filter((row) => row.subject_type === 'role' && roles.has(row.subject_id))
    .map((row) => row[field]);
  if (roleValues.includes(0)) value = false;
  else if (roleValues.includes(1)) value = true;
  const member =
    rows.find((row) => row.subject_type === 'member' && row.subject_id === userId)?.[field] ?? -1;
  return member === -1 ? value : member === 1;
}

export type PolicySnapshot = {
  channel?: { type: 'text' | 'voice' };
  membershipRole?: 'owner' | 'admin' | 'member';
  roleIds: string[];
  categoryOverrides: PolicyOverride[];
  channelOverrides: PolicyOverride[];
};
export type ChannelPolicy = { view: boolean; send: boolean; join: boolean };

export function evaluateChannelPolicy(userId: string, snapshot: PolicySnapshot): ChannelPolicy {
  const { channel, membershipRole } = snapshot;
  if (!channel || !membershipRole) return { view: false, send: false, join: false };
  if (membershipRole === 'owner' || membershipRole === 'admin')
    return { view: true, send: channel.type === 'text', join: channel.type === 'voice' };
  const roles = new Set(snapshot.roleIds);
  const evaluate = (field: Field) =>
    applyLayer(
      snapshot.channelOverrides,
      roles,
      userId,
      field,
      applyLayer(snapshot.categoryOverrides, roles, userId, field, true),
    );
  const view = evaluate('view');
  return {
    view,
    send: view && channel.type === 'text' && evaluate('send'),
    join: view && channel.type === 'voice' && evaluate('join_voice'),
  };
}
